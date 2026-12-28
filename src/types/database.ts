export type TransactionDirection = "debit" | "credit";
export type TransactionClassification =
  | "expense"
  | "income"
  | "refund"
  | "investment"
  | "transfer";
export type ReviewStatus =
  | "auto_approved"
  | "needs_review"
  | "reviewed"
  | "ignored";

export interface Transaction {
  id: string;
  user_id: string;
  account_id?: string | null;
  category_name: string;
  gmail_message_id?: string | null;
  reference_number?: string | null;
  dedup_fingerprint?: string | null;
  occurred_at: string;
  amount: number;
  currency: string;
  direction: TransactionDirection;
  classification: TransactionClassification;
  merchant: string;
  description?: string | null;
  payment_mode: string;
  bank_name?: string | null;
  account_last4?: string | null;
  is_recurring: boolean;
  review_status: ReviewStatus;
  confidence_score: number;
  email_sender?: string | null;
  email_subject?: string | null;
  raw_snippet?: string | null;
  notes?: string | null;
  person_id?: string | null;
}

export interface Budget {
  id: string;
  category_name: string;
  monthly_limit: number;
  alert_threshold_pct: number;
}

export interface SyncRun {
  id: string;
  trigger_source: string;
  started_at: string;
  completed_at?: string | null;
  emails_scanned: number;
  transactions_created: number;
  duplicates_skipped: number;
  needs_review_count: number;
  status: "running" | "completed" | "failed";
  error_message?: string | null;
}

export interface MerchantRuleRow {
  id: string;
  match_pattern: string;
  assigned_category: string;
  assigned_classification: TransactionClassification;
  is_recurring: boolean;
}

export interface GmailConnection {
  google_email: string;
  sync_status: "connected" | "syncing" | "error" | "disconnected";
  last_error: string | null;
}

export type PersonUsual = "loan" | "gift" | "ask";

export interface Person {
  id: string;
  name: string;
  aliases: string[];
  usual: PersonUsual;
}

export interface CashCount {
  id: string;
  amount: number;
  counted_at: string;
}
