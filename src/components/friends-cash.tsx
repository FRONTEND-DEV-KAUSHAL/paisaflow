"use client";

import * as React from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ChevronDown, Plus, Send, Trash2, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { cashBalance, countAdjustment, latestCount } from "@/lib/ledger/cash";
import {
  ADJUSTMENT_MODE,
  displayName,
  friendFields,
  friendTotals,
  matchPerson,
  normalizeName,
  suggestFriends,
  usualFields,
  type FriendSuggestion,
} from "@/lib/ledger/people";
import { formatINR, formatShortDate } from "@/lib/utils";
import type { CashCount, Person, PersonUsual, Transaction } from "@/types/database";

const selectClass =
  "flex h-9 w-full rounded-lg border border-input bg-card px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const labelClass = "mb-1 block text-xs font-medium text-muted-foreground";
const SUGGESTIONS_SHOWN = 6;

const USUAL_LABELS: Record<PersonUsual, string> = {
  loan: "Lending, I expect it back",
  gift: "Giving, I don't expect it back",
  ask: "It varies, ask me each time",
};

export interface FriendsCashProps {
  supabase: SupabaseClient | null;
  transactions: Transaction[];
  people: Person[];
  counts: CashCount[];
  telegramLinked: boolean;
  setTransactions: React.Dispatch<React.SetStateAction<Transaction[]>>;
  setPeople: React.Dispatch<React.SetStateAction<Person[]>>;
  setCounts: React.Dispatch<React.SetStateAction<CashCount[]>>;
  updateTransactions: (ids: string[], fields: Partial<Transaction>) => Promise<boolean>;
  notify: (message: string) => void;
}

/** Database writes for this tab. In demo mode everything stays on screen. */
function useLedger(props: FriendsCashProps) {
  const { supabase, notify, setTransactions, setPeople, setCounts } = props;

  const insert = async <T extends { id: string }>(table: string, row: object): Promise<T | null> => {
    if (!supabase) return { id: `${table}-${crypto.randomUUID()}`, user_id: "demo", ...row } as unknown as T;
    const user = (await supabase.auth.getUser()).data.user;
    const { data, error } = await supabase
      .from(table)
      .insert({ ...row, user_id: user?.id })
      .select()
      .single();
    if (error) {
      notify(error.code === "23505" ? "That name is already on your list." : `Couldn't save: ${error.message}`);
      return null;
    }
    return data as T;
  };

  return {
    async addTransaction(row: Partial<Transaction>) {
      const tx = await insert<Transaction>("transactions", {
        currency: "INR",
        is_recurring: false,
        confidence_score: 1,
        review_status: "reviewed",
        bank_name: "Manual Entry",
        occurred_at: new Date().toISOString(),
        ...row,
      });
      if (tx) setTransactions((prev) => [tx, ...prev]);
      return tx;
    },
    async addPerson(row: Omit<Person, "id">) {
      const person = await insert<Person>("people", row);
      if (person) setPeople((prev) => [...prev, person]);
      return person;
    },
    async updatePerson(id: string, fields: Partial<Person>) {
      if (supabase) {
        const { error } = await supabase.from("people").update(fields).eq("id", id);
        if (error) {
          notify(`Couldn't save: ${error.message}`);
          return false;
        }
      }
      setPeople((prev) => prev.map((p) => (p.id === id ? { ...p, ...fields } : p)));
      return true;
    },
    async deletePerson(id: string) {
      if (supabase) {
        const { error } = await supabase.from("people").delete().eq("id", id);
        if (error) return notify(`Couldn't remove: ${error.message}`);
      }
      setPeople((prev) => prev.filter((p) => p.id !== id));
      setTransactions((prev) => prev.map((t) => (t.person_id === id ? { ...t, person_id: null } : t)));
    },
    async addCount(amount: number, countedAt: string) {
      const count = await insert<CashCount>("cash_counts", { amount, counted_at: countedAt });
      if (count) setCounts((prev) => [count, ...prev]);
      return count;
    },
  };
}
type Ledger = ReturnType<typeof useLedger>;

export function FriendsCash(props: FriendsCashProps) {
  const ledger = useLedger(props);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-5">
      <div className="space-y-6 lg:col-span-3">
        <FriendsCard {...props} ledger={ledger} />
        <SuggestionsCard {...props} ledger={ledger} />
      </div>
      <div className="space-y-6 lg:col-span-2">
        <CashCard {...props} ledger={ledger} />
        <TelegramCard {...props} />
      </div>
    </div>
  );
}

function BalanceText({ balance }: { balance: number }) {
  if (balance > 0) return <span className="num font-medium text-owed">owes you {formatINR(balance)}</span>;
  if (balance < 0) return <span className="num font-medium">you owe {formatINR(-balance)}</span>;
  return <span className="text-muted-foreground">settled</span>;
}

function FriendsCard({ transactions, people, updateTransactions, notify, ledger }: FriendsCashProps & { ledger: Ledger }) {
  const [openId, setOpenId] = React.useState<string | null>(null);
  const totals = friendTotals(transactions);
  const rows = people
    .map((person) => {
      const linked = transactions.filter((t) => t.person_id === person.id);
      return { person, linked, t: friendTotals(linked) };
    })
    .sort((a, b) => b.t.balance - a.t.balance || b.t.given - a.t.given);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Friends</CardTitle>
        <CardDescription>What you lent, what came back, and what you gave for good</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {people.length > 0 && (
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            {[
              ["Still owed to you", rows.reduce((s, r) => s + Math.max(0, r.t.balance), 0)],
              ["Lent in total", totals.lent],
              ["Came back", totals.cameBack],
              ["Given for good", totals.given],
            ].map(([label, value], i) => (
              <div key={label}>
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className={`num mt-1 font-display text-lg font-medium ${i === 0 && value ? "text-owed" : ""}`}>
                  {formatINR(value as number)}
                </dd>
              </div>
            ))}
          </dl>
        )}

        <FriendEntryForm people={people} ledger={ledger} notify={notify} />

        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No friends yet. Add an entry above, or pick someone from the payments below.
          </p>
        ) : (
          <ul className="divide-y divide-light/[0.07]">
            {rows.map(({ person, linked, t }) => {
              const open = openId === person.id;
              return (
                <li key={person.id}>
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => setOpenId(open ? null : person.id)}
                    className="flex w-full items-center justify-between gap-3 py-3 text-left text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{person.name}</span>
                      <span className="num flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                        <span>Lent {formatINR(t.lent)}</span>
                        {t.cameBack > 0 && <span>Back {formatINR(t.cameBack)}</span>}
                        {t.given > 0 && <span>Given {formatINR(t.given)}</span>}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      <BalanceText balance={t.balance} />
                      <ChevronDown
                        className={`h-4 w-4 text-muted-foreground transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
                        aria-hidden="true"
                      />
                    </span>
                  </button>
                  {open && (
                    <FriendDetail
                      person={person}
                      linked={linked}
                      balance={t.balance}
                      ledger={ledger}
                      notify={notify}
                      updateTransactions={updateTransactions}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function FriendEntryForm({ people, ledger, notify }: Pick<FriendsCashProps, "people" | "notify"> & { ledger: Ledger }) {
  const [name, setName] = React.useState("");
  const [amount, setAmount] = React.useState("");
  const [type, setType] = React.useState<"loan" | "gift" | "back">("loan");
  const [busy, setBusy] = React.useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const person =
        matchPerson(name, people) ??
        (await ledger.addPerson({ name: name.trim(), aliases: [], usual: type === "gift" ? "gift" : "loan" }));
      if (!person) return;
      const direction = type === "back" ? "credit" : "debit";
      const saved = await ledger.addTransaction({
        ...friendFields(type === "gift" ? "gift" : "loan", direction),
        merchant: person.name,
        amount: Number(amount),
        direction,
        payment_mode: "Cash",
        person_id: person.id,
      });
      if (!saved) return;
      setAmount("");
      setName("");
      notify(
        type === "back"
          ? `Saved: ${formatINR(saved.amount)} from ${person.name}.`
          : `Saved: ${formatINR(saved.amount)} to ${person.name}${type === "gift" ? ", given for good" : ""}.`
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="grid grid-cols-2 items-end gap-3 sm:grid-cols-[1fr_7rem_1.2fr_auto]">
      <div>
        <label htmlFor="friend-name" className={labelClass}>Friend</label>
        <Input
          id="friend-name" list="friend-names" required maxLength={80} placeholder="Raj" autoComplete="off"
          value={name} onChange={(e) => setName(e.target.value)}
        />
        <datalist id="friend-names">{people.map((p) => <option key={p.id} value={p.name} />)}</datalist>
      </div>
      <div>
        <label htmlFor="friend-amount" className={labelClass}>Cash (₹)</label>
        <Input
          id="friend-amount" type="number" min="1" step="0.01" required placeholder="500"
          value={amount} onChange={(e) => setAmount(e.target.value)}
        />
      </div>
      <div>
        <label htmlFor="friend-type" className={labelClass}>What happened</label>
        <select
          id="friend-type" className={selectClass} value={type}
          onChange={(e) => setType(e.target.value as typeof type)}
        >
          <option value="loan">I lent it</option>
          <option value="gift">I gave it for good</option>
          <option value="back">They gave me money</option>
        </select>
      </div>
      <Button type="submit" size="sm" disabled={busy}>
        <Plus className="h-4 w-4" aria-hidden="true" />
        Add
      </Button>
    </form>
  );
}

function FriendDetail({
  person,
  linked,
  balance,
  ledger,
  notify,
  updateTransactions,
}: {
  person: Person;
  linked: Transaction[];
  balance: number;
  ledger: Ledger;
  notify: FriendsCashProps["notify"];
  updateTransactions: FriendsCashProps["updateTransactions"];
}) {
  const visible = linked.filter((t) => t.review_status !== "ignored");

  const writeOff = async () => {
    const saved = await ledger.addTransaction({
      merchant: person.name,
      amount: balance,
      direction: "debit",
      ...friendFields("gift", "debit"),
      payment_mode: ADJUSTMENT_MODE,
      person_id: person.id,
      notes: "Not coming back",
    });
    if (saved) {
      notify(`${formatINR(balance)} to ${person.name} now counts as spending under Friends & Family.`);
    }
  };

  return (
    <div className="space-y-4 pb-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1 basis-56">
          <label htmlFor={`usual-${person.id}`} className={labelClass}>Payments to them are usually</label>
          <select
            id={`usual-${person.id}`} className={selectClass} value={person.usual}
            onChange={(e) => ledger.updatePerson(person.id, { usual: e.target.value as PersonUsual })}
          >
            {Object.entries(USUAL_LABELS).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </div>
        {balance > 0 && (
          <Button size="sm" variant="outline" onClick={writeOff}>
            {formatINR(balance)} isn&apos;t coming back
          </Button>
        )}
      </div>

      {visible.length === 0 ? (
        <p className="text-sm text-muted-foreground">No payments yet.</p>
      ) : (
        <ul className="max-h-80 divide-y divide-light/[0.07] overflow-y-auto rounded-inner border border-rule px-3">
          {visible.map((t) => {
            const isLoan = t.classification === "transfer";
            const canSwitch = t.direction === "debit" && t.payment_mode !== ADJUSTMENT_MODE;
            return (
              <li key={t.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span className="min-w-0">
                  <span className="num font-medium">
                    {t.direction === "credit" ? "+" : "-"}
                    {formatINR(t.amount)}
                  </span>
                  <span className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                    <span>{formatShortDate(t.occurred_at)}</span>
                    <span>{t.payment_mode === ADJUSTMENT_MODE ? "Not coming back" : t.payment_mode}</span>
                    {t.notes && t.payment_mode !== ADJUSTMENT_MODE && <span className="truncate">{t.notes}</span>}
                  </span>
                </span>
                {canSwitch ? (
                  <Button
                    size="sm" variant="ghost" className="h-8 px-3 text-xs"
                    title={isLoan ? "Change to given for good" : "Change to lent"}
                    onClick={() =>
                      updateTransactions([t.id], {
                        ...friendFields(isLoan ? "gift" : "loan", "debit"),
                        review_status: "reviewed",
                      })
                    }
                  >
                    {isLoan ? "Lent" : "Given"}
                    <span className="text-muted-foreground">Change</span>
                  </Button>
                ) : (
                  <span className="text-xs text-muted-foreground">{t.direction === "credit" ? "Came back" : "Written off"}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <Button
        size="sm" variant="ghost" className="text-muted-foreground"
        onClick={() => {
          if (window.confirm(`Stop tracking ${person.name}? Their payments stay in your ledger.`)) {
            ledger.deletePerson(person.id);
          }
        }}
      >
        <Trash2 className="h-4 w-4" aria-hidden="true" />
        Stop tracking
      </Button>
    </div>
  );
}

function SuggestionsCard(props: FriendsCashProps & { ledger: Ledger }) {
  const { transactions, people } = props;
  const [picked, setPicked] = React.useState<string | null>(null);
  const [showAll, setShowAll] = React.useState(false);
  const suggestions = React.useMemo(() => suggestFriends(transactions, people), [transactions, people]);
  if (!suggestions.length) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>People you&apos;ve paid by UPI</CardTitle>
        <CardDescription>
          Pick the ones who are friends or family. Their past payments move here, and new ones follow by themselves
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <ul className="divide-y divide-light/[0.07]">
          {suggestions.slice(0, showAll ? undefined : SUGGESTIONS_SHOWN).map((s) => (
            <li key={s.alias} className="py-2.5">
              <div className="flex items-center justify-between gap-3 text-sm">
                <div className="min-w-0">
                  <div className="truncate font-medium">{s.merchant}</div>
                  <div className="num text-xs text-muted-foreground">
                    {formatINR(s.total)} in {s.count} {s.count === 1 ? "payment" : "payments"}
                  </div>
                </div>
                {picked !== s.alias && (
                  <Button size="sm" variant="outline" aria-label={`Track ${s.merchant}`} onClick={() => setPicked(s.alias)}>
                    <UserPlus className="h-4 w-4" aria-hidden="true" />
                    Track
                  </Button>
                )}
              </div>
              {picked === s.alias && <TrackForm {...props} suggestion={s} onDone={() => setPicked(null)} />}
            </li>
          ))}
        </ul>
        {suggestions.length > SUGGESTIONS_SHOWN && (
          <Button size="sm" variant="ghost" onClick={() => setShowAll((v) => !v)}>
            {showAll ? "Show fewer" : `Show all ${suggestions.length}`}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

function TrackForm({
  suggestion,
  onDone,
  transactions,
  people,
  updateTransactions,
  notify,
  ledger,
}: FriendsCashProps & { ledger: Ledger; suggestion: FriendSuggestion; onDone: () => void }) {
  const [target, setTarget] = React.useState("new");
  const [name, setName] = React.useState(displayName(suggestion.merchant));
  const [usual, setUsual] = React.useState<PersonUsual>("loan");
  const [busy, setBusy] = React.useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const existing = people.find((p) => p.id === target);
      if (existing) {
        const ok = await ledger.updatePerson(existing.id, { aliases: [...existing.aliases, suggestion.alias] });
        if (!ok) return;
      }
      const person = existing ?? (await ledger.addPerson({ name: name.trim(), aliases: [suggestion.alias], usual }));
      if (!person) return;

      const past = transactions.filter(
        (t) => !t.person_id && t.review_status !== "ignored" && normalizeName(t.merchant) === suggestion.alias
      );
      for (const direction of ["debit", "credit"] as const) {
        const ids = past.filter((t) => t.direction === direction).map((t) => t.id);
        const fields = usualFields(person.usual, direction);
        if (!ids.length) continue;
        const ok = await updateTransactions(ids, {
          person_id: person.id,
          ...(fields ? { ...fields, review_status: "reviewed" as const } : {}),
        });
        if (!ok) return;
      }
      notify(`Tracking ${person.name}. ${past.length} past ${past.length === 1 ? "payment" : "payments"} moved over.`);
      onDone();
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="mt-3 grid gap-3 rounded-inner border border-rule p-3 sm:grid-cols-2">
      {people.length > 0 && (
        <div className="sm:col-span-2">
          <label htmlFor="track-target" className={labelClass}>Who is this?</label>
          <select id="track-target" className={selectClass} value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="new">Someone new</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name} (same person, another name)</option>)}
          </select>
        </div>
      )}
      {target === "new" && (
        <>
          <div>
            <label htmlFor="track-name" className={labelClass}>Name</label>
            <Input id="track-name" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <label htmlFor="track-usual" className={labelClass}>Payments to them are usually</label>
            <select
              id="track-usual" className={selectClass} value={usual}
              onChange={(e) => setUsual(e.target.value as PersonUsual)}
            >
              {Object.entries(USUAL_LABELS).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </div>
        </>
      )}
      <div className="flex gap-2 sm:col-span-2">
        <Button type="submit" size="sm" disabled={busy}>{busy ? "Saving…" : "Track this person"}</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}

function CashCard({ transactions, counts, notify, ledger }: FriendsCashProps & { ledger: Ledger }) {
  const [amount, setAmount] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const balance = cashBalance(transactions, counts);
  const last = latestCount(counts);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const counted = Number(amount);
      const countedAt = new Date().toISOString();
      const adjustment = countAdjustment(balance, counted, countedAt);
      if (adjustment && !(await ledger.addTransaction(adjustment))) return;
      if (!(await ledger.addCount(counted, countedAt))) return;
      setAmount("");
      notify(
        balance === null
          ? `Starting with ${formatINR(counted)} in cash.`
          : !adjustment
            ? "Your cash matches exactly."
            : adjustment.direction === "debit"
              ? `${formatINR(adjustment.amount)} logged as untracked cash.`
              : `${formatINR(adjustment.amount)} more than expected. Balance corrected.`
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Cash Wallet</CardTitle>
        <CardDescription>
          Withdrawals add to it. Cash spending, lending and deposits reduce it
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div>
          <div className={`num font-display text-3xl font-medium ${balance !== null && balance < 0 ? "text-owed" : ""}`}>
            {balance === null ? "Not started" : formatINR(balance)}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {balance === null
              ? "Count the cash you have now to begin."
              : balance < 0
                ? "Below zero, so something is missing. Count your cash to correct it."
                : `Last counted ${formatShortDate(last!.counted_at)}`}
          </p>
        </div>
        <form onSubmit={submit} className="flex items-end gap-3">
          <div className="min-w-0 flex-1">
            <label htmlFor="cash-count" className={labelClass}>Cash you have right now (₹)</label>
            <Input
              id="cash-count" type="number" min="0" step="0.01" required placeholder="1400"
              value={amount} onChange={(e) => setAmount(e.target.value)}
            />
          </div>
          <Button type="submit" size="sm" disabled={busy}>Save count</Button>
        </form>
        {balance !== null && (
          <p className="text-xs text-muted-foreground">If it&apos;s less than expected, the gap is logged as Untracked Cash.</p>
        )}
      </CardContent>
    </Card>
  );
}

function TelegramCard({ supabase, telegramLinked, notify }: FriendsCashProps) {
  const [link, setLink] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const connect = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/telegram/connect", { method: "POST" });
      const data = await res.json();
      if (res.ok) setLink(data.url);
      else notify(data.error || "Couldn't connect Telegram.");
    } catch {
      notify("Couldn't connect Telegram. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Telegram Bot</CardTitle>
        <CardDescription>Add cash and lending by message</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <ul className="space-y-1.5 font-mono text-xs text-ink2">
          <li>chai 20, petrol 500</li>
          <li>gave raj 1000</li>
          <li>raj returned 300</li>
          <li>count 1400</li>
        </ul>
        {telegramLinked && <p className="text-signal">Connected</p>}
        {link ? (
          <div className="space-y-2">
            <Button size="sm" asChild>
              <a href={link} target="_blank" rel="noreferrer">
                <Send className="h-4 w-4" aria-hidden="true" />
                Open Telegram and press Start
              </a>
            </Button>
            <p className="text-xs text-muted-foreground">
              Works once, for 15 minutes. Don&apos;t share it: it gives access to your ledger.
            </p>
          </div>
        ) : (
          <Button size="sm" variant="outline" disabled={busy || !supabase} onClick={connect}>
            <Send className="h-4 w-4" aria-hidden="true" />
            {busy ? "Preparing…" : telegramLinked ? "Connect a different chat" : "Connect Telegram"}
          </Button>
        )}
        {!supabase && <p className="text-xs text-muted-foreground">Not available in demo mode.</p>}
      </CardContent>
    </Card>
  );
}
