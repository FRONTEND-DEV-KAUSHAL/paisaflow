import { inngest } from "./client";
import { createServiceRoleSupabase } from "../supabase/server";
import { sendWeeklyReminder } from "../telegram/notify";

export const weeklyCashReminder = inngest.createFunction(
  { id: "weekly-cash-reminder", retries: 2 },
  { cron: "TZ=Asia/Kolkata 0 20 * * 0" },
  async ({ step }) => {
    const supabase = createServiceRoleSupabase();
    if (!supabase || !process.env.TELEGRAM_BOT_TOKEN) return { skipped: true };

    const links = await step.run("load-chats", async () => {
      const { data, error } = await supabase
        .from("telegram_links")
        .select("user_id, chat_id")
        .not("chat_id", "is", null);
      if (error) throw new Error(error.message);
      return data as Array<{ user_id: string; chat_id: number }>;
    });
    for (const link of links) {
      await step.run(`remind-${link.user_id}`, () =>
        sendWeeklyReminder(supabase, link.user_id, link.chat_id)
      );
    }
    return { reminded: links.length };
  }
);
