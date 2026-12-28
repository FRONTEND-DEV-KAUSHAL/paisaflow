import type { SupabaseClient } from "@supabase/supabase-js";
import type { Transaction } from "@/types/database";

const PAGE_SIZE = 1000;

/** True when a table or column from a newer migration isn't there yet. */
export function isNotMigrated(error: { code?: string } | null | undefined): boolean {
  return ["42P01", "42703", "PGRST205", "PGRST204"].includes(error?.code ?? "");
}

/** Supabase returns at most 1,000 rows a request, so this reads page by page. */
export async function fetchTransactions(
  supabase: SupabaseClient,
  filter: { userId?: string; since?: string; cashOnly?: boolean; friendsOnly?: boolean } = {}
): Promise<Transaction[]> {
  const all: Transaction[] = [];
  for (;;) {
    let query = supabase.from("transactions").select("*");
    if (filter.userId) query = query.eq("user_id", filter.userId);
    if (filter.since) query = query.gte("occurred_at", filter.since);
    if (filter.cashOnly) query = query.eq("payment_mode", "Cash");
    if (filter.friendsOnly) query = query.not("person_id", "is", null);
    const { data, error } = await query
      .order("occurred_at", { ascending: false })
      .order("id")
      .range(all.length, all.length + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    all.push(...(data as Transaction[]));
    if (data.length < PAGE_SIZE) return all;
  }
}
