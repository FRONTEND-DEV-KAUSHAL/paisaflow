// The ledger is kept in Indian time: a 1 AM payment on the 1st belongs to that day and month,
// even though it is still the previous day in UTC.
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/** YYYY-MM-DD in IST */
export function istDateKey(value: string | number | Date): string {
  return new Date(new Date(value).getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** YYYY-MM in IST */
export function istMonthKey(value: string | number | Date): string {
  return istDateKey(value).slice(0, 7);
}

export function shiftMonth(monthKey: string, by: number): string {
  const [y, m] = monthKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
}

export function monthLabel(monthKey: string, month: "short" | "long" = "long"): string {
  return new Date(`${monthKey}-01T00:00:00Z`).toLocaleString("en-IN", {
    month,
    ...(month === "long" ? { year: "numeric" } : {}),
    timeZone: "UTC",
  });
}

/**
 * Turns whatever date the AI returned into a safe ISO timestamp.
 * - no zone: bank emails quote Indian time, so read it as IST
 * - date only: use the email's own arrival time when it is the same day
 * - missing, unreadable or in the future: use the arrival time
 */
export function normalizeOccurredAt(value: string | null | undefined, receivedAt: string): string {
  const fallback = new Date(receivedAt).toISOString();
  const raw = value?.trim();
  if (!raw) return fallback;

  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    if (istDateKey(receivedAt) === raw) return fallback;
    const noon = new Date(`${raw}T12:00:00+05:30`);
    return isUsable(noon, receivedAt) ? noon.toISOString() : fallback;
  }

  const hasZone = /(z|[+-]\d{2}:?\d{2})$/i.test(raw);
  const parsed = new Date(hasZone ? raw : `${raw.replace(" ", "T")}+05:30`);
  return isUsable(parsed, receivedAt) ? parsed.toISOString() : fallback;
}

function isUsable(date: Date, receivedAt: string): boolean {
  const t = date.getTime();
  return !Number.isNaN(t) && t <= new Date(receivedAt).getTime() + 24 * 60 * 60 * 1000;
}
