import type { gmail_v1 } from "googleapis";

export interface ParsedEmail {
  gmailMessageId: string;
  sender: string;
  subject: string;
  receivedAt: string;
  bodyText: string;
  snippet: string;
}

export const FINANCIAL_EMAIL_QUERY = [
  "(",
  'debited OR credited OR "UPI" OR "spent on" OR "transaction alert"',
  'OR "salary" OR "refund" OR "SIP" OR "NEFT" OR "IMPS" OR "AutoPay"',
  'OR "credit card" OR "statement"',
  ")",
  "-category:promotions -category:social",
  '-"One Time Password" -"OTP is"',
].join(" ");

function decodeBase64Url(data?: string | null): string {
  if (!data) return "";
  const normalized = data.replace(/-/g, "+").replace(/_/g, "/");
  return Buffer.from(normalized, "base64").toString("utf8");
}

function stripHtml(html: string): string {
  return html
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function extractBodyFromPayload(payload?: gmail_v1.Schema$MessagePart): string {
  if (!payload) return "";
  if (payload.mimeType === "text/plain" && payload.body?.data) {
    return decodeBase64Url(payload.body.data).trim();
  }
  if (payload.parts && payload.parts.length > 0) {
    for (const part of payload.parts) {
      if (part.mimeType === "text/plain" && part.body?.data) {
        return decodeBase64Url(part.body.data).trim();
      }
    }
    for (const part of payload.parts) {
      const nested = extractBodyFromPayload(part);
      if (nested) return nested;
    }
  }
  if (payload.mimeType === "text/html" && payload.body?.data) {
    return stripHtml(decodeBase64Url(payload.body.data));
  }
  return "";
}

export function parseGmailMessage(msg: gmail_v1.Schema$Message): ParsedEmail {
  const headers = msg.payload?.headers || [];
  const getHeader = (name: string) =>
    headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value || "";

  const rawDate = getHeader("Date");
  const receivedAt = rawDate
    ? new Date(rawDate).toISOString()
    : msg.internalDate
    ? new Date(Number(msg.internalDate)).toISOString()
    : new Date().toISOString();

  const bodyText = extractBodyFromPayload(msg.payload) || msg.snippet || "";

  return {
    gmailMessageId: msg.id || "",
    sender: getHeader("From"),
    subject: getHeader("Subject"),
    receivedAt,
    bodyText: bodyText.slice(0, 4000),
    snippet: (msg.snippet || bodyText).slice(0, 240),
  };
}
