import { NonRetriableError, RetryAfterError } from "inngest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getGmailClient, GmailAuthError, isGrantError } from "../gmail/client";
import { FINANCIAL_EMAIL_QUERY, parseGmailMessage, type ParsedEmail } from "../gmail/parser";
import {
  deterministicFallbackExtract,
  extractTransactionFromEmail,
  type ExtractedTransaction,
} from "../ai/extract-transaction";
import {
  isDailyQuotaError,
  isRateLimitError,
  RATE_LIMIT_PREFIX,
  retryAfterMs,
} from "../ai/rate-limit";
import { checkDuplicate } from "../pipeline/dedupe";
import { reconcileTransaction } from "../pipeline/reconcile";
import { matchPerson, usualFields } from "../ledger/people";
import { isNotMigrated } from "../supabase/queries";
import { normalizeOccurredAt } from "../time";
import type { Person } from "../../types/database";
import { addOutcome, type EmailOutcome, type SyncOps } from "./run-user-sync";

// Two Inngest steps per email, so this stays well inside its 1,000-step limit per run.
const MAX_EMAILS_PER_RUN = 200;
const MAX_LISTED = 2000;
const OVERLAP_SECONDS = 3600;
const GIVE_UP_AFTER_MS = 3 * 24 * 60 * 60 * 1000;
const UNIQUE_VIOLATION = "23505";

export interface SyncConnection {
  id: string;
  user_id: string;
  last_synced_at: string | null;
}

/** Errors a retry can't fix are marked so Inngest doesn't try. */
function gmailError(err: unknown): Error {
  if (err instanceof GmailAuthError) return new NonRetriableError(err.message);
  if (isGrantError(err)) return new NonRetriableError(new GmailAuthError("invalid_grant").message);
  return err instanceof Error ? err : new Error(String(err));
}

async function readWithAI(
  email: ParsedEmail,
  receivedAt: string,
  isLastAttempt: boolean
): Promise<ExtractedTransaction> {
  try {
    return await extractTransactionFromEmail(email);
  } catch (err) {
    if (isRateLimitError(err)) {
      if (isDailyQuotaError(err)) {
        throw new NonRetriableError(`${RATE_LIMIT_PREFIX}: today's free quota is used up`);
      }
      throw new RetryAfterError(`${RATE_LIMIT_PREFIX}: too many requests a minute`, retryAfterMs(err));
    }
    // One unreadable email must not hold up the ledger forever. After three days, take the
    // rule-based reading and send it to the review queue. Outages (5xx) don't count: the email is fine.
    const outage = ((err as { statusCode?: number } | null)?.statusCode ?? 0) >= 500;
    if (isLastAttempt && !outage && Date.now() - new Date(receivedAt).getTime() > GIVE_UP_AFTER_MS) {
      return { ...deterministicFallbackExtract(email), confidence_score: 0.3 };
    }
    throw err;
  }
}

export function createSyncOps(
  supabase: SupabaseClient,
  conn: SyncConnection,
  triggerSource: string,
  isLastAttempt: boolean
): SyncOps {
  const userId = conn.user_id;

  return {
    async startRun() {
      // Only one sync runs at a time, so anything still "running" was cut off.
      await supabase
        .from("sync_runs")
        .update({
          status: "failed",
          completed_at: new Date().toISOString(),
          error_message: "Interrupted before it finished",
        })
        .eq("user_id", userId)
        .eq("status", "running");

      const startedAt = new Date().toISOString();
      const { data, error } = await supabase
        .from("sync_runs")
        .insert({
          user_id: userId,
          trigger_source: triggerSource,
          status: "running",
          started_at: startedAt,
        })
        .select("id")
        .single();
      if (error) throw new Error(`Couldn't start a sync run: ${error.message}`);
      return { runId: data.id as string, startedAt };
    },

    async listEmails() {
      try {
        const gmail = await getGmailClient(supabase, conn.id);
        const since = conn.last_synced_at
          ? `after:${Math.floor(new Date(conn.last_synced_at).getTime() / 1000) - OVERLAP_SECONDS}`
          : "newer_than:7d";

        const ids: string[] = [];
        let pageToken: string | undefined;
        do {
          const res = await gmail.users.messages.list({
            userId: "me",
            q: `${FINANCIAL_EMAIL_QUERY} ${since}`,
            maxResults: 100,
            pageToken,
          });
          for (const m of res.data.messages || []) if (m.id) ids.push(m.id);
          pageToken = res.data.nextPageToken || undefined;
        } while (pageToken && ids.length < MAX_LISTED);

        const saved = new Set<string>();
        for (let i = 0; i < ids.length; i += 100) {
          const { data, error } = await supabase
            .from("transactions")
            .select("gmail_message_id")
            .eq("user_id", userId)
            .in("gmail_message_id", ids.slice(i, i + 100));
          if (error) throw new Error(`Couldn't check saved emails: ${error.message}`);
          for (const row of data) saved.add(row.gmail_message_id);
        }

        // Gmail lists newest first. Oldest first lets an interrupted run resume where it stopped.
        const pending = ids.filter((id) => !saved.has(id)).reverse();
        return {
          ids: pending.slice(0, MAX_EMAILS_PER_RUN),
          hasMore: pending.length > MAX_EMAILS_PER_RUN,
        };
      } catch (err) {
        throw gmailError(err);
      }
    },

    async processEmail(id, runId, countsSoFar) {
      let email: ParsedEmail;
      let receivedAt: string;
      try {
        const gmail = await getGmailClient(supabase, conn.id);
        const full = await gmail.users.messages.get({ userId: "me", id, format: "full" });
        email = parseGmailMessage(full.data);
        receivedAt = full.data.internalDate
          ? new Date(Number(full.data.internalDate)).toISOString()
          : email.receivedAt;
      } catch (err) {
        throw gmailError(err);
      }

      const outcome = await saveEmail(email, receivedAt);

      // Live progress for the app. If this fails, the final totals still get written.
      const counts = addOutcome(countsSoFar, outcome);
      await supabase
        .from("sync_runs")
        .update({
          emails_scanned: counts.scanned,
          transactions_created: counts.created,
          duplicates_skipped: counts.duplicates,
          needs_review_count: counts.needsReview,
        })
        .eq("id", runId);

      return { outcome, receivedAt };
    },

    async finishRun({ runId, counts, status, message, syncedUpTo, needsReconnect }) {
      const now = new Date().toISOString();
      const run = await supabase
        .from("sync_runs")
        .update({
          completed_at: now,
          emails_scanned: counts.scanned,
          transactions_created: counts.created,
          duplicates_skipped: counts.duplicates,
          needs_review_count: counts.needsReview,
          status,
          error_message: message,
        })
        .eq("id", runId);
      if (run.error) throw new Error(`Couldn't save the sync result: ${run.error.message}`);

      // The one-hour overlap can turn up emails older than the current mark; never move it back.
      const moveMark =
        syncedUpTo && (!conn.last_synced_at || new Date(syncedUpTo) > new Date(conn.last_synced_at));
      const connection = await supabase
        .from("gmail_connections")
        .update({
          sync_status: needsReconnect ? "error" : "connected",
          last_error: status === "failed" ? message : null,
          updated_at: now,
          ...(moveMark ? { last_synced_at: syncedUpTo } : {}),
        })
        .eq("id", conn.id);
      if (connection.error) {
        throw new Error(`Couldn't update the Gmail connection: ${connection.error.message}`);
      }
    },
  };

  async function saveEmail(email: ParsedEmail, receivedAt: string): Promise<EmailOutcome> {
    const extracted = await readWithAI(email, receivedAt, isLastAttempt);
    if (!extracted.is_financial_transaction || !extracted.amount) return "ignored";
    extracted.occurred_at = normalizeOccurredAt(extracted.occurred_at, receivedAt);

    const ref = extracted.reference_number?.trim();
    const [rules, people, sameRef] = await Promise.all([
      supabase.from("merchant_rules").select("*").eq("user_id", userId),
      supabase.from("people").select("*").eq("user_id", userId),
      ref
        ? supabase
            .from("transactions")
            .select("reference_number")
            .eq("user_id", userId)
            .in("reference_number", Array.from(new Set([ref, ref.toUpperCase()])))
            .limit(1)
        : Promise.resolve({ data: [] as { reference_number: string }[], error: null }),
    ]);
    if (rules.error) throw new Error(`Couldn't load merchant rules: ${rules.error.message}`);
    // Before migration 0002 there are no friends to match, and syncing must still work.
    if (people.error && !isNotMigrated(people.error)) {
      throw new Error(`Couldn't load friends: ${people.error.message}`);
    }
    if (sameRef.error) throw new Error(`Couldn't check for duplicates: ${sameRef.error.message}`);

    // Message ID and fingerprint repeats are caught by the table's unique indexes on insert.
    const dup = checkDuplicate(email.gmailMessageId, extracted, {
      gmailMessageIds: new Set(),
      referenceNumbers: new Set((sameRef.data || []).map((t) => t.reference_number.toUpperCase())),
      fingerprints: new Set(),
    });
    if (dup.isDuplicate) return "duplicate";

    const reconciled = reconcileTransaction(extracted, rules.data || []);

    // Payments to and from friends file themselves the way you usually treat that person.
    const person = matchPerson(reconciled.merchant, (people.data as Person[] | null) || []);
    if (person) {
      const fields = usualFields(person.usual, reconciled.direction);
      if (fields) Object.assign(reconciled, fields, { review_status: "auto_approved" });
      else reconciled.review_status = "needs_review";
    }

    const { error } = await supabase.from("transactions").insert({
      user_id: userId,
      gmail_message_id: email.gmailMessageId,
      dedup_fingerprint: dup.fingerprint,
      email_sender: email.sender,
      email_subject: email.subject,
      raw_snippet: email.snippet,
      ...reconciled,
      ...(person ? { person_id: person.id } : {}),
    });
    if (error?.code === UNIQUE_VIOLATION) return "duplicate";
    if (error) throw new Error(`Couldn't save the transaction: ${error.message}`);
    return reconciled.review_status === "needs_review" ? "needs_review" : "created";
  }
}
