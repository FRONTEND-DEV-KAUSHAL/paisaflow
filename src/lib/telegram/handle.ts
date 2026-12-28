import type { SupabaseClient } from "@supabase/supabase-js";
import { readBill } from "../ai/read-bill";
import { isRateLimitError } from "../ai/rate-limit";
import { cashBalance, countAdjustment } from "../ledger/cash";
import { guessCategory } from "../ledger/categorize";
import { friendFields, friendTotals, normalizeName, type FriendTotals } from "../ledger/people";
import { monthMetrics } from "../metrics";
import { fetchTransactions } from "../supabase/queries";
import { istDateKey, istMonthKey, monthLabel } from "../time";
import { formatINR } from "../utils";
import type { CashCount, Person, Transaction } from "../../types/database";
import { downloadPhoto, sendMessage, telegram, type Button } from "./api";
import { parseMessage, type ParsedEntry } from "./parse";

const UNIQUE_VIOLATION = "23505";
const DAY_MS = 86_400_000;

const HELP = `Send me what you spent or lent in cash:

chai 20
petrol 500, sabzi 120
gave raj 1000
gave raj 500 gift
raj returned 300
borrowed 2000 from raj

Count your cash now and then, and I'll work out what you forgot:
count 1400

Ask me:
balance, today, month, friends, or a friend's name

You can also send a photo of a bill. UPI and card payments come from your bank emails, so there's no need to send those.`;

interface TelegramMessage {
  message_id: number;
  date: number;
  chat: { id: number; type: string };
  text?: string;
  photo?: Array<{ file_id: string; file_size?: number }>;
}

export interface TelegramUpdate {
  message?: TelegramMessage;
  callback_query?: { id: string; data?: string; message?: TelegramMessage };
}

interface Reply {
  text: string;
  buttons?: Button[];
}

export async function handleUpdate(supabase: SupabaseClient, update: TelegramUpdate) {
  const callback = update.callback_query;
  const message = update.message ?? callback?.message;
  // Private chats only: in a group, everyone could read the ledger.
  if (!message || message.chat.type !== "private") return;
  const chatId = message.chat.id;

  try {
    const { data: link, error } = await supabase
      .from("telegram_links")
      .select("user_id")
      .eq("chat_id", chatId)
      .maybeSingle();
    if (error) throw new Error(error.message);

    const parsed = message.text && !callback ? parseMessage(message.text) : null;
    if (parsed?.type === "start" && parsed.code) {
      return await sendMessage(chatId, await linkChat(supabase, chatId, parsed.code));
    }
    if (!link) {
      if (callback) return await telegram("answerCallbackQuery", { callback_query_id: callback.id });
      return await sendMessage(
        chatId,
        "This is a private PaisaFlow bot. To use it, open Friends & Cash in your app and choose Connect Telegram."
      );
    }

    const bot = new LedgerBot(supabase, link.user_id as string, chatId);
    if (callback) {
      const text = await bot.press(callback.data ?? "");
      await telegram("answerCallbackQuery", { callback_query_id: callback.id });
      return await telegram("editMessageText", {
        chat_id: chatId,
        message_id: message.message_id,
        text: `${message.text ?? ""}\n\n${text}`.trim(),
      });
    }
    const reply = message.photo?.length
      ? await bot.photo(message)
      : parsed
        ? await bot.reply(message, parsed)
        : { text: "I can read text and photos of bills. Send help to see examples." };
    await sendMessage(chatId, reply.text, reply.buttons);
  } catch (err) {
    console.error("Telegram update failed:", err instanceof Error ? err.message : err);
    await sendMessage(chatId, "Something went wrong. Send balance or friends to check what was saved, then try again.").catch(
      () => {}
    );
  }
}

async function linkChat(supabase: SupabaseClient, chatId: number, code: string): Promise<string> {
  const { data, error } = await supabase
    .from("telegram_links")
    .update({
      chat_id: chatId,
      link_code: null,
      link_code_expires_at: null,
      linked_at: new Date().toISOString(),
    })
    .eq("link_code", code)
    .gt("link_code_expires_at", new Date().toISOString())
    .select("user_id");
  if (error?.code === UNIQUE_VIOLATION) return "This chat is already connected to another PaisaFlow account.";
  if (error) throw new Error(error.message);
  if (!data.length) return "That link has expired or was already used. Choose Connect Telegram in the app again.";
  return `Connected to PaisaFlow.\n\n${HELP}`;
}

/** Whole words only, so "raj" finds "Raj Patel" and never "Rajesh". */
export function findFriends(name: string, people: Person[]): Person[] {
  const wanted = normalizeName(name);
  const exact = people.filter((p) => normalizeName(p.name) === wanted || p.aliases.includes(wanted));
  if (exact.length) return exact;
  const words = wanted.split(" ");
  return people.filter((p) => {
    const own = normalizeName(p.name).split(" ");
    return words.every((w) => own.includes(w));
  });
}

export function owes(name: string, balance: number): string {
  if (balance > 0) return `${name} owes you ${formatINR(balance)}`;
  if (balance < 0) return `You owe ${name} ${formatINR(-balance)}`;
  return `You and ${name} are settled`;
}

class LedgerBot {
  constructor(
    private db: SupabaseClient,
    private userId: string,
    private chatId: number
  ) {}

  private ref(messageId: number | string) {
    return `tg:${this.chatId}:${messageId}`;
  }

  private async people(): Promise<Person[]> {
    const { data, error } = await this.db.from("people").select("*").eq("user_id", this.userId);
    if (error) throw new Error(error.message);
    return data as Person[];
  }

  private async cash(): Promise<number | null> {
    const { data, error } = await this.db
      .from("cash_counts")
      .select("*")
      .eq("user_id", this.userId)
      .order("counted_at", { ascending: false })
      .limit(1);
    if (error) throw new Error(error.message);
    const counts = data as CashCount[];
    if (!counts.length) return null;
    const moves = await fetchTransactions(this.db, {
      userId: this.userId,
      since: counts[0].counted_at,
      cashOnly: true,
    });
    return cashBalance(moves, counts);
  }

  private async totalsFor(personId: string): Promise<FriendTotals> {
    const { data, error } = await this.db
      .from("transactions")
      .select("*")
      .eq("user_id", this.userId)
      .eq("person_id", personId)
      .limit(1000);
    if (error) throw new Error(error.message);
    return friendTotals(data as Transaction[]);
  }

  /** Telegram may deliver a message twice. The unique fingerprint makes the second one harmless. */
  private async insert(row: Partial<Transaction>) {
    const { error } = await this.db.from("transactions").insert({ user_id: this.userId, ...row });
    if (error && error.code !== UNIQUE_VIOLATION) throw new Error(error.message);
  }

  async reply(message: TelegramMessage, parsed: ReturnType<typeof parseMessage>): Promise<Reply> {
    switch (parsed.type) {
      case "help":
      case "start":
        return { text: HELP };
      case "count":
        return this.count(message, parsed.amount);
      case "query":
        return { text: await this.query(parsed.what) };
      case "friend_query": {
        const found = findFriends(parsed.name, await this.people());
        if (!found.length) return { text: `I couldn't read an amount in "${parsed.name}". Try: chai 20` };
        const lines = [];
        for (const p of found.slice(0, 5)) {
          const t = await this.totalsFor(p.id);
          lines.push(
            `${owes(p.name, t.balance)}\nLent ${formatINR(t.lent)}, given for good ${formatINR(t.given)}, came back ${formatINR(t.cameBack)}`
          );
        }
        return { text: lines.join("\n\n") };
      }
      case "entries":
        return this.save(message, parsed.entries, parsed.digital, parsed.unclear);
    }
  }

  private async save(
    message: TelegramMessage,
    entries: ParsedEntry[],
    digital: string[],
    unclear: string[]
  ): Promise<Reply> {
    const saved: string[] = [];
    const notes: string[] = [];
    let canBeGift = false;

    const people = entries.some((e) => e.kind === "friend") ? await this.people() : [];
    const { data: rules } = entries.some((e) => e.kind === "spend")
      ? await this.db.from("merchant_rules").select("*").eq("user_id", this.userId)
      : { data: [] };

    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const base = {
        dedup_fingerprint: `${this.ref(message.message_id)}:${i}`,
        occurred_at: new Date(message.date * 1000 - e.daysAgo * DAY_MS).toISOString(),
        amount: e.amount,
        currency: "INR",
        payment_mode: "Cash",
        bank_name: "Telegram",
        is_recurring: false,
        confidence_score: 1,
        review_status: "reviewed" as const,
      };
      const money = formatINR(e.amount);

      if (e.kind === "spend") {
        const category = guessCategory(e.what, rules || []);
        await this.insert({
          ...base,
          merchant: e.what,
          direction: "debit",
          classification: "expense",
          category_name: category,
          review_status: category === "Uncategorized" ? "needs_review" : "reviewed",
        });
        saved.push(`${e.what} ${money} (${category})`);
      } else if (e.kind === "income") {
        await this.insert({
          ...base,
          merchant: e.what,
          direction: "credit",
          classification: "income",
          category_name: "Freelance & Bonus",
        });
        saved.push(`${e.what} ${money} (Income)`);
      } else {
        const found = findFriends(e.name, people);
        if (found.length > 1) {
          notes.push(
            `Which ${e.name}? I know ${found.map((p) => p.name).join(" and ")}. Send it again with the full name.`
          );
          continue;
        }
        let person = found[0];
        if (!person) {
          const { data, error } = await this.db
            .from("people")
            .insert({ user_id: this.userId, name: e.name, usual: "loan" })
            .select()
            .single();
          if (error) throw new Error(error.message);
          person = data as Person;
          people.push(person);
          notes.push(`Added ${person.name} to your friends.`);
        }
        const gift = e.direction === "debit" && (e.gift || person.usual === "gift");
        await this.insert({
          ...base,
          ...friendFields(gift ? "gift" : "loan", e.direction),
          merchant: person.name,
          direction: e.direction,
          person_id: person.id,
          notes: e.note,
        });
        const { balance } = await this.totalsFor(person.id);
        const action =
          e.direction === "credit"
            ? `Got ${money} from ${person.name}`
            : gift
              ? `Gave ${person.name} ${money} for good`
              : `Gave ${person.name} ${money}`;
        saved.push(`${action}. ${owes(person.name, balance)}`);
        if (e.direction === "debit" && !gift) canBeGift = true;
      }
    }

    if (digital.length) {
      notes.push("I didn't save the UPI or card payment, because it comes from your bank email and would count twice.");
    }
    if (unclear.length) notes.push(`I couldn't read: ${unclear.join(", ")}. Try: chai 20`);

    const parts = [];
    if (saved.length) {
      parts.push(["Saved", ...saved.map((s) => `• ${s}`)].join("\n"));
      const cash = await this.cash();
      if (cash !== null) parts.push(cashLine(cash));
    }
    parts.push(...notes);
    return {
      text: parts.join("\n\n"),
      buttons: saved.length
        ? [
            { text: "Undo", callback_data: `undo:${message.message_id}` },
            ...(canBeGift
              ? [{ text: "Not expecting it back", callback_data: `gift:${message.message_id}` }]
              : []),
          ]
        : undefined,
    };
  }

  private async count(message: TelegramMessage, amount: number): Promise<Reply> {
    const countedAt = new Date(message.date * 1000).toISOString();
    const expected = await this.cash();
    const adjustment = countAdjustment(expected, amount, countedAt);
    // The entry goes first: if the second insert fails, a retry then finds no gap and only adds the count.
    if (adjustment) {
      await this.insert({ ...adjustment, dedup_fingerprint: `${this.ref(message.message_id)}:count` });
    }
    const { error } = await this.db.from("cash_counts").insert({
      user_id: this.userId,
      amount,
      counted_at: countedAt,
      source_ref: this.ref(message.message_id),
    });
    if (error && error.code !== UNIQUE_VIOLATION) throw new Error(error.message);

    const text =
      expected === null
        ? `Starting with ${formatINR(amount)} in cash. I'll keep track from here.`
        : !adjustment
          ? `${formatINR(amount)}, exactly as expected.`
          : adjustment.direction === "debit"
            ? `I expected ${formatINR(expected)}, so I logged ${formatINR(adjustment.amount)} as untracked cash. Your balance is now ${formatINR(amount)}.`
            : `That's ${formatINR(adjustment.amount)} more than expected. Your balance is now ${formatINR(amount)}.`;
    return { text, buttons: [{ text: "Undo", callback_data: `undo:${message.message_id}` }] };
  }

  async photo(message: TelegramMessage): Promise<Reply> {
    const largest = message.photo![message.photo!.length - 1];
    let bill;
    try {
      bill = await readBill(await downloadPhoto(largest.file_id));
    } catch (err) {
      console.error("Bill photo failed:", err instanceof Error ? err.message : err);
      return {
        text: isRateLimitError(err)
          ? "Gemini's free limit is busy. Try again in a minute, or type it: groceries 450"
          : "I couldn't read that photo. Type it instead: groceries 450",
      };
    }
    if (!bill.is_bill || !bill.total || bill.total <= 0) {
      return { text: "I couldn't find a total on that. Type it instead: groceries 450" };
    }
    const merchant = (bill.merchant || "Bill").slice(0, 80);
    const category = bill.category_name || "Uncategorized";
    await this.insert({
      dedup_fingerprint: `${this.ref(message.message_id)}:0`,
      occurred_at: new Date(message.date * 1000).toISOString(),
      merchant,
      amount: bill.total,
      currency: "INR",
      direction: "debit",
      classification: "expense",
      category_name: category,
      payment_mode: "Cash",
      bank_name: "Telegram",
      is_recurring: false,
      confidence_score: 0.8,
      review_status: "needs_review",
    });
    return {
      text: `Saved as cash\n• ${merchant} ${formatINR(bill.total)} (${category})\n\nPaid by UPI or card? Tap Undo, because it comes from your bank email.`,
      buttons: [{ text: "Undo", callback_data: `undo:${message.message_id}` }],
    };
  }

  async press(data: string): Promise<string> {
    const [action, messageId] = data.split(":");
    if (!/^\d+$/.test(messageId ?? "")) return "That button no longer works.";
    const pattern = `${this.ref(messageId)}:%`;

    if (action === "undo") {
      const { data: removed, error } = await this.db
        .from("transactions")
        .delete()
        .eq("user_id", this.userId)
        .like("dedup_fingerprint", pattern)
        .select("person_id");
      if (error) throw new Error(error.message);
      const counts = await this.db
        .from("cash_counts")
        .delete()
        .eq("user_id", this.userId)
        .eq("source_ref", this.ref(messageId));
      if (counts.error) throw new Error(counts.error.message);

      // A friend that only this message created shouldn't stay behind.
      for (const id of Array.from(new Set(removed.map((r) => r.person_id).filter(Boolean)))) {
        const { count } = await this.db
          .from("transactions")
          .select("id", { count: "exact", head: true })
          .eq("person_id", id);
        if (count === 0) await this.db.from("people").delete().eq("id", id).eq("aliases", "{}");
      }
      return "Undone.";
    }

    if (action === "gift") {
      const { error } = await this.db
        .from("transactions")
        .update(friendFields("gift", "debit"))
        .eq("user_id", this.userId)
        .eq("direction", "debit")
        .not("person_id", "is", null)
        .like("dedup_fingerprint", pattern);
      if (error) throw new Error(error.message);
      return "Marked as given for good. It counts as spending under Friends & Family.";
    }
    return "That button no longer works.";
  }

  private async query(what: "balance" | "today" | "month" | "friends"): Promise<string> {
    if (what === "balance") {
      const cash = await this.cash();
      return cash === null ? "Count your cash first, for example: count 1400" : cashLine(cash);
    }

    if (what === "friends") {
      const [people, linked] = await Promise.all([
        this.people(),
        fetchTransactions(this.db, { userId: this.userId, friendsOnly: true }),
      ]);
      return friendsSummary(people, linked);
    }

    const now = new Date();
    const month = istMonthKey(now);
    const all = await fetchTransactions(this.db, {
      userId: this.userId,
      since: new Date(`${month}-01T00:00:00+05:30`).toISOString(),
    });
    const scope = what === "month" ? all : all.filter((t) => istDateKey(t.occurred_at) === istDateKey(now));
    const m = monthMetrics(scope, month);
    const f = friendTotals(scope);
    return [
      `${what === "month" ? monthLabel(month) : "Today"}: ${formatINR(m.netExpense)} spent`,
      ...m.categoryBreakdown.slice(0, 5).map((c) => `• ${c.name} ${formatINR(c.value)}`),
      ...(f.lent ? [`Lent to friends: ${formatINR(f.lent)}`] : []),
      ...(f.cameBack ? [`Came back from friends: ${formatINR(f.cameBack)}`] : []),
    ].join("\n");
  }
}

function cashLine(cash: number): string {
  return cash < 0
    ? `Your cash shows ${formatINR(cash)}, so something is missing. Send: count and what you have now`
    : `Cash left: ${formatINR(cash)}`;
}

export function friendsSummary(people: Person[], linked: Transaction[]): string {
  const rows = people
    .map((p) => ({ p, t: friendTotals(linked.filter((x) => x.person_id === p.id)) }))
    .sort((a, b) => b.t.balance - a.t.balance);
  if (!rows.length) return "No friends yet. Try: gave raj 1000";
  const open = rows.filter((r) => r.t.balance !== 0);
  const total = open.reduce((s, r) => s + r.t.balance, 0);
  const given = rows.reduce((s, r) => s + r.t.given, 0);
  return [
    open.length ? open.slice(0, 15).map((r) => owes(r.p.name, r.t.balance)).join("\n") : "Everyone is settled.",
    open.length > 1 && `Overall: ${total >= 0 ? `${formatINR(total)} owed to you` : `you owe ${formatINR(-total)}`}`,
    given > 0 && `Given for good: ${formatINR(given)}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}
