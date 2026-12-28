import type { ExtractedTransaction } from "../ai/extract-transaction";
import type { ReviewStatus, TransactionClassification } from "../../types/database";

export interface MerchantRule {
  match_pattern: string;
  assigned_category: string;
  assigned_classification: TransactionClassification;
  is_recurring: boolean;
}

export interface ReconciledTransaction {
  amount: number;
  currency: string;
  direction: "debit" | "credit";
  classification: TransactionClassification;
  merchant: string;
  category_name: string;
  payment_mode: string;
  bank_name: string | null;
  account_last4: string | null;
  reference_number: string | null;
  occurred_at: string;
  is_recurring: boolean;
  confidence_score: number;
  review_status: ReviewStatus;
}

const DIRECTION_OF: Record<TransactionClassification, "debit" | "credit" | null> = {
  expense: "debit",
  investment: "debit",
  income: "credit",
  refund: "credit",
  transfer: null, // goes both ways
};

/** Two rules for the same name conflict unless one is for money in and the other for money out. */
export function rulesConflict(a: MerchantRule, b: MerchantRule): boolean {
  const [x, y] = [DIRECTION_OF[a.assigned_classification], DIRECTION_OF[b.assigned_classification]];
  return (
    a.match_pattern.trim().toLowerCase() === b.match_pattern.trim().toLowerCase() &&
    (!x || !y || x === y)
  );
}

/** The most specific rule for this merchant that also fits the money's direction. */
export function findMerchantRule<T extends MerchantRule>(
  merchant: string,
  direction: "debit" | "credit",
  rules: T[]
): T | undefined {
  const name = merchant.toLowerCase();
  return rules
    .filter((r) => {
      const pattern = r.match_pattern.trim().toLowerCase();
      const expected = DIRECTION_OF[r.assigned_classification];
      // A rule for paying a friend must not turn money they send back into an expense.
      return pattern && name.includes(pattern) && (!expected || expected === direction);
    })
    .sort((a, b) => b.match_pattern.trim().length - a.match_pattern.trim().length)[0];
}

export function reconcileTransaction(
  extracted: ExtractedTransaction,
  rules: MerchantRule[] = []
): ReconciledTransaction {
  const merchant = (extracted.merchant || "Unknown Merchant").trim();
  let category = extracted.category_name || "Uncategorized";
  let classification: TransactionClassification = extracted.classification || "expense";
  let isRecurring = extracted.is_recurring;

  // Apply deterministic user rules first
  const matchedRule = findMerchantRule(merchant, extracted.direction || "debit", rules);
  if (matchedRule) {
    category = matchedRule.assigned_category;
    classification = matchedRule.assigned_classification;
    isRecurring = matchedRule.is_recurring;
  }

  // Cash in a bank email is money moving between the account and your pocket: a withdrawal isn't
  // spending and a deposit isn't salary. A deposit could still be real income, so ask.
  const bankCash = extracted.payment_mode === "Cash" && !matchedRule;
  if (bankCash) {
    category = "Self Transfer";
    classification = "transfer";
  }

  // Low confidence is mostly doubt about the category, which a user rule settles.
  const minConfidence = matchedRule ? 0.6 : 0.85;
  const reviewStatus: ReviewStatus =
    extracted.confidence_score < minConfidence ||
    category === "Uncategorized" ||
    (bankCash && extracted.direction === "credit") ||
    (extracted.amount || 0) >= 50000
      ? "needs_review"
      : "auto_approved";

  return {
    amount: extracted.amount!,
    currency: extracted.currency || "INR",
    direction: extracted.direction || "debit",
    classification,
    merchant,
    category_name: category,
    payment_mode: extracted.payment_mode || "UPI",
    bank_name: extracted.bank_name,
    account_last4: extracted.account_last4?.replace(/\D/g, "").slice(-4) || null,
    reference_number: extracted.reference_number,
    occurred_at: extracted.occurred_at || new Date().toISOString(),
    is_recurring: isRecurring,
    confidence_score: extracted.confidence_score,
    review_status: reviewStatus,
  };
}
