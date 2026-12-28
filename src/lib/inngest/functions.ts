import { inngest } from "./client";
import { createServiceRoleSupabase } from "../supabase/server";
import { createSyncOps, type SyncConnection } from "../sync/ops";
import { sendSyncAlerts } from "../telegram/notify";
import { runUserSync, type StepTools } from "../sync/run-user-sync";

// Gemini's free tier allows 15 requests a minute. One every 5 seconds is at most 12.
const secondsBetweenCalls = Number(process.env.GEMINI_SECONDS_BETWEEN_CALLS);
const PACE_MS = (secondsBetweenCalls > 0 ? secondsBetweenCalls : 5) * 1000;

// Per step, so a retry repeats one email and not the whole run.
const RETRIES = 3;

export const syncGmailTransactions = inngest.createFunction(
  {
    id: "sync-gmail-transactions",
    retries: RETRIES,
    // One sync at a time: parallel runs share the same Gemini quota and use it up.
    singleton: { mode: "skip" },
  },
  [
    { cron: "TZ=Asia/Kolkata 0 22 * * *" },
    { event: "gmail/sync.requested" },
  ],
  async ({ event, step, attempt }) => {
    const supabase = createServiceRoleSupabase();
    if (!supabase) {
      return { skipped: true, reason: "Supabase service role not configured (Demo Mode)" };
    }

    const userIdFilter = (event.data as { userId?: string } | undefined)?.userId;

    const connections = await step.run("load-gmail-connections", async () => {
      // No tokens here: step results are stored by Inngest.
      let query = supabase
        .from("gmail_connections")
        .select("id, user_id, last_synced_at")
        .neq("sync_status", "disconnected");
      if (userIdFilter) query = query.eq("user_id", userIdFilter);
      const { data, error } = await query;
      if (error) throw new Error(error.message);
      return data as SyncConnection[];
    });

    const summary = [];
    for (const conn of connections) {
      const ops = createSyncOps(
        supabase,
        conn,
        userIdFilter ? "manual_trigger" : "inngest_cron",
        attempt >= RETRIES
      );
      const result = await runUserSync(conn.user_id, step as unknown as StepTools, ops, PACE_MS);
      summary.push(result);
      await step.run(`alert-${conn.user_id}`, async () => {
        // The sync itself is done; a Telegram problem must not mark it as failed.
        await sendSyncAlerts(supabase, conn.user_id, result.needsReconnect).catch((err) =>
          console.error("Telegram alert failed:", err instanceof Error ? err.message : err)
        );
      });
    }
    return { syncedUsers: summary.length, summary };
  }
);
