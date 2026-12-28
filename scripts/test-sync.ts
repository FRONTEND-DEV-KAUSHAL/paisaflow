import assert from "node:assert/strict";
import { isDailyQuotaError, isRateLimitError, RATE_LIMIT_PREFIX, retryAfterMs } from "../src/lib/ai/rate-limit";
import { GMAIL_AUTH_PREFIX } from "../src/lib/gmail/client";
import { findMerchantRule, type MerchantRule } from "../src/lib/pipeline/reconcile";
import { istMonthKey, normalizeOccurredAt, shiftMonth } from "../src/lib/time";
import { runUserSync, type EmailResult, type FinishInput, type SyncOps } from "../src/lib/sync/run-user-sync";

const at = (n: number) => `2026-12-24T0${n}:00:00.000Z`;
const STARTED = "2026-12-28T12:00:00.000Z";

async function sync(
  outcomes: Array<EmailResult["outcome"] | Error>,
  opts: { listError?: Error; hasMore?: boolean } = {}
) {
  const sleeps: number[] = [];
  const processed: string[] = [];
  let finished: FinishInput | undefined;
  const ops: SyncOps = {
    startRun: async () => ({ runId: "run", startedAt: STARTED }),
    listEmails: async () => {
      if (opts.listError) throw opts.listError;
      return { ids: outcomes.map((_, i) => String(i)), hasMore: !!opts.hasMore };
    },
    processEmail: async (id) => {
      processed.push(id);
      const o = outcomes[Number(id)];
      if (o instanceof Error) throw o;
      return { outcome: o, receivedAt: at(Number(id)) };
    },
    finishRun: async (input) => {
      finished = input;
    },
  };
  await runUserSync(
    "u",
    { run: (_id, fn) => fn(), sleep: async (_id, ms) => void sleeps.push(ms) },
    ops,
    5000
  );
  assert(finished, "every sync must be finished");
  return { sleeps, processed, finished };
}

async function run() {
  // Clean run: paced, counted, and marked as synced up to the start of the run
  let r = await sync(["created", "needs_review", "duplicate", "ignored"]);
  assert.deepEqual(r.sleeps, [5000, 5000, 5000]);
  assert.deepEqual(r.finished.counts, { scanned: 4, created: 2, duplicates: 1, needsReview: 1 });
  assert.equal(r.finished.status, "completed");
  assert.equal(r.finished.syncedUpTo, STARTED);

  // Nothing new
  r = await sync([]);
  assert.equal(r.finished.status, "completed");
  assert.equal(r.finished.syncedUpTo, STARTED);

  // Rate limit: stop, keep the counts, resume from the first missed email
  r = await sync(["created", "created", new Error(`${RATE_LIMIT_PREFIX}: x`), "created"]);
  assert.deepEqual(r.processed, ["0", "1", "2"]);
  assert.equal(r.finished.status, "failed");
  assert.equal(r.finished.counts.created, 2);
  assert.equal(r.finished.syncedUpTo, at(1));
  assert.match(r.finished.message!, /2 emails left/);

  // One bad email: the rest still get saved, but the mark stays before it
  r = await sync(["created", new Error("bad"), "created", "created"]);
  assert.equal(r.finished.status, "completed");
  assert.equal(r.finished.counts.created, 3);
  assert.equal(r.finished.syncedUpTo, at(0));
  assert.match(r.finished.message!, /1 email couldn't be read/);

  // Everything failing: stop early and leave the mark alone
  r = await sync([new Error("a"), new Error("b"), new Error("c"), "created"]);
  assert.deepEqual(r.processed, ["0", "1", "2"]);
  assert.equal(r.finished.status, "failed");
  assert.equal(r.finished.syncedUpTo, null);

  // Backlog bigger than one run
  r = await sync(["created", "created"], { hasMore: true });
  assert.equal(r.finished.syncedUpTo, at(1));

  // Expired Google token
  r = await sync([], { listError: new Error(`${GMAIL_AUTH_PREFIX}: x`) });
  assert.equal(r.finished.needsReconnect, true);
  assert.equal(r.finished.status, "failed");
  assert.equal(r.finished.syncedUpTo, null);

  // Rate-limit errors, as Google words them
  const perMinute = {
    statusCode: 429,
    message: "You exceeded your current quota. limit: 15. Generate content requests per minute limit exceeded. Please retry in 21.709032339s.",
  };
  assert(isRateLimitError(perMinute) && !isDailyQuotaError(perMinute));
  assert.equal(retryAfterMs(perMinute), 26_710);
  assert(isDailyQuotaError({ statusCode: 429, responseBody: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }));
  assert(!isRateLimitError({ statusCode: 503, message: "high demand" }));
  assert.equal(retryAfterMs({ message: "quota" }), 60_000);

  // Dates
  const received = "2026-12-27T14:55:30.000Z"; // 8:25 PM IST
  assert.equal(normalizeOccurredAt("2026-12-27", received), received);
  assert.equal(normalizeOccurredAt("2026-12-27T20:25:26", received), "2026-12-27T14:55:26.000Z");
  assert.equal(normalizeOccurredAt("2026-12-27T20:25:26+05:30", received), "2026-12-27T14:55:26.000Z");
  assert.equal(normalizeOccurredAt("2026-12-25", received), "2026-12-25T06:30:00.000Z");
  assert.equal(normalizeOccurredAt("27-13-26", received), received);
  assert.equal(normalizeOccurredAt("2027-12-27", received), received);
  assert.equal(normalizeOccurredAt(null, received), received);
  assert.equal(istMonthKey("2026-11-30T19:00:00.000Z"), "2026-12");
  assert.equal(shiftMonth("2027-01", -1), "2026-12");

  // Merchant rules
  const rule = (match_pattern: string, c: MerchantRule["assigned_classification"], cat = "X"): MerchantRule => ({
    match_pattern, assigned_category: cat, assigned_classification: c, is_recurring: false,
  });
  assert.equal(findMerchantRule("Suraj Kumar", "credit", [rule("suraj", "expense")]), undefined);
  assert(findMerchantRule("Suraj Kumar", "debit", [rule("suraj", "expense")]));
  assert(findMerchantRule("Self", "credit", [rule("self", "transfer")]));
  assert.equal(findMerchantRule("Anything", "debit", [rule("  ", "expense")]), undefined);
  assert.equal(
    findMerchantRule("Amazon Prime", "debit", [rule("amazon", "expense", "Shopping"), rule("amazon prime", "expense", "Subs")])?.assigned_category,
    "Subs"
  );

  console.log("SYNC_TEST_PASS");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
