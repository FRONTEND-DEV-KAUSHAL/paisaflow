import { NextResponse, type NextRequest } from "next/server";
import { google } from "googleapis";
import { createOAuth2Client } from "@/lib/gmail/oauth";
import { createServerSupabase, createServiceRoleSupabase } from "@/lib/supabase/server";
import { encryptToken } from "@/lib/crypto";
import { inngest } from "@/lib/inngest/client";

export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get("code");
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";

  // Trust the signed-in session, not the `state` param, so nobody can attach Gmail to another account.
  const session = createServerSupabase();
  const userId = session ? (await session.auth.getUser()).data.user?.id : undefined;
  if (!userId) {
    return NextResponse.redirect(`${appUrl}/?tab=pipeline&error=login_required`);
  }
  if (!code) {
    return NextResponse.redirect(`${appUrl}/?tab=pipeline&error=missing_oauth_code`);
  }

  try {
    const auth = createOAuth2Client();
    const { tokens } = await auth.getToken(code);
    auth.setCredentials(tokens);

    const oauth2 = google.oauth2({ version: "v2", auth });
    const profile = await oauth2.userinfo.get();
    const supabase = createServiceRoleSupabase();

    if (!supabase || !tokens.access_token || !tokens.refresh_token) {
      return NextResponse.redirect(`${appUrl}/?tab=pipeline&error=missing_refresh_token`);
    }
    const { error: saveErr } = await supabase.from("gmail_connections").upsert(
      {
        user_id: userId,
        google_email: profile.data.email || "connected@gmail.com",
        access_token_encrypted: encryptToken(tokens.access_token),
        refresh_token_encrypted: encryptToken(tokens.refresh_token),
        token_expires_at: new Date(tokens.expiry_date || Date.now() + 3600 * 1000).toISOString(),
        sync_status: "connected",
        last_error: null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id" }
    );
    if (saveErr) {
      return NextResponse.redirect(`${appUrl}/?tab=pipeline&error=save_failed`);
    }

    await inngest.send({
      name: "gmail/sync.requested",
      data: { userId },
    });

    return NextResponse.redirect(`${appUrl}/?tab=pipeline&connected=true`);
  } catch {
    return NextResponse.redirect(`${appUrl}/?tab=pipeline&error=oauth_exchange_failed`);
  }
}
