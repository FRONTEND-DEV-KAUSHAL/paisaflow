export type ParsedEntry =
  | { kind: "spend"; what: string; amount: number; daysAgo: number }
  | { kind: "income"; what: string; amount: number; daysAgo: number }
  | {
      kind: "friend";
      name: string;
      direction: "debit" | "credit";
      gift: boolean;
      amount: number;
      daysAgo: number;
      note: string | null;
    };

export type ParsedMessage =
  | { type: "help" }
  | { type: "start"; code: string | null }
  | { type: "count"; amount: number }
  | { type: "query"; what: "balance" | "today" | "month" | "friends" }
  | { type: "friend_query"; name: string }
  | { type: "entries"; entries: ParsedEntry[]; digital: string[]; unclear: string[] };

const MAX_AMOUNT = 9_999_999;
const DIGITAL =
  /\b(upi|g\s?pay|google\s?pay|phone\s?pe|paytm|bhim|net\s?banking|bank\s?transfer|(?:credit|debit)\s?card)\b/;

/** The largest number in the text: "2 chai 40" is ₹40, "gave raj 1000 for 2 days" is ₹1,000. */
export function findAmount(text: string): { amount: number; rest: string } | null {
  const re = /(?:₹|\brs\.?|\binr)?\s*(\d+(?:\.\d{1,2})?)\s*(k|lakhs?|lacs?)?(?![\w.]*\w)\s*(?:\/-|₹|rs\b\.?|rupees?\b|rupiya\b)?/g;
  let best: { amount: number; start: number; end: number } | null = null;
  for (const m of Array.from(text.matchAll(re))) {
    const unit = m[2] === "k" ? 1_000 : m[2] ? 100_000 : 1;
    const amount = Math.round(Number(m[1]) * unit * 100) / 100;
    if (!best || amount > best.amount) {
      best = { amount, start: m.index!, end: m.index! + m[0].length };
    }
  }
  if (!best || best.amount <= 0 || best.amount > MAX_AMOUNT) return null;
  return { amount: best.amount, rest: tidy(`${text.slice(0, best.start)} ${text.slice(best.end)}`) };
}

const tidy = (s: string) => s.replace(/\s+/g, " ").replace(/^[\s:.\-–]+|[\s:.\-–]+$/g, "").trim();
const title = (s: string) => s.replace(/(^|\s)\S/g, (c) => c.toUpperCase());

function friendEntry(rest: string) {
  let text = rest;
  let gift = false;
  // "gave raj 500 gift", "gave raj 500 no return"
  const forGood = /\b(as\s+a?\s*gift|gift|no\s+return|not\s+(?:coming\s+)?back|for\s+good|forever)\b/;
  const startsGift = /^(gift(?:ed)?|treat(?:ed)?|donat(?:e|ed))\b/;
  if (startsGift.test(text)) {
    gift = true;
    text = text.replace(startsGift, "gave");
  } else if (/^(gave|given|lent|sent)\b/.test(text) && forGood.test(text)) {
    gift = true;
    text = tidy(text.replace(forGood, " "));
  }

  let note: string | null = null;
  const forAt = text.search(/\sfor\s/);
  if (forAt > 0) {
    note = tidy(text.slice(forAt + 5)) || null;
    text = tidy(text.slice(0, forAt));
  }

  const patterns: Array<[RegExp, "debit" | "credit"]> = [
    // Money coming to you
    [/^(?:got|received|took|borrowed|collected)\s+(?:back\s+)?from\s+(.+)$/, "credit"],
    [/^borrowed\s+(.+)$/, "credit"],
    [/^(.+?)\s+(?:returned|repaid|gave\s+back|paid\s+back|sent\s+back|gave\s+me|paid\s+me|gave\s+me\s+back)$/, "credit"],
    // Money going from you
    [/^(?:paid\s+back|gave\s+back|returned|repaid)\s+(?:to\s+)?(.+)$/, "debit"],
    [/^(?:gave|given|lent|lend|loaned|loan|sent)\s+(?:to\s+)?(.+)$/, "debit"],
    [/^(.+?)\s+ko\s+(?:diya|diye|udhar(?:\s+diya)?)$/, "debit"],
  ];
  for (const [re, direction] of patterns) {
    const m = text.match(re);
    const name = m && tidy(m[1].replace(/\b(cash|back|to|from)\b/g, " "));
    if (name && name.length <= 40 && !/\d/.test(name)) {
      return { name: title(name), direction, gift: gift && direction === "debit", note };
    }
  }
  return null;
}

export function parseMessage(input: string): ParsedMessage {
  const text = input.trim().toLowerCase().replace(/^\/(\w+)@\w+/, "/$1");

  const start = input.trim().match(/^\/start(?:@\w+)?(?:\s+(\S+))?$/i);
  if (start) return { type: "start", code: start[1] ?? null };
  if (!text || /^\/?(help|hi|hello|hey|\?)$/.test(text)) return { type: "help" };
  if (/^\/?(balance|wallet|cash)$/.test(text)) return { type: "query", what: "balance" };
  if (/^\/?(today|aaj)$/.test(text)) return { type: "query", what: "today" };
  if (/^\/?(month|this month)$/.test(text)) return { type: "query", what: "month" };
  if (/^\/?(friends?|loans?|lent|owed|who owes(?: me)?\??)$/.test(text)) {
    return { type: "query", what: "friends" };
  }

  // 1,000 and 1,00,000 are one number, not a list
  const plain = text.replace(/(\d),(?=\d{2,3}(?!\d))/g, "$1");

  const count = plain.match(/^\/?(?:count|counted|cash count|wallet)\s+(.+)$/);
  if (count) {
    if (/^(?:₹|rs\.?)?\s*0+$/.test(count[1].trim())) return { type: "count", amount: 0 };
    const found = findAmount(count[1]);
    if (found && !found.rest) return { type: "count", amount: found.amount };
  }

  const entries: ParsedEntry[] = [];
  const digital: string[] = [];
  const unclear: string[] = [];
  for (const raw of plain.split(/[,;\n]+/)) {
    let segment = tidy(raw);
    if (!segment) continue;
    if (DIGITAL.test(segment)) {
      digital.push(segment);
      continue;
    }
    let daysAgo = 0;
    segment = tidy(
      segment.replace(/\b(yesterday|kal|gaikale)\b/, () => ((daysAgo = 1), " ")).replace(/\b(today|aaj|aaje)\b/, " ")
    );
    const found = findAmount(segment);
    if (!found || !found.rest) {
      unclear.push(segment);
      continue;
    }
    const rest = tidy(found.rest.replace(/\b(?:in\s+)?cash\b/, " "));
    const friend = friendEntry(rest);
    if (friend) {
      entries.push({ kind: "friend", amount: found.amount, daysAgo, ...friend });
      continue;
    }
    const income = rest.match(/^(?:got|received|earned)\b\s*(?:from\s+)?(.*)$/);
    if (income) {
      entries.push({ kind: "income", what: title(income[1] || "Cash received"), amount: found.amount, daysAgo });
      continue;
    }
    const what = tidy(rest.replace(/^(?:spent|paid|bought|spend)\b/, " ").replace(/^\s*(?:on|for|to)\s+/, " "));
    if (what.length < 2) unclear.push(segment);
    else entries.push({ kind: "spend", what: title(what).slice(0, 80), amount: found.amount, daysAgo });
  }

  if (!entries.length && !digital.length && unclear.length === 1 && !/\d/.test(unclear[0]) && unclear[0].length <= 40) {
    return { type: "friend_query", name: unclear[0] };
  }
  return { type: "entries", entries, digital, unclear };
}
