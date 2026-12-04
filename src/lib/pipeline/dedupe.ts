import crypto from "crypto";
import type { ExtractedTransaction } from "../ai/extract-transaction";

export interface DedupIndex {
  gmailMessageIds: Set<string>;
  referenceNumbers: Set<string>;
  fingerprints: Set<string>;
}

export function buildDedupFingerprint(tx: {
  occurred_at: string;
  amount: number;
  direction: string;
  reference_number?: string | null;
  merchant: string;
}): string {
  const day = new Date(tx.occurred_at).toISOString().slice(0, 10);
  const normalizedAmount = Number(tx.amount).toFixed(2);
  const keyPart = tx.reference_number
    ? `ref:${tx.reference_number.trim().toUpperCase()}`
    : `m:${tx.merchant.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 20)}`;

  return crypto
    .createHash("sha256")
    .update(`${day}|${normalizedAmount}|${tx.direction}|${keyPart}`)
    .digest("hex")
    .slice(0, 32);
}

export function checkDuplicate(
  gmailMessageId: string,
  extracted: ExtractedTransaction,
  index: DedupIndex
): { isDuplicate: boolean; reason?: string; fingerprint: string } {
  const fingerprint = buildDedupFingerprint({
    occurred_at: extracted.occurred_at || new Date().toISOString(),
    amount: extracted.amount || 0,
    direction: extracted.direction || "debit",
    reference_number: extracted.reference_number,
    merchant: extracted.merchant || "unknown",
  });

  if (gmailMessageId && index.gmailMessageIds.has(gmailMessageId)) {
    return { isDuplicate: true, reason: "Duplicate Gmail message ID", fingerprint };
  }
  if (
    extracted.reference_number &&
    index.referenceNumbers.has(extracted.reference_number.trim().toUpperCase())
  ) {
    return { isDuplicate: true, reason: "Duplicate UTR / Reference Number", fingerprint };
  }
  if (index.fingerprints.has(fingerprint)) {
    return { isDuplicate: true, reason: "Duplicate transaction fingerprint", fingerprint };
  }

  return { isDuplicate: false, fingerprint };
}
