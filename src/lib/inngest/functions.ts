import { google } from "googleapis";
import { inngest } from "./client";
import { createServiceRoleSupabase } from "../supabase/server";
import { decryptToken } from "../crypto";
import { createOAuth2Client } from "../gmail/oauth";
import { FINANCIAL_EMAIL_QUERY, parseGmailMessage } from "../gmail/parser";
import { extractTransactionFromEmail } from "../ai/extract-transaction";
import { checkDuplicate, type DedupIndex } from "../pipeline/dedupe";
import { reconcileTransaction } from "../pipeline/reconcile";

export const syncGmailTransactions = inngest.createFunction(
  {
    id: "sync-gmail-transactions",
    // One retry: the next nightly run picks up anything a failed run missed,
    // and more retries only multiply AI calls against the free-tier quota.
    retries: 1,
  },
  [
    { cron: "TZ=Asia/Kolkata 0 22 * * *" },
    { event: "gmail/sync.requested" },
  ],
  async ({ event, step }) => {
    const supabase = createServiceRoleSupabase();
    if (!supabase) {
      return { skipped: true, reason: "Supabase service role not configured (Demo Mode)" };
    }

    const userIdFilter = (event.data as { userId?: string } | undefined)?.userId;

    const connections = await step.run("load-gmail-connections", async () => {
      let query = supabase
        .from("gmail_connections")
        .select("*")
        .neq("sync_status", "disconnected");
      if (userIdFilter) query = query.eq("user_id", userIdFilter);
      const { data, error } = await query;
      if (error) throw error;
      return data || [];
    });

    const summary = [];

    for (const conn of connections) {
      const result = await step.run(`sync-user-${conn.user_id}`, async () => {
        const { data: runRow } = await supabase
          .from("sync_runs")
          .insert({
            user_id: conn.user_id,
            trigger_source: userIdFilter ? "manual_trigger" : "inngest_cron",
            status: "running",
          })
          .select()
          .single();

        try {
          const auth = createOAuth2Client();
          auth.setCredentials({
            access_token: decryptToken(conn.access_token_encrypted),
            refresh_token: decryptToken(conn.refresh_token_encrypted),
          });
          const gmail = google.gmail({ version: "v1", auth });

          // Load existing dedup keys & merchant rules
          const [{ data: existingTx }, { data: rules }] = await Promise.all([
            supabase
              .from("transactions")
              .select("gmail_message_id, reference_number, dedup_fingerprint")
              .eq("user_id", conn.user_id)
              .limit(2000),
            supabase
              .from("merchant_rules")
              .select("*")
              .eq("user_id", conn.user_id),
          ]);

          const dedupIndex: DedupIndex = {
            gmailMessageIds: new Set((existingTx || []).map((t) => t.gmail_message_id).filter(Boolean)),
            referenceNumbers: new Set(
              (existingTx || [])
                .map((t) => t.reference_number?.toUpperCase())
                .filter(Boolean)
            ),
            fingerprints: new Set((existingTx || []).map((t) => t.dedup_fingerprint).filter(Boolean)),
          };

          // Only mail since the last successful sync (1h overlap, dedup absorbs it), so
          // non-transaction emails are not re-sent to the AI every night. First run: 7 days.
          const since = conn.last_synced_at
            ? `after:${Math.floor(new Date(conn.last_synced_at).getTime() / 1000) - 3600}`
            : "newer_than:7d";
          const messages: { id?: string | null }[] = [];
          let pageToken: string | undefined;
          do {
            const listRes = await gmail.users.messages.list({
              userId: "me",
              q: `${FINANCIAL_EMAIL_QUERY} ${since}`,
              maxResults: 100,
              pageToken,
            });
            messages.push(...(listRes.data.messages || []));
            pageToken = listRes.data.nextPageToken || undefined;
          } while (pageToken && messages.length < 300); // ponytail: 300-email cap per run, raise for big backfills
          let created = 0;
          let duplicates = 0;
          let needsReview = 0;

          for (const item of messages) {
            if (!item.id || dedupIndex.gmailMessageIds.has(item.id)) {
              duplicates++;
              continue;
            }
            const full = await gmail.users.messages.get({
              userId: "me",
              id: item.id,
              format: "full",
            });
            const parsed = parseGmailMessage(full.data);
            const extracted = await extractTransactionFromEmail(parsed);

            if (!extracted.is_financial_transaction || !extracted.amount) {
              continue;
            }

            const dupCheck = checkDuplicate(parsed.gmailMessageId, extracted, dedupIndex);
            if (dupCheck.isDuplicate) {
              duplicates++;
              continue;
            }

            const reconciled = reconcileTransaction(extracted, rules || []);
            const { error: insertErr } = await supabase.from("transactions").insert({
              user_id: conn.user_id,
              gmail_message_id: parsed.gmailMessageId,
              dedup_fingerprint: dupCheck.fingerprint,
              email_sender: parsed.sender,
              email_subject: parsed.subject,
              raw_snippet: parsed.snippet,
              ...reconciled,
            });

            if (!insertErr) {
              created++;
              if (reconciled.review_status === "needs_review") needsReview++;
              dedupIndex.gmailMessageIds.add(parsed.gmailMessageId);
              dedupIndex.fingerprints.add(dupCheck.fingerprint);
              if (reconciled.reference_number) {
                dedupIndex.referenceNumbers.add(reconciled.reference_number.toUpperCase());
              }
            }
          }

          await supabase
            .from("sync_runs")
            .update({
              completed_at: new Date().toISOString(),
              emails_scanned: messages.length,
              transactions_created: created,
              duplicates_skipped: duplicates,
              needs_review_count: needsReview,
              status: "completed",
            })
            .eq("id", runRow?.id);

          await supabase
            .from("gmail_connections")
            .update({ last_synced_at: new Date().toISOString(), sync_status: "connected" })
            .eq("id", conn.id);

          return { userId: conn.user_id, scanned: messages.length, created, duplicates, needsReview };
        } catch (err) {
          const message = err instanceof Error ? err.message : "Unknown sync error";
          await supabase
            .from("sync_runs")
            .update({
              completed_at: new Date().toISOString(),
              status: "failed",
              error_message: message,
            })
            .eq("id", runRow?.id);
          throw err;
        }
      });

      summary.push(result);
    }

    return { syncedUsers: summary.length, summary };
  }
);
