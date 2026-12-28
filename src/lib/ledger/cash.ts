import type { CashCount, Transaction } from "../../types/database";

type CashTx = Pick<
  Transaction,
  "amount" | "direction" | "payment_mode" | "gmail_message_id" | "occurred_at" | "review_status"
>;

/**
 * How a transaction changes the cash in your pocket.
 * An entry you made yourself is cash spent or received. A cash entry from a bank email is the
 * opposite: a withdrawal (debit) puts cash in your pocket and a deposit (credit) takes it out.
 */
export function cashDelta(tx: CashTx): number {
  if (tx.payment_mode !== "Cash" || tx.review_status === "ignored") return 0;
  const intoPocket = tx.gmail_message_id ? tx.direction === "debit" : tx.direction === "credit";
  return intoPocket ? Number(tx.amount) : -Number(tx.amount);
}

export function latestCount(counts: CashCount[]): CashCount | undefined {
  return counts.reduce<CashCount | undefined>(
    (best, c) => (!best || new Date(c.counted_at) > new Date(best.counted_at) ? c : best),
    undefined
  );
}

/** What should be in your pocket now. Null until the first count gives it a starting point. */
export function cashBalance(transactions: CashTx[], counts: CashCount[]): number | null {
  const last = latestCount(counts);
  if (!last) return null;
  const since = new Date(last.counted_at).getTime();
  const moved = transactions
    .filter((t) => new Date(t.occurred_at).getTime() > since)
    .reduce((s, t) => s + cashDelta(t), 0);
  return Math.round((Number(last.amount) + moved) * 100) / 100;
}

/** The entry that explains the gap between the expected and the counted cash, if there is one. */
export function countAdjustment(expected: number | null, counted: number, countedAt: string) {
  if (expected === null) return null;
  const gap = Math.round((expected - counted) * 100) / 100;
  if (gap === 0) return null;
  const missing = gap > 0;
  return {
    merchant: missing ? "Untracked cash" : "Extra cash found",
    amount: Math.abs(gap),
    currency: "INR",
    direction: missing ? ("debit" as const) : ("credit" as const),
    classification: missing ? ("expense" as const) : ("transfer" as const),
    category_name: missing ? "Untracked Cash" : "Self Transfer",
    payment_mode: "Cash",
    bank_name: "Cash count",
    is_recurring: false,
    review_status: "reviewed" as const,
    confidence_score: 1,
    // At the count itself, so it is part of that count and not a movement after it.
    occurred_at: countedAt,
  };
}
