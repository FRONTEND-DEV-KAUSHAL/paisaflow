import crypto from "crypto";

const TIMEOUT_MS = 10_000;

export interface Button {
  text: string;
  callback_data?: string;
  url?: string;
}

/** Proves a webhook call came from Telegram. Derived from the token, so there is no extra variable to set. */
export function webhookSecret(token: string): string {
  return crypto.createHmac("sha256", token).update("paisaflow-webhook").digest("hex");
}

export function isFromTelegram(header: string | null, token: string): boolean {
  const expected = Buffer.from(webhookSecret(token));
  const actual = Buffer.from(header ?? "");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

export async function telegram<T = unknown>(method: string, body: object = {}): Promise<T> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not set");
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  const data = (await res.json()) as { ok: boolean; result: T; description?: string };
  if (!data.ok) throw new Error(`Telegram ${method} failed: ${data.description ?? res.status}`);
  return data.result;
}

export function sendMessage(chatId: number, text: string, buttons?: Button[]) {
  return telegram("sendMessage", {
    chat_id: chatId,
    text,
    link_preview_options: { is_disabled: true },
    ...(buttons?.length ? { reply_markup: { inline_keyboard: [buttons] } } : {}),
  });
}

export async function downloadPhoto(fileId: string): Promise<Uint8Array> {
  const file = await telegram<{ file_path: string }>("getFile", { file_id: fileId });
  const res = await fetch(
    `https://api.telegram.org/file/bot${process.env.TELEGRAM_BOT_TOKEN}/${file.file_path}`,
    { signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" }
  );
  if (!res.ok) throw new Error(`Couldn't download the photo (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}
