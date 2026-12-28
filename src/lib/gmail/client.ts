import { google, type gmail_v1 } from "googleapis";
import type { SupabaseClient } from "@supabase/supabase-js";
import { decryptToken, encryptToken } from "../crypto";
import { createOAuth2Client } from "./oauth";

/** Prefix on errors only the user can fix, by connecting Gmail again. */
export const GMAIL_AUTH_PREFIX = "Gmail access expired";

export class GmailAuthError extends Error {
  constructor(detail: string) {
    super(`${GMAIL_AUTH_PREFIX}: reconnect Gmail to resume syncing (${detail})`);
    this.name = "GmailAuthError";
  }
}

export function isGrantError(err: unknown): boolean {
  const e = err as { message?: string; response?: { data?: { error?: unknown } } } | null;
  return /invalid_grant/i.test(`${e?.message ?? ""} ${String(e?.response?.data?.error ?? "")}`);
}

/** Loads the user's tokens and refreshes the access token when it is about to expire. */
export async function getGmailClient(
  supabase: SupabaseClient,
  connectionId: string
): Promise<gmail_v1.Gmail> {
  const { data: conn, error } = await supabase
    .from("gmail_connections")
    .select("access_token_encrypted, refresh_token_encrypted, token_expires_at")
    .eq("id", connectionId)
    .single();
  if (error) throw new Error(`Couldn't load the Gmail connection: ${error.message}`);

  const auth = createOAuth2Client();
  const expiresAt = new Date(conn.token_expires_at).getTime();
  auth.setCredentials({
    access_token: decryptToken(conn.access_token_encrypted),
    refresh_token: decryptToken(conn.refresh_token_encrypted),
    expiry_date: expiresAt,
  });

  if (expiresAt < Date.now() + 5 * 60_000) {
    try {
      const { credentials } = await auth.refreshAccessToken();
      auth.setCredentials(credentials);
      if (credentials.access_token) {
        // Only the access token: a reconnect may have stored a newer refresh token meanwhile.
        await supabase
          .from("gmail_connections")
          .update({
            access_token_encrypted: encryptToken(credentials.access_token),
            token_expires_at: new Date(
              credentials.expiry_date || Date.now() + 3600_000
            ).toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq("id", connectionId)
          .eq("refresh_token_encrypted", conn.refresh_token_encrypted);
      }
    } catch (err) {
      if (isGrantError(err)) throw new GmailAuthError("invalid_grant");
      throw err;
    }
  }

  return google.gmail({ version: "v1", auth });
}
