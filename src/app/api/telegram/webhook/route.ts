import { NextResponse, type NextRequest } from "next/server";
import { createServiceRoleSupabase } from "@/lib/supabase/server";
import { isFromTelegram } from "@/lib/telegram/api";
import { handleUpdate, type TelegramUpdate } from "@/lib/telegram/handle";

export const maxDuration = 60;

export async function POST(request: NextRequest) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token || !isFromTelegram(request.headers.get("x-telegram-bot-api-secret-token"), token)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const supabase = createServiceRoleSupabase();
  if (supabase) await handleUpdate(supabase, (await request.json()) as TelegramUpdate);
  // Always OK: handleUpdate has already told the user about any problem, and an error makes Telegram resend.
  return NextResponse.json({ ok: true });
}
