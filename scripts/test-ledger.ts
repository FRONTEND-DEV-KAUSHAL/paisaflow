import assert from "node:assert/strict";
import { cashBalance, countAdjustment } from "../src/lib/ledger/cash";
import { guessCategory } from "../src/lib/ledger/categorize";
import { friendFields, friendTotals, matchPerson, suggestFriends, usualFields } from "../src/lib/ledger/people";
import { reconcileTransaction } from "../src/lib/pipeline/reconcile";
import { isFromTelegram, webhookSecret } from "../src/lib/telegram/api";
import { findFriends } from "../src/lib/telegram/handle";
import { budgetAlerts } from "../src/lib/telegram/notify";
import { parseMessage, type ParsedEntry } from "../src/lib/telegram/parse";
import type { Person, Transaction } from "../src/types/database";

const entries = (text: string) => {
  const p = parseMessage(text);
  assert.equal(p.type, "entries", `${text} -> ${JSON.stringify(p)}`);
  return p as Extract<typeof p, { type: "entries" }>;
};
const short = (e: ParsedEntry) =>
  e.kind === "friend"
    ? `${e.direction === "debit" ? "to" : "from"} ${e.name} ${e.amount}${e.gift ? " gift" : ""}${e.note ? ` (${e.note})` : ""}`
    : `${e.kind} ${e.what} ${e.amount}`;
const expect = (text: string, ...want: string[]) => assert.deepEqual(entries(text).entries.map(short), want, text);

// Spending
expect("chai 20", "spend Chai 20");
expect("Petrol 500, sabzi 120", "spend Petrol 500", "spend Sabzi 120");
expect("petrol 500,sabzi 120", "spend Petrol 500", "spend Sabzi 120");
expect("20 chai", "spend Chai 20");
expect("2 chai 40", "spend 2 Chai 40");
expect("spent 200 on petrol", "spend Petrol 200");
expect("chai ₹20\nlunch rs. 150", "spend Chai 20", "spend Lunch 150");
expect("rent 12,500", "spend Rent 12500");
expect("bike 1,20,000", "spend Bike 120000");
expect("shoes 2.5k", "spend Shoes 2500");
expect("got 500", "income Cash Received 500");
assert.equal(entries("chai 20 yesterday").entries[0].daysAgo, 1);

// Friends
expect("gave raj 1000", "to Raj 1000");
expect("Gave 1000 to Raj Patel", "to Raj Patel 1000");
expect("lent raj 2k for petrol", "to Raj 2000 (petrol)");
expect("gave raj 1000 for 2 days", "to Raj 1000 (2 days)");
expect("gave raj 500 gift", "to Raj 500 gift");
expect("gift raj 500", "to Raj 500 gift");
expect("gave raj 500 no return", "to Raj 500 gift");
expect("raj returned 300", "from Raj 300");
expect("raj gave me 300", "from Raj 300");
expect("raj paid back 300", "from Raj 300");
expect("got 300 from raj", "from Raj 300");
expect("borrowed 2000 from raj", "from Raj 2000");
expect("paid back raj 500", "to Raj 500");
expect("returned 500 to raj", "to Raj 500");
expect("raj ko 500 diya", "to Raj 500");
expect("gave raj 500 cash, chai 20", "to Raj 500", "spend Chai 20");

// UPI would count twice, so it's refused
assert.deepEqual(entries("gave raj 500 upi, chai 20").digital, ["gave raj 500 upi"]);
expect("gave raj 500 upi, chai 20", "spend Chai 20");
expect("lunch 200 by gpay");

// Commands and nonsense
assert.deepEqual(parseMessage("count 1,400"), { type: "count", amount: 1400 });
assert.deepEqual(parseMessage("count 0"), { type: "count", amount: 0 });
assert.deepEqual(parseMessage("/balance@paisa_bot"), { type: "query", what: "balance" });
assert.deepEqual(parseMessage("Who owes me?"), { type: "query", what: "friends" });
assert.deepEqual(parseMessage("raj"), { type: "friend_query", name: "raj" });
assert.deepEqual(parseMessage("/start abc123"), { type: "start", code: "abc123" });
assert.deepEqual(entries("500").unclear, ["500"]);
expect("chai 0");
expect("chai 99999999999");

// Categories
assert.equal(guessCategory("Chai"), "Food & Dining");
assert.equal(guessCategory("Sabzi"), "Groceries");
assert.equal(guessCategory("Rickshaw"), "Transport & Fuel");
assert.equal(guessCategory("Company Party"), "Uncategorized");

// Ledger maths
let n = 0;
const tx = (o: Partial<Transaction>): Transaction => ({
  id: `t${n++}`, user_id: "u", category_name: "X", occurred_at: "2026-12-10T06:00:00.000Z", amount: 100,
  currency: "INR", direction: "debit", classification: "expense", merchant: "Shop", payment_mode: "UPI",
  is_recurring: false, review_status: "reviewed", confidence_score: 1, ...o,
});
const raj = { person_id: "raj" };
assert.deepEqual(
  friendTotals([
    tx({ ...raj, amount: 1000, ...friendFields("loan", "debit") }),
    tx({ ...raj, amount: 500, ...friendFields("gift", "debit") }),
    tx({ ...raj, amount: 300, direction: "credit", ...friendFields("loan", "credit") }),
    tx({ ...raj, amount: 200, payment_mode: "Adjustment", ...friendFields("gift", "debit") }),
    tx({ ...raj, amount: 9999, classification: "transfer", review_status: "ignored" }),
    tx({ amount: 777, classification: "transfer" }),
  ]),
  { lent: 1000, given: 700, cameBack: 300, balance: 500 }
);
assert.equal(friendFields("gift", "credit").classification, "transfer", "money from a friend is never income or spending");

assert.equal(usualFields("ask", "debit"), null);
assert.equal(usualFields("ask", "credit")?.classification, "transfer");

const counted = [{ id: "c", amount: 1000, counted_at: "2026-12-10T00:00:00.000Z" }];
const cash = { payment_mode: "Cash" };
assert.equal(cashBalance([], []), null);
assert.equal(
  cashBalance(
    [
      tx({ ...cash, amount: 200 }),
      tx({ ...cash, amount: 5000, gmail_message_id: "m1" }), // withdrawal
      tx({ ...cash, amount: 3000, gmail_message_id: "m2", direction: "credit" }), // deposit
      tx({ ...cash, amount: 50, direction: "credit" }), // received
      tx({ amount: 999 }), // UPI
      tx({ ...cash, amount: 400, occurred_at: "2026-12-09T00:00:00.000Z" }), // before the count
    ],
    counted
  ),
  2850
);
assert.equal(countAdjustment(null, 500, "x"), null);
assert.equal(countAdjustment(500, 500, "x"), null);
assert.equal(countAdjustment(2000, 1400, "x")?.amount, 600);
assert.equal(countAdjustment(2000, 1400, "x")?.classification, "expense");
assert.equal(countAdjustment(1000, 1400, "x")?.classification, "transfer");

// Matching and suggestions
const people: Person[] = [
  { id: "1", name: "Raj Patel", aliases: ["rajp@okaxis"], usual: "loan" },
  { id: "2", name: "Raj Shah", aliases: [], usual: "loan" },
  { id: "3", name: "Rajesh", aliases: [], usual: "loan" },
];
assert.equal(matchPerson("RAJP@OKAXIS", people)?.id, "1");
assert.equal(matchPerson("Mr  RAJ  PATEL", people)?.id, "1");
assert.equal(matchPerson("Raj", people), undefined);
assert.deepEqual(findFriends("raj", people).map((p) => p.id), ["1", "2"]);
assert.deepEqual(findFriends("raj shah", people).map((p) => p.id), ["2"]);
assert.deepEqual(
  suggestFriends(
    [
      tx({ merchant: "AMIT KUMAR", amount: 400 }), tx({ merchant: "Mr AMIT KUMAR", amount: 300 }),
      tx({ merchant: "Om Petroleum", amount: 9000 }), tx({ merchant: "RAJ PATEL", amount: 9000 }),
      tx({ merchant: "Small Person", amount: 20 }), tx({ merchant: "amitk@okaxis", amount: 800 }),
    ],
    people
  ).map((s) => [s.alias, s.count, s.total]),
  [["amitk@okaxis", 1, 800], ["amit kumar", 2, 700]]
);

// Bank cash emails are transfers, and deposits get asked about
const bankCash = (direction: "debit" | "credit") =>
  reconcileTransaction({
    is_financial_transaction: true, amount: 5000, currency: "INR", direction, classification: "income",
    merchant: "Cash Deposit Machine", category_name: "Salary", payment_mode: "Cash", bank_name: null,
    account_last4: null, reference_number: null, occurred_at: null, is_recurring: false, confidence_score: 0.95,
  });
assert.deepEqual([bankCash("debit").classification, bankCash("debit").review_status], ["transfer", "auto_approved"]);
assert.deepEqual([bankCash("credit").classification, bankCash("credit").review_status], ["transfer", "needs_review"]);

// Alerts go out once per level
const budget = { id: "b", category_name: "X", monthly_limit: 1000, alert_threshold_pct: 80 };
assert.deepEqual(budgetAlerts([tx({ amount: 850 })], [budget], "2026-12", []).map((a) => a.key), ["2026-12:X:near"]);
assert.equal(budgetAlerts([tx({ amount: 850 })], [budget], "2026-12", ["2026-12:X:near"]).length, 0);
assert.equal(budgetAlerts([tx({ amount: 1850 })], [budget], "2026-12", ["2026-12:X:near"]).length, 1);

// Webhook authentication
assert(isFromTelegram(webhookSecret("t"), "t"));
assert(!isFromTelegram(webhookSecret("other"), "t") && !isFromTelegram(null, "t") && !isFromTelegram("", "t"));

console.log("LEDGER_TEST_PASS");
