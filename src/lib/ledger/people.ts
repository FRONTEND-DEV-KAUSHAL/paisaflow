import type { Person, PersonUsual, Transaction } from "../../types/database";

export const LENT_CATEGORY = "Lent & Borrowed";
export const GIVEN_CATEGORY = "Friends & Family";
/** Payment mode of a write-off: it changes a balance, but no money moves. */
export const ADJUSTMENT_MODE = "Adjustment";

/** "Mr RAHULBHAI  VIKANI" and "RAHULBHAI VIKANI" are the same person to the bank. */
export function normalizeName(value: string): string {
  return value
    .toLowerCase()
    .replace(/^\s*(mr|mrs|ms|miss|shri|smt)\.?\s+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function matchPerson<T extends Pick<Person, "name" | "aliases">>(
  merchant: string,
  people: T[]
): T | undefined {
  const name = normalizeName(merchant);
  return people.find((p) => p.aliases.includes(name) || normalizeName(p.name) === name);
}

/** How a payment to or from a friend is filed. Money coming in from a friend is never income. */
export function friendFields(
  kind: "loan" | "gift",
  direction: Transaction["direction"]
): Pick<Transaction, "classification" | "category_name"> {
  return kind === "gift" && direction === "debit"
    ? { classification: "expense", category_name: GIVEN_CATEGORY }
    : { classification: "transfer", category_name: LENT_CATEGORY };
}

/** Null means the user decides. Only money going out needs that: money from a friend is never income. */
export function usualFields(usual: PersonUsual, direction: Transaction["direction"]) {
  if (direction === "credit") return friendFields("loan", "credit");
  return usual === "ask" ? null : friendFields(usual, direction);
}

export interface FriendTotals {
  lent: number;
  given: number;
  cameBack: number;
  /** Above zero: they owe you. Below zero: you owe them. */
  balance: number;
}

export function friendTotals(transactions: Transaction[]): FriendTotals {
  const t = { lent: 0, given: 0, cameBack: 0, writtenOff: 0 };
  for (const tx of transactions) {
    if (!tx.person_id || tx.review_status === "ignored") continue;
    const amount = Number(tx.amount);
    if (tx.direction === "credit") t.cameBack += amount;
    else if (tx.payment_mode === ADJUSTMENT_MODE) t.writtenOff += amount;
    else if (tx.classification === "transfer") t.lent += amount;
    else t.given += amount;
  }
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    lent: round(t.lent),
    given: round(t.given + t.writtenOff),
    cameBack: round(t.cameBack),
    balance: round(t.lent - t.cameBack - t.writtenOff),
  };
}

export interface FriendSuggestion {
  merchant: string;
  alias: string;
  count: number;
  total: number;
}

const BUSINESS =
  /\b(ltd|limited|pvt|llp|inc|india|store|stores|mart|super|shop|cafe|coffee|restaurant|food|foods|hotel|pizza|sandwich|petroleum|petrol|fuel|bp|hp|medical|pharmacy|hospital|clinic|stationery|selection|traders|enterprises?|agency|retail|limited|services|exports?|fund|funds|autopay|commerce|blinkit|zepto|swiggy|zomato|amazon|flipkart|machine|branch|atm|pan|tea|centre|center|bhature|brothers|sweets|bakery|dairy|electric\w*|power|broadband|recharge|m\/s)\b|m\/s/i;

/** People you send money to who aren't tracked yet, biggest totals first. */
export function suggestFriends(
  transactions: Transaction[],
  people: Person[],
  minTotal = 500
): FriendSuggestion[] {
  const found = new Map<string, FriendSuggestion>();
  for (const tx of transactions) {
    if (tx.person_id || tx.direction !== "debit" || tx.review_status === "ignored") continue;
    if (tx.payment_mode !== "UPI" && tx.payment_mode !== "IMPS/NEFT") continue;
    if (tx.is_recurring || tx.classification === "investment") continue;
    if (BUSINESS.test(tx.merchant) || matchPerson(tx.merchant, people)) continue;
    const alias = normalizeName(tx.merchant);
    const s = found.get(alias) ?? { merchant: tx.merchant, alias, count: 0, total: 0 };
    s.count++;
    s.total += Number(tx.amount);
    found.set(alias, s);
  }
  return Array.from(found.values())
    .filter((s) => s.total >= minTotal)
    .sort((a, b) => b.total - a.total);
}

/** A readable first guess: "MOTISARIYA PRINCE VIJAYBHAI" to "Motisariya Prince Vijaybhai" */
export function displayName(merchant: string): string {
  return normalizeName(merchant.split("@")[0])
    .split(" ")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ")
    .slice(0, 80);
}
