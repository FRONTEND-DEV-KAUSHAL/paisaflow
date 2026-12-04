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

export function reconcileTransaction(
  extracted: ExtractedTransaction,
  rules: MerchantRule[] = []
): ReconciledTransaction {
  const merchant = (extracted.merchant || "Unknown Merchant").trim();
  let category = extracted.category_name || "Uncategorized";
  let classification: TransactionClassification = extracted.classification || "expense";
  let isRecurring = extracted.is_recurring;

  // Apply deterministic user rules first
  const matchedRule = rules.find((r) =>
    merchant.toLowerCase().includes(r.match_pattern.toLowerCase())
  );
  if (matchedRule) {
    category = matchedRule.assigned_category;
    classification = matchedRule.assigned_classification;
    isRecurring = matchedRule.is_recurring;
  }

  // Flag low-confidence or high-value uncategorized items for review
  const reviewStatus: ReviewStatus =
    extracted.confidence_score < 0.85 ||
    category === "Uncategorized" ||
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
    account_last4: extracted.account_last4,
    reference_number: extracted.reference_number,
    occurred_at: extracted.occurred_at || new Date().toISOString(),
    is_recurring: isRecurring,
    confidence_score: extracted.confidence_score,
    review_status: reviewStatus,
  };
}
