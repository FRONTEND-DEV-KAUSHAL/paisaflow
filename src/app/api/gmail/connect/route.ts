import { NextResponse } from "next/server";
import { createServerSupabase } from "@/lib/supabase/server";
import { getGmailAuthUrl } from "@/lib/gmail/oauth";

export async function GET() {
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
    return NextResponse.json(
      { error: "Configure GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env to connect live Gmail." },
      { status: 400 }
    );
  }
  const supabase = createServerSupabase();
  const user = supabase ? (await supabase.auth.getUser()).data.user : null;
  if (!user) {
    const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
    return NextResponse.redirect(`${appUrl}/?tab=pipeline&error=login_required`);
  }
  return NextResponse.redirect(getGmailAuthUrl(user.id));
}
