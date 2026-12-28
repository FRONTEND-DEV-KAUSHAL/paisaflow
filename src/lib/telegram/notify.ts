import type { SupabaseClient } from "@supabase/supabase-js";
import { monthMetrics } from "../metrics";
import { fetchTransactions } from "../supabase/queries";
import { istMonthKey } from "../time";
import { formatINR } from "../utils";
import type { Budget, Person, Transaction } from "../../types/database";
import { sendMessage } from "./api";
import { friendsSummary } from "./handle";

export function budgetAlerts(
  transactions: Transaction[],
  budgets: Budget[],
  month: string,
  alreadySent: string[]
) {
  const { categoryBreakdown } = monthMetrics(transactions, month);
  const alerts: Array<{ key: string; text: string }> = [];
  for (const b of budgets) {
    const spent = categoryBreakdown.find((c) => c.name === b.category_name)?.value || 0;
    const pct = Math.round((spent / b.monthly_limit) * 100);
    const level = spent > b.monthly_limit ? "over" : pct >= b.alert_threshold_pct ? "near" : null;
    if (!level) continue;
    const key = `${month}:${b.category_name}:${level}`;
    if (alreadySent.includes(key)) continue;
    alerts.push({
      key,
      text:
        level === "over"
          ? `${b.category_name} is over budget: ${formatINR(spent)} of ${formatINR(b.monthly_limit)}`
          : `${b.category_name} is at ${pct}% of its budget: ${formatINR(b.monthly_limit - spent)} left`,
    });
  }
  return alerts;
}

/** After a sync: says when Gmail needs reconnecting, and when a budget runs low. */
export async function sendSyncAlerts(
  supabase: SupabaseClient,
  userId: string,
  needsReconnect: boolean
): Promise<void> {
  if (!process.env.TELEGRAM_BOT_TOKEN) return;
  const { data: link } = await supabase
    .from("telegram_links")
    .select("chat_id, alerts_sent")
    .eq("user_id", userId)
    .maybeSingle();
  if (!link?.chat_id) return;

  if (needsReconnect) {
    const appUrl = process.env.NEXT_PUBLIC_APP_URL;
    await sendMessage(
      link.chat_id,
      "Gmail access has expired, so bank payments aren't being added. Reconnect in the app and it picks up where it left off.",
      appUrl?.startsWith("https://") ? [{ text: "Open PaisaFlow", url: `${appUrl}/?tab=pipeline` }] : undefined
    );
    return;
  }

  const month = istMonthKey(new Date());
  const { data: budgets } = await supabase.from("budgets").select("*").eq("user_id", userId);
  if (!budgets?.length) return;
  const transactions = await fetchTransactions(supabase, {
    userId,
    since: new Date(`${month}-01T00:00:00+05:30`).toISOString(),
  });
  const sent: string[] = (link.alerts_sent || []).filter((k: string) => k.startsWith(month));
  const alerts = budgetAlerts(transactions, budgets as Budget[], month, sent);
  if (!alerts.length) return;
  await sendMessage(link.chat_id, alerts.map((a) => a.text).join("\n"));
  await supabase
    .from("telegram_links")
    .update({ alerts_sent: [...sent, ...alerts.map((a) => a.key)] })
    .eq("user_id", userId);
}

export async function sendWeeklyReminder(supabase: SupabaseClient, userId: string, chatId: number) {
  const [{ data: people }, linked] = await Promise.all([
    supabase.from("people").select("*").eq("user_id", userId),
    fetchTransactions(supabase, { userId, friendsOnly: true }),
  ]);
  const parts = ["Time to count your cash. Reply with what you have, for example: count 1400"];
  if (people?.length) parts.push(friendsSummary(people as Person[], linked));
  await sendMessage(chatId, parts.join("\n\n"));
}
