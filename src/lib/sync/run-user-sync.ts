import { GMAIL_AUTH_PREFIX } from "../gmail/client";
import { RATE_LIMIT_PREFIX } from "../ai/rate-limit";

export type EmailOutcome = "created" | "needs_review" | "duplicate" | "ignored";

export interface EmailResult {
  outcome: EmailOutcome;
  /** When Gmail received the email */
  receivedAt: string;
}

export interface SyncCounts {
  scanned: number;
  created: number;
  duplicates: number;
  needsReview: number;
}

export interface FinishInput {
  runId: string;
  counts: SyncCounts;
  status: "completed" | "failed";
  message: string | null;
  /** New "synced up to here" mark. Null leaves the old one in place. */
  syncedUpTo: string | null;
  needsReconnect: boolean;
}

export interface SyncOps {
  startRun(): Promise<{ runId: string; startedAt: string }>;
  /** Unsaved emails, oldest first */
  listEmails(): Promise<{ ids: string[]; hasMore: boolean }>;
  processEmail(id: string, runId: string, countsSoFar: SyncCounts): Promise<EmailResult>;
  finishRun(input: FinishInput): Promise<void>;
}

/** The two Inngest step tools the sync uses */
export interface StepTools {
  run<T>(id: string, fn: () => Promise<T>): Promise<T>;
  sleep(id: string, ms: number): Promise<void>;
}

// Three different emails failing in a row means Gemini or the database is down, not that the emails are odd.
const MAX_FAILURES_IN_A_ROW = 3;

export function addOutcome(counts: SyncCounts, outcome: EmailOutcome): SyncCounts {
  return {
    scanned: counts.scanned + 1,
    created: counts.created + (outcome === "created" || outcome === "needs_review" ? 1 : 0),
    duplicates: counts.duplicates + (outcome === "duplicate" ? 1 : 0),
    needsReview: counts.needsReview + (outcome === "needs_review" ? 1 : 0),
  };
}

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Syncs one mailbox, one email per Inngest step.
 *
 * Emails go oldest first, and the "synced up to" mark only moves past emails that were really
 * handled. Whatever stops a run, the next one starts at the first email that was missed.
 */
export async function runUserSync(
  key: string,
  step: StepTools,
  ops: SyncOps,
  paceMs: number
): Promise<FinishInput> {
  const { runId, startedAt } = await step.run(`start-${key}`, () => ops.startRun());

  let counts: SyncCounts = { scanned: 0, created: 0, duplicates: 0, needsReview: 0 };
  const finish = async (rest: Omit<FinishInput, "runId" | "counts">) => {
    const input: FinishInput = { runId, counts, ...rest };
    await step.run(`finish-${key}`, () => ops.finishRun(input));
    return input;
  };

  let list: { ids: string[]; hasMore: boolean };
  try {
    list = await step.run(`list-${key}`, () => ops.listEmails());
  } catch (err) {
    const message = messageOf(err);
    return finish({
      status: "failed",
      message,
      syncedUpTo: null,
      needsReconnect: message.includes(GMAIL_AUTH_PREFIX),
    });
  }

  let mark: string | null = null;
  let failed = 0;
  let failuresInARow = 0;
  let stoppedBy: string | null = null;

  for (let i = 0; i < list.ids.length; i++) {
    const id = list.ids[i];
    if (i > 0) await step.sleep(`pace-${id}`, paceMs);

    try {
      const before = counts;
      const result = await step.run(`email-${id}`, () => ops.processEmail(id, runId, before));
      counts = addOutcome(counts, result.outcome);
      failuresInARow = 0;
      if (failed === 0) mark = result.receivedAt;
    } catch (err) {
      const message = messageOf(err);
      failed++;
      failuresInARow++;
      const fatal = message.includes(RATE_LIMIT_PREFIX) || message.includes(GMAIL_AUTH_PREFIX);
      if (fatal || failuresInARow >= MAX_FAILURES_IN_A_ROW) {
        stoppedBy = message;
        break;
      }
    }
  }

  if (stoppedBy) {
    const left = list.ids.length - counts.scanned;
    return finish({
      status: "failed",
      message: `${stoppedBy} (${left} ${left === 1 ? "email" : "emails"} left for the next sync)`,
      syncedUpTo: mark,
      needsReconnect: stoppedBy.includes(GMAIL_AUTH_PREFIX),
    });
  }

  const notes = [
    failed > 0 && `${failed} ${failed === 1 ? "email" : "emails"} couldn't be read and will be retried`,
    list.hasMore && "more emails are waiting for the next sync",
  ].filter(Boolean);

  return finish({
    status: "completed",
    message: notes.length ? notes.join("; ") : null,
    syncedUpTo: failed === 0 && !list.hasMore ? startedAt : mark,
    needsReconnect: false,
  });
}
