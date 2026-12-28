import crypto from "crypto";
import { NextResponse } from "next/server";
import { createServerSupabase, createServiceRoleSupabase } from "@/lib/supabase/server";
import { isNotMigrated } from "@/lib/supabase/queries";
import { telegram, webhookSecret } from "@/lib/telegram/api";

const LINK_VALID_MS = 15 * 60_000;

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });

/** Points the bot at this app and returns a one-time link that connects the signed-in user's chat. */
export async function POST() {
  const session = process.env.NEXT_PUBLIC_DEMO_MODE === "true" ? null : createServerSupabase();
  const user = session ? (await session.auth.getUser()).data.user : null;
  if (!user) return fail("Sign in first.", 401);

  const token = process.env.TELEGRAM_BOT_TOKEN;
  const appUrl = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "");
  const supabase = createServiceRoleSupabase();
  if (!token) return fail("Add TELEGRAM_BOT_TOKEN in Vercel and redeploy, then try again.", 400);
  if (!appUrl?.startsWith("https://")) return fail("NEXT_PUBLIC_APP_URL must be your https address.", 400);
  if (!supabase) return fail("SUPABASE_SERVICE_ROLE_KEY is not set.", 400);

  const code = crypto.randomBytes(16).toString("hex");
  const { error } = await supabase.from("telegram_links").upsert(
    {
      user_id: user.id,
      link_code: code,
      link_code_expires_at: new Date(Date.now() + LINK_VALID_MS).toISOString(),
    },
    { onConflict: "user_id" }
  );
  if (error) {
    return fail(
      isNotMigrated(error)
        ? "Run supabase/migrations/0002_friends_cash_telegram.sql in Supabase first."
        : `Couldn't create the link: ${error.message}`,
      500
    );
  }

  try {
    const me = await telegram<{ username: string }>("getMe");
    await telegram("setWebhook", {
      url: `${appUrl}/api/telegram/webhook`,
      secret_token: webhookSecret(token),
      allowed_updates: ["message", "callback_query"],
    });
    await telegram("setMyCommands", {
      commands: [
        { command: "balance", description: "Cash you have left" },
        { command: "today", description: "Spent today" },
        { command: "month", description: "Spent this month" },
        { command: "friends", description: "Who owes you" },
        { command: "help", description: "Examples" },
      ],
    });
    return NextResponse.json({ url: `https://t.me/${me.username}?start=${code}` });
  } catch (err) {
    return fail(err instanceof Error ? err.message : "Couldn't reach Telegram.", 502);
  }
}
