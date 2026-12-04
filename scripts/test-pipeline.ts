import assert from "node:assert/strict";
import type { ParsedEmail } from "../src/lib/gmail/parser";
import { extractTransactionFromEmail } from "../src/lib/ai/extract-transaction";
import { checkDuplicate, type DedupIndex } from "../src/lib/pipeline/dedupe";
import { reconcileTransaction, type MerchantRule } from "../src/lib/pipeline/reconcile";

const FIXTURES: ParsedEmail[] = [
  {
    gmailMessageId: "msg_001",
    sender: "alerts@hdfcbank.net",
    subject: "UPI txn alert: Rs. 485.00 debited from HDFC Bank A/c XX4821",
    receivedAt: "2026-12-01T13:20:00.000Z",
    bodyText: "Dear Customer, Rs. 485.00 has been debited from A/c XX4821 to VPA swiggy@axisbank on 01-12-26 via UPI. UTR: 633512984512.",
    snippet: "Rs. 485.00 debited to swiggy@axisbank",
  },
  {
    gmailMessageId: "msg_002",
    sender: "credit_cards@icicibank.com",
    subject: "Transaction Alert: INR 2,340.00 spent on ICICI Credit Card XX9014",
    receivedAt: "2026-12-01T16:05:00.000Z",
    bodyText: "INR 2,340.00 was spent on your ICICI Bank Credit Card ending 9014 at AMAZON PAY INDIA on 01-Dec-2026. Ref No: ICIC99823112.",
    snippet: "INR 2,340.00 spent at AMAZON PAY INDIA",
  },
  {
    gmailMessageId: "msg_003",
    sender: "alerts@axisbank.com",
    subject: "Salary Credited: INR 95,000.00 to A/c XX3310",
    receivedAt: "2026-12-01T04:30:00.000Z",
    bodyText: "Dear Customer, INR 95,000.00 has been credited to your Axis Bank A/c XX3310 towards Monthly Salary NEFT. Reference: AXS2026120199.",
    snippet: "INR 95,000.00 salary credited",
  },
  {
    gmailMessageId: "msg_004",
    sender: "alerts@icicibank.com",
    subject: "Refund Received: Rs. 899.00 credited to Card XX9014",
    receivedAt: "2026-12-01T18:10:00.000Z",
    bodyText: "A refund of Rs. 899.00 from MYNTRA DESIGNS has been credited to your ICICI Credit Card XX9014. Ref: RFD88371221.",
    snippet: "Refund of Rs. 899.00 from MYNTRA",
  },
  {
    gmailMessageId: "msg_005",
    sender: "alerts@hdfcbank.net",
    subject: "AutoPay Mandate Debited: Rs. 10,000.00 for Mutual Fund SIP",
    receivedAt: "2026-12-02T03:45:00.000Z",
    bodyText: "Rs. 10,000.00 debited from A/c XX4821 towards Indian Clearing Corp Groww SIP AutoPay Mandate. UTR: 633600112233.",
    snippet: "Rs. 10,000.00 debited for Groww SIP",
  },
  {
    gmailMessageId: "msg_006",
    sender: "alerts@hdfcbank.net",
    subject: "Transfer Alert: Rs. 15,000.00 debited for Self Transfer",
    receivedAt: "2026-12-02T05:15:00.000Z",
    bodyText: "Rs. 15,000.00 debited from A/c XX4821 towards Self Transfer to Own Account via IMPS. Ref: IMPS77229100.",
    snippet: "Rs. 15,000.00 self transfer",
  },
  {
    gmailMessageId: "msg_007_dup",
    sender: "noreply@phonepe.com",
    subject: "Payment of Rs. 485.00 to Swiggy successful",
    receivedAt: "2026-12-01T13:20:05.000Z",
    bodyText: "You paid Rs. 485.00 via UPI to Swiggy. UTR: 633512984512.",
    snippet: "Duplicate UPI alert with same UTR",
  },
  {
    gmailMessageId: "msg_008_otp",
    sender: "alerts@hdfcbank.net",
    subject: "One Time Password for your transaction",
    receivedAt: "2026-12-02T06:00:00.000Z",
    bodyText: "Your OTP is 849201 for Rs. 4,500.00. Do not share with anyone.",
    snippet: "OTP email to ignore",
  },
];

async function run() {
  const dedup: DedupIndex = {
    gmailMessageIds: new Set(),
    referenceNumbers: new Set(),
    fingerprints: new Set(),
  };

  const rules: MerchantRule[] = [
    {
      match_pattern: "swiggy",
      assigned_category: "Food & Dining",
      assigned_classification: "expense",
      is_recurring: false,
    },
  ];

  const saved: Array<{ id: string; classification: string; amount: number; category: string; review: string }> = [];
  let duplicatesSkipped = 0;
  let ignoredNonTx = 0;

  for (const email of FIXTURES) {
    const extracted = await extractTransactionFromEmail(email);
    if (!extracted.is_financial_transaction || !extracted.amount) {
      ignoredNonTx++;
      continue;
    }

    const dup = checkDuplicate(email.gmailMessageId, extracted, dedup);
    if (dup.isDuplicate) {
      duplicatesSkipped++;
      continue;
    }

    const reconciled = reconcileTransaction(extracted, rules);
    dedup.gmailMessageIds.add(email.gmailMessageId);
    dedup.fingerprints.add(dup.fingerprint);
    if (reconciled.reference_number) {
      dedup.referenceNumbers.add(reconciled.reference_number.toUpperCase());
    }

    saved.push({
      id: email.gmailMessageId,
      classification: reconciled.classification,
      amount: reconciled.amount,
      category: reconciled.category_name,
      review: reconciled.review_status,
    });
  }

  assert.equal(saved.length, 6, "Expected 6 unique financial transactions saved");
  assert.equal(duplicatesSkipped, 1, "Expected 1 duplicate UTR skipped");
  assert.equal(ignoredNonTx, 1, "Expected 1 OTP email ignored");

  const byId = Object.fromEntries(saved.map((s) => [s.id, s]));
  assert.equal(byId.msg_001.classification, "expense");
  assert.equal(byId.msg_001.category, "Food & Dining");
  assert.equal(byId.msg_002.classification, "expense");
  assert.equal(byId.msg_003.classification, "income");
  assert.equal(byId.msg_004.classification, "refund");
  assert.equal(byId.msg_005.classification, "investment");
  assert.equal(byId.msg_006.classification, "transfer");

  console.log("PIPELINE_TEST_PASS", JSON.stringify({ savedCount: saved.length, duplicatesSkipped, ignoredNonTx, saved }, null, 2));
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
