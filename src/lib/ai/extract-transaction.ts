import { generateObject } from "ai";
import { google } from "@ai-sdk/google";
import { z } from "zod";
import type { ParsedEmail } from "../gmail/parser";
import { isRateLimitError } from "./rate-limit";

export const ExtractedTransactionSchema = z.object({
  is_financial_transaction: z
    .boolean()
    .describe("False for OTPs, promotional offers, marketing, or failed/declined alerts."),
  ignore_reason: z.string().nullable().optional(),
  amount: z.number().positive().nullable(),
  currency: z.string().default("INR"),
  direction: z.enum(["debit", "credit"]).nullable(),
  classification: z
    .enum(["expense", "income", "refund", "investment", "transfer"])
    .nullable(),
  merchant: z.string().nullable(),
  category_name: z.string().nullable(),
  payment_mode: z
    .enum(["UPI", "Credit Card", "Debit Card", "NetBanking", "IMPS/NEFT", "Auto-Debit", "Cash"])
    .nullable(),
  bank_name: z.string().nullable(),
  account_last4: z.string().nullable(),
  reference_number: z.string().nullable(),
  occurred_at: z.string().nullable(),
  is_recurring: z.boolean().default(false),
  confidence_score: z.number().min(0).max(1),
});

export type ExtractedTransaction = z.infer<typeof ExtractedTransactionSchema>;

const EXTRACTION_SYSTEM_PROMPT = `You are a precision Indian banking & financial email parser.
Extract structured transaction details from bank alerts, UPI notifications, credit/debit card alerts, salary credits, refunds, and SIP/mutual fund investments.
Rules:
- Set is_financial_transaction=false for OTPs, promotional offers, credit limit increase promos, payment reminders without actual debit, or failed/declined transactions.
- Separate classification cleanly:
  * "expense": normal purchases, dining, groceries, bills, fuel, subscriptions
  * "income": salary, freelance payout, interest credit, dividend
  * "refund": merchant refund, UPI reversal, cashback credit
  * "investment": mutual fund SIP, Groww/Zerodha/NSE/BSE/PPF/NPS/stock purchase
  * "transfer": self-transfer between user's own accounts or credit card bill payment
- Cash withdrawn from or deposited to the account at an ATM, machine or branch: payment_mode "Cash", classification "transfer", category "Self Transfer", merchant "Cash withdrawal" or "Cash deposit".
- occurred_at: ISO 8601 with the +05:30 offset. Include the time when the email states one, otherwise give the date only.
- account_last4: only the last 4 digits.
- Extract UTR / RRN / Reference number if present for deduplication.
- Suggest one clean category from: Food & Dining, Groceries, Transport & Fuel, Bills & Utilities, Shopping, Subscriptions, Health, Salary, Freelance & Bonus, Refund, SIP & Investments, Self Transfer, Uncategorized.`;

/**
 * Deterministic fallback parser used in demo/offline tests or if Gemini quota is unavailable.
 */
export function deterministicFallbackExtract(email: ParsedEmail): ExtractedTransaction {
  const combined = `${email.subject}\n${email.bodyText}`;
  const lower = combined.toLowerCase();

  // Filter out OTPs, promos, failed txns
  if (
    /\b(otp|one time password|pre-approved|apply now|declined|failed transaction)\b/i.test(combined) &&
    !/\b(debited|credited|spent|received)\b/i.test(email.subject)
  ) {
    return {
      is_financial_transaction: false,
      ignore_reason: "Non-transaction alert (OTP, promo, or failed attempt)",
      amount: null,
      currency: "INR",
      direction: null,
      classification: null,
      merchant: null,
      category_name: null,
      payment_mode: null,
      bank_name: null,
      account_last4: null,
      reference_number: null,
      occurred_at: email.receivedAt,
      is_recurring: false,
      confidence_score: 0.95,
    };
  }

  const amountMatch = combined.match(/(?:INR|Rs\.?|₹)\s*([0-9,]+(?:\.[0-9]{1,2})?)/i);
  if (!amountMatch) {
    return {
      is_financial_transaction: false,
      ignore_reason: "No currency amount found",
      amount: null,
      currency: "INR",
      direction: null,
      classification: null,
      merchant: null,
      category_name: null,
      payment_mode: null,
      bank_name: null,
      account_last4: null,
      reference_number: null,
      occurred_at: email.receivedAt,
      is_recurring: false,
      confidence_score: 0.5,
    };
  }

  const amount = Number(amountMatch[1].replace(/,/g, ""));
  const isCredit = /\b(credited|received|refund|salary|cashback)\b/i.test(combined);
  const direction: "debit" | "credit" = isCredit ? "credit" : "debit";

  const refMatch = combined.match(/(?:UTR|Ref(?:erence)?\s*(?:No\.?|#)?|RRN)[:\s-]*([A-Z0-9]{8,22})/i);
  const last4Match = combined.match(/(?:A\/c|Account|Card|ending|XX)\s*(?:no\.?\s*)?(?:XX|\*{2,4}|ending\s*)?(\d{4})\b/i);

  let bankName: string | null = null;
  if (/hdfc/i.test(combined + email.sender)) bankName = "HDFC Bank";
  else if (/icici/i.test(combined + email.sender)) bankName = "ICICI Bank";
  else if (/sbi/i.test(combined + email.sender)) bankName = "SBI";
  else if (/axis/i.test(combined + email.sender)) bankName = "Axis Bank";
  else if (/kotak/i.test(combined + email.sender)) bankName = "Kotak Mahindra";

  let paymentMode: ExtractedTransaction["payment_mode"] = "UPI";
  if (/credit card/i.test(combined)) paymentMode = "Credit Card";
  else if (/debit card/i.test(combined)) paymentMode = "Debit Card";
  else if (/neft|imps|rtgs/i.test(combined)) paymentMode = "IMPS/NEFT";
  else if (/autopay|nach|mandate|sip/i.test(combined)) paymentMode = "Auto-Debit";
  else if (/upi|vpa/i.test(combined)) paymentMode = "UPI";
  else paymentMode = "NetBanking";

  const merchantMatch =
    combined.match(/(?:to VPA|to|at|towards|from)\s+([A-Za-z0-9 &._-]{2,40}?)(?:\s+on|\s+via|\s+Ref|\s+UTR|\.|,|\n|$)/i);
  const merchant = (merchantMatch?.[1] || "Unknown Merchant").trim();

  let classification: ExtractedTransaction["classification"] = "expense";
  let categoryName = "Uncategorized";
  let isRecurring = false;

  if (/salary|payroll/i.test(lower)) {
    classification = "income";
    categoryName = "Salary";
    isRecurring = true;
  } else if (/refund|reversal|cashback/i.test(lower)) {
    classification = "refund";
    categoryName = "Refund";
  } else if (/sip|mutual fund|groww|zerodha|indian clearing corp|iccl|nps/i.test(lower)) {
    classification = "investment";
    categoryName = "SIP & Investments";
    isRecurring = /sip|mandate|autopay/i.test(lower);
  } else if (/self transfer|own account|credit card bill|cred club/i.test(lower)) {
    classification = "transfer";
    categoryName = "Self Transfer";
  } else if (direction === "credit") {
    classification = "income";
    categoryName = "Freelance & Bonus";
  } else if (/swiggy|zomato|starbucks|cafe|restaurant|dominos/i.test(lower)) {
    categoryName = "Food & Dining";
  } else if (/blinkit|zepto|bigbasket|dmart|instamart/i.test(lower)) {
    categoryName = "Groceries";
  } else if (/uber|ola|hpcl|iocl|bpcl|petrol|fuel|fastag/i.test(lower)) {
    categoryName = "Transport & Fuel";
  } else if (/netflix|spotify|youtube|icloud|chatgpt|jiofiber|airtel|electricity|torrent power/i.test(lower)) {
    categoryName = /jiofiber|airtel|electricity|torrent power/i.test(lower)
      ? "Bills & Utilities"
      : "Subscriptions";
    isRecurring = true;
  } else if (/amazon|flipkart|myntra|nykaa/i.test(lower)) {
    categoryName = "Shopping";
  }

  return {
    is_financial_transaction: true,
    ignore_reason: null,
    amount,
    currency: "INR",
    direction,
    classification,
    merchant,
    category_name: categoryName,
    payment_mode: paymentMode,
    bank_name: bankName,
    account_last4: last4Match?.[1] || null,
    reference_number: refMatch?.[1] || null,
    occurred_at: email.receivedAt,
    is_recurring: isRecurring,
    confidence_score: categoryName === "Uncategorized" ? 0.72 : 0.92,
  };
}

export async function extractTransactionFromEmail(
  email: ParsedEmail
): Promise<ExtractedTransaction> {
  if (!process.env.GOOGLE_GENERATIVE_AI_API_KEY) {
    return deterministicFallbackExtract(email);
  }

  // Lite models handle this schema-constrained task well and are far less often overloaded.
  // The second entry is a fallback for when the pinned model is busy or retired.
  let lastError: unknown;
  for (const modelId of EXTRACTION_MODELS) {
    try {
      const { object } = await generateObject({
        model: google(modelId),
        schema: ExtractedTransactionSchema,
        // The sync retries with the right delay. Retrying here as well only burns quota.
        maxRetries: 0,
        system: EXTRACTION_SYSTEM_PROMPT,
        prompt: [
          `Sender: ${email.sender}`,
          `Subject: ${email.subject}`,
          `Received At: ${email.receivedAt}`,
          `Body:\n${email.bodyText}`,
        ].join("\n"),
      });
      return object;
    } catch (err) {
      // Another model won't help here, and the extra calls make the limit worse.
      if (isRateLimitError(err)) throw err;
      lastError = err;
    }
  }
  throw lastError;
}

export const EXTRACTION_MODELS = ["gemini-3.5-flash-lite", "gemini-flash-lite-latest"];
