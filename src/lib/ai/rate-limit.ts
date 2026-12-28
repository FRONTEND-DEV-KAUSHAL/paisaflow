const DEFAULT_WAIT_MS = 60_000;

/** Prefix on every rate-limit error, so the sync can recognise one after Inngest has serialised it. */
export const RATE_LIMIT_PREFIX = "Gemini rate limit";

function errorText(err: unknown): string {
  if (!err || typeof err !== "object") return String(err ?? "");
  const e = err as { message?: string; responseBody?: string };
  return `${e.message ?? ""}\n${e.responseBody ?? ""}`;
}

export function isRateLimitError(err: unknown): boolean {
  const status = (err as { statusCode?: number } | null)?.statusCode;
  return status === 429 || /exceeded your current quota|RESOURCE_EXHAUSTED/i.test(errorText(err));
}

/** The daily quota won't come back by waiting a minute, so there is no point retrying it. */
export function isDailyQuotaError(err: unknown): boolean {
  return isRateLimitError(err) && /per\s?day/i.test(errorText(err));
}

/** How long Google asked us to wait, plus a little slack. */
export function retryAfterMs(err: unknown): number {
  const text = errorText(err);
  const match =
    text.match(/retry in\s+([\d.]+)\s*s/i) || text.match(/"retryDelay"\s*:\s*"([\d.]+)s"/i);
  if (!match) return DEFAULT_WAIT_MS;
  return Math.min(5 * 60_000, Math.ceil(Number(match[1]) * 1000) + 5_000);
}
