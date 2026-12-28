"use client";

import * as React from "react";
import { AlertCircle, CheckCircle2, ChevronLeft, ChevronRight, LogOut, Mail, Plus, RefreshCw, Sparkles, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { TransactionsTable } from "@/components/transactions-table";
import { TransactionDialog } from "@/components/transaction-dialog";
import { BudgetsRules } from "@/components/budgets-rules";
import { FriendsCash } from "@/components/friends-cash";
import {
  DAILY_SPEND_TREND,
  INITIAL_BUDGETS,
  INITIAL_PEOPLE,
  INITIAL_SYNC_RUNS,
  INITIAL_TRANSACTIONS,
  MONTHLY_CASHFLOW,
} from "@/lib/demo-data";
import { formatINR } from "@/lib/utils";
import { createClient } from "@/lib/supabase/client";
import { buildInsights, cashflow, lastSevenDays, monthMetrics, recurringPayments } from "@/lib/metrics";
import { friendTotals } from "@/lib/ledger/people";
import { fetchTransactions, isNotMigrated } from "@/lib/supabase/queries";
import { findMerchantRule, rulesConflict } from "@/lib/pipeline/reconcile";
import { istMonthKey, monthLabel, shiftMonth } from "@/lib/time";
import type {
  Budget,
  CashCount,
  GmailConnection,
  MerchantRuleRow,
  Person,
  SyncRun,
  Transaction,
} from "@/types/database";

// The sample data stops here, so demo mode treats it as today's month.
const DEMO_MONTH = "2026-12";
const SYNC_POLL_MS = 4000;
const SYNC_START_TIMEOUT_MS = 60_000;
const SYNC_TIMEOUT_MS = 30 * 60_000;

const TRIGGER_LABELS: Record<string, string> = {
  manual_trigger: "Manual sync",
  inngest_cron: "Nightly sync",
};

const DEMO = process.env.NEXT_PUBLIC_DEMO_MODE === "true";

const NOTICES: Record<string, string> = {
  connected: "Gmail connected — first sync is running in the background. New transactions show up as they are read.",
  login_required: "Sign in first, then connect Gmail.",
  missing_refresh_token: "Google didn't return a refresh token. Remove PaisaFlow at myaccount.google.com/permissions and connect again.",
  save_failed: "Couldn't save the Gmail connection. Try again.",
  oauth_exchange_failed: "Google sign-in failed. Try connecting again.",
  missing_oauth_code: "Google sign-in was cancelled.",
  login_failed: "That sign-in link is invalid or expired. Request a new one.",
};

const TAB_IDS = ["overview", "transactions", "friends", "budgets", "pipeline"] as const;
type ActiveTab = (typeof TAB_IDS)[number];

const PIPELINE_STAGES = [
  { step: 1, title: "Connect Gmail", desc: "Read-only OAuth2" },
  { step: 2, title: "Find Financial Mail", desc: "Bank/UPI/Card filter" },
  { step: 3, title: "Extract Contents", desc: "MIME body & headers" },
  { step: 4, title: "Gemini AI Parse", desc: "Vercel AI SDK + Zod" },
  { step: 5, title: "Validate & Dedupe", desc: "UTR + Msg ID hash" },
  { step: 6, title: "Classify & Reconcile", desc: "5 clean buckets" },
  { step: 7, title: "Save to Supabase", desc: "Postgres + RLS" },
  { step: 8, title: "Refresh Dashboard", desc: "Charts & insights" },
];

export function ExpenseApp() {
  const [tab, setTab] = React.useState<ActiveTab>("overview");
  const supabase = React.useMemo(() => (DEMO ? null : createClient()), []);
  const live = !!supabase;
  const [userEmail, setUserEmail] = React.useState<string | null>(null);
  const [authChecked, setAuthChecked] = React.useState(!live);
  const [gmail, setGmail] = React.useState<GmailConnection | null>(null);
  const [people, setPeople] = React.useState<Person[]>(live ? [] : INITIAL_PEOPLE);
  const [counts, setCounts] = React.useState<CashCount[]>([]);
  const [telegramLinked, setTelegramLinked] = React.useState(false);
  const [needsMigration, setNeedsMigration] = React.useState(false);
  const [rules, setRules] = React.useState<MerchantRuleRow[]>([]);
  const [budgets, setBudgets] = React.useState<Budget[]>(live ? [] : INITIAL_BUDGETS);
  const [transactions, setTransactions] = React.useState<Transaction[]>(
    live ? [] : INITIAL_TRANSACTIONS
  );
  const [syncRuns, setSyncRuns] = React.useState<SyncRun[]>(live ? [] : INITIAL_SYNC_RUNS);
  const [dataLoaded, setDataLoaded] = React.useState(!live);

  const loadData = React.useCallback(async () => {
    if (!supabase) return;

    try {
      const [tx, runs, bud, rul, conn, ppl, cnt, tg] = await Promise.all([
        fetchTransactions(supabase),
        supabase.from("sync_runs").select("*").order("started_at", { ascending: false }).limit(10),
        supabase.from("budgets").select("*").order("category_name"),
        supabase.from("merchant_rules").select("*").order("match_pattern"),
        supabase
          .from("gmail_connections")
          .select("google_email, sync_status, last_error")
          .maybeSingle(),
        supabase.from("people").select("*").order("name"),
        supabase.from("cash_counts").select("*").order("counted_at", { ascending: false }).limit(10),
        supabase.from("telegram_links").select("chat_id").maybeSingle(),
      ]);
      const failed = [runs, bud, rul, conn, ppl, cnt, tg].find(
        (q) => q.error && !isNotMigrated(q.error)
      );
      if (failed?.error) throw new Error(failed.error.message);
      setTransactions(tx);
      setSyncRuns((runs.data as SyncRun[]) || []);
      setBudgets((bud.data as Budget[]) || []);
      setRules((rul.data as MerchantRuleRow[]) || []);
      setNeedsMigration(isNotMigrated(ppl.error));
      setPeople((ppl.data as Person[]) || []);
      setCounts((cnt.data as CashCount[]) || []);
      setTelegramLinked(!!tg.data?.chat_id);
      setGmail((conn.data as GmailConnection | null) ?? null);
    } catch (err) {
      setSyncToast(`Couldn't load your ledger: ${err instanceof Error ? err.message : "unknown error"}`);
    } finally {
      setDataLoaded(true);
    }
  }, [supabase]);

  React.useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const q = params.get("tab");
    if (TAB_IDS.includes(q as ActiveTab)) setTab(q as ActiveTab);
    const notice = params.get("error") || (params.get("connected") ? "connected" : null);
    if (notice) {
      setSyncToast(NOTICES[notice] || notice);
      // One-time message: left in the address, every refresh would claim that a sync is running.
      params.delete("error");
      params.delete("connected");
      window.history.replaceState(null, "", `${window.location.pathname}${params.size ? `?${params}` : ""}`);
    }

    if (!supabase) return;
    supabase.auth.getUser().then(({ data }) => {
      setUserEmail(data.user?.email ?? null);
      setAuthChecked(true);
      if (!data.user) return;
      loadData();
      if (notice === "connected") watchSync();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supabase, loadData]);
  const [isSyncing, setIsSyncing] = React.useState(false);
  const [syncToast, setSyncToast] = React.useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = React.useState(false);
  const [editingTx, setEditingTx] = React.useState<Transaction | null>(null);

  // Live parser sandbox state
  const [sampleSubject, setSampleSubject] = React.useState(
    "UPI txn alert: Rs. 760.00 debited from HDFC Bank A/c XX4821"
  );
  const [sampleBody, setSampleBody] = React.useState(
    "Dear Customer, Rs. 760.00 has been debited from A/c XX4821 to VPA zomato@hdfcbank on 02-12-26 via UPI. UTR: 633699554411."
  );
  const [testResult, setTestResult] = React.useState<string | null>(null);
  const [testingParser, setTestingParser] = React.useState(false);

  const currentMonth = live ? istMonthKey(new Date()) : DEMO_MONTH;
  const [month, setMonth] = React.useState(currentMonth);
  const isCurrentMonth = month === currentMonth;

  const metrics = React.useMemo(() => {
    const useSampleCharts = !live && isCurrentMonth;
    return {
      ...monthMetrics(transactions, month),
      friends: friendTotals(transactions.filter((t) => istMonthKey(t.occurred_at) === month)),
      friendsOverall: friendTotals(transactions),
      cashflow: useSampleCharts ? MONTHLY_CASHFLOW : cashflow(transactions, month),
      dailyTrend: live ? lastSevenDays(transactions) : DAILY_SPEND_TREND,
      recurring: recurringPayments(transactions),
      insights: buildInsights(transactions, budgets, month),
      needsReview: transactions.filter((t) => t.review_status === "needs_review").length,
      firstMonth: transactions.reduce(
        (min, t) => (istMonthKey(t.occurred_at) < min ? istMonthKey(t.occurred_at) : min),
        currentMonth
      ),
    };
  }, [transactions, budgets, month, live, isCurrentMonth, currentMonth]);

  // Follows the background sync and shows its progress until it ends.
  const watching = React.useRef(false);
  const watchSync = async () => {
    if (!supabase || watching.current) return;
    watching.current = true;
    setIsSyncing(true);
    const since = Date.now();
    // A run that was already going counts too, hence the look back.
    const earliest = new Date(since - SYNC_TIMEOUT_MS).toISOString();
    let runId: string | null = null;
    try {
      while (Date.now() - since < SYNC_TIMEOUT_MS) {
        await new Promise((r) => setTimeout(r, SYNC_POLL_MS));
        const { data } = await supabase
          .from("sync_runs")
          .select("*")
          .gte("started_at", earliest)
          .order("started_at", { ascending: false })
          .limit(1);
        const latest = data?.[0] as SyncRun | undefined;
        const isNew =
          latest &&
          (latest.id === runId ||
            latest.status === "running" ||
            new Date(latest.started_at).getTime() > since - 15_000);
        if (!latest || !isNew) {
          if (Date.now() - since > SYNC_START_TIMEOUT_MS) {
            setSyncToast("The sync hasn't started. Check that the app is synced in your Inngest dashboard.");
            return;
          }
          continue;
        }
        runId = latest.id;
        if (latest.status === "running") {
          setSyncToast(
            `Syncing: ${latest.emails_scanned} emails read, ${latest.transactions_created} transactions added so far.`
          );
          continue;
        }
        await loadData();
        const added = `${latest.transactions_created} transactions added from ${latest.emails_scanned} emails.`;
        setSyncToast(
          latest.status === "completed"
            ? `Sync complete: ${added}${latest.error_message ? ` Note: ${latest.error_message}.` : ""}`
            : `Sync stopped: ${latest.error_message || "unknown error"}. ${added}`
        );
        return;
      }
    } finally {
      watching.current = false;
      setIsSyncing(false);
    }
  };

  const handleSyncNow = async () => {
    setIsSyncing(true);
    setSyncToast(null);
    try {
      const res = await fetch("/api/sync", { method: "POST" });
      const data = await res.json();
      if (live) {
        if (!res.ok) {
          setSyncToast(data.error || "Sync failed.");
          return;
        }
        setSyncToast(
          data.alreadyRunning ? "A sync is already running." : "Sync started. Emails are read one every few seconds."
        );
        await watchSync();
        return;
      }
      setSyncRuns((prev) => [
        {
          id: `run-${Date.now()}`,
          trigger_source: "manual_trigger",
          started_at: new Date().toISOString(),
          completed_at: new Date().toISOString(),
          emails_scanned: data.emailsScanned ?? 12,
          transactions_created: data.transactionsCreated ?? 0,
          duplicates_skipped: data.duplicatesSkipped ?? 12,
          needs_review_count: data.needsReview ?? 0,
          status: "completed",
        },
        ...prev,
      ]);
      setSyncToast("Demo sync complete. Sample data only.");
    } catch {
      setSyncToast("Couldn't start the sync. Check your connection and try again.");
    } finally {
      setIsSyncing(false);
    }
  };

  const handleTestParser = async () => {
    setTestingParser(true);
    try {
      const res = await fetch("/api/extract-test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sender: "alerts@hdfcbank.net",
          subject: sampleSubject,
          bodyText: sampleBody,
        }),
      });
      const data = await res.json();
      setTestResult(JSON.stringify(data.reconciled || data.extracted, null, 2));
    } finally {
      setTestingParser(false);
    }
  };

  const currentUserId = async () => (await supabase?.auth.getUser())?.data.user?.id;

  /** Updates rows in Supabase, then on screen. Returns false if it couldn't be saved. */
  const updateTransactions = async (ids: string[], fields: Partial<Transaction>) => {
    if (supabase) {
      for (let i = 0; i < ids.length; i += 100) {
        const { error } = await supabase
          .from("transactions")
          .update({ ...fields, updated_at: new Date().toISOString() })
          .in("id", ids.slice(i, i + 100));
        if (error) {
          setSyncToast(`Couldn't update: ${error.message}`);
          return false;
        }
      }
    }
    const changed = new Set(ids);
    setTransactions((prev) => prev.map((t) => (changed.has(t.id) ? { ...t, ...fields } : t)));
    return true;
  };

  const handleSaveRule = async (rule: Omit<MerchantRuleRow, "id">): Promise<boolean> => {
    const existing = rules.find((r) => rulesConflict(r, rule));
    let saved: MerchantRuleRow = { ...rule, id: existing?.id ?? `rule-${Date.now()}` };
    if (supabase) {
      const query = existing
        ? supabase.from("merchant_rules").update(rule).eq("id", existing.id)
        : supabase.from("merchant_rules").insert({ ...rule, user_id: await currentUserId() });
      const { data, error } = await query.select().single();
      if (error) {
        setSyncToast(`Couldn't save the rule: ${error.message}`);
        return false;
      }
      saved = data as MerchantRuleRow;
    }
    setRules((prev) => [...prev.filter((r) => r.id !== saved.id), saved]);
    return true;
  };

  const handleDeleteRule = async (id: string) => {
    if (supabase) {
      const { error } = await supabase.from("merchant_rules").delete().eq("id", id);
      if (error) return setSyncToast(`Couldn't delete the rule: ${error.message}`);
    }
    setRules((prev) => prev.filter((r) => r.id !== id));
  };

  const handleSaveBudget = async (budget: Omit<Budget, "id">): Promise<boolean> => {
    let saved: Budget = { ...budget, id: `b-${budget.category_name}` };
    if (supabase) {
      const { data, error } = await supabase
        .from("budgets")
        .upsert(
          { ...budget, user_id: await currentUserId() },
          { onConflict: "user_id,category_name" }
        )
        .select()
        .single();
      if (error) {
        setSyncToast(`Couldn't save the budget: ${error.message}`);
        return false;
      }
      saved = data as Budget;
    }
    setBudgets((prev) =>
      [...prev.filter((b) => b.category_name !== saved.category_name), saved].sort((a, b) =>
        a.category_name.localeCompare(b.category_name)
      )
    );
    return true;
  };

  const handleDeleteBudget = async (id: string) => {
    if (supabase) {
      const { error } = await supabase.from("budgets").delete().eq("id", id);
      if (error) return setSyncToast(`Couldn't delete the budget: ${error.message}`);
    }
    setBudgets((prev) => prev.filter((b) => b.id !== id));
  };

  const handleSaveTransaction = async (tx: Transaction, rememberMerchant: boolean) => {
    let saved = tx;
    if (supabase) {
      const isNew = saved.id.startsWith("tx-manual-");
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { id, user_id, ...fields } = saved;
      const query = isNew
        ? supabase.from("transactions").insert({ ...fields, user_id: await currentUserId() })
        : supabase.from("transactions").update(fields).eq("id", id);
      const { data, error } = await query.select().single();
      if (error || !data) {
        setSyncToast(`Couldn't save transaction: ${error?.message ?? "unknown error"}`);
        return;
      }
      saved = data as Transaction;
    }
    setTransactions((prev) => {
      const exists = prev.some((t) => t.id === saved.id);
      return exists ? prev.map((t) => (t.id === saved.id ? saved : t)) : [saved, ...prev];
    });

    if (!rememberMerchant) return;
    const rule = {
      match_pattern: saved.merchant.trim().toLowerCase(),
      assigned_category: saved.category_name,
      assigned_classification: saved.classification,
      is_recurring: saved.is_recurring,
    };
    if (!(await handleSaveRule(rule))) return;
    const others = transactions
      .filter(
        (t) =>
          t.id !== saved.id &&
          (t.review_status === "needs_review" || t.review_status === "auto_approved") &&
          findMerchantRule(t.merchant, t.direction, [rule])
      )
      .map((t) => t.id);
    if (others.length) {
      const ok = await updateTransactions(others, {
        category_name: rule.assigned_category,
        classification: rule.assigned_classification,
        review_status: "reviewed",
      });
      if (!ok) return;
    }
    setSyncToast(
      `Saved. ${saved.merchant} will go to ${rule.assigned_category} from now on` +
        (others.length ? `, and ${others.length} earlier ${others.length === 1 ? "transaction was" : "transactions were"} updated.` : ".")
    );
  };

  if (!authChecked) {
    return <div className="min-h-screen bg-background" />;
  }
  if (live && !userEmail) {
    return <LoginScreen notice={syncToast} />;
  }

  const tabs = [
    { id: "overview" as const, label: "Overview & Charts" },
    { id: "transactions" as const, label: `Transactions (${transactions.length})` },
    { id: "friends" as const, label: "Friends & Cash" },
    { id: "budgets" as const, label: "Budgets & Rules" },
    { id: "pipeline" as const, label: "Email Pipeline & Sync" },
  ];
  const cashflowMax = Math.max(
    1,
    ...metrics.cashflow.flatMap((m) => [m.income, m.expense, m.investment])
  );
  const categoryMax = Math.max(1, ...metrics.categoryBreakdown.map((c) => c.value));
  const dailyMax = Math.max(1, ...metrics.dailyTrend.map((d) => d.amount));

  return (
    <div className="min-h-screen bg-background">
      {/* Top bar */}
      <header className="sticky top-0 z-30 border-b border-rule bg-background">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 pt-4 sm:px-6">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Wallet className="h-5 w-5 text-signal" aria-hidden="true" />
              <h1 className="font-display text-xl font-medium">PaisaFlow</h1>
            </div>
            <p className="mt-0.5 text-sm text-muted-foreground">
              Bank email alerts, read by Gemini, kept in your ledger. Syncs nightly at 10 PM.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={handleSyncNow} disabled={isSyncing}>
              <RefreshCw
                className={`h-4 w-4 ${isSyncing ? "animate-spin motion-reduce:animate-none" : ""}`}
                aria-hidden="true"
              />
              {isSyncing ? "Syncing…" : "Sync Gmail"}
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setEditingTx(null);
                setDialogOpen(true);
              }}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add Cash / Manual
            </Button>
            {live && (
              <Button
                variant="outline"
                size="sm"
                title={`Signed in as ${userEmail}`}
                onClick={async () => {
                  await supabase?.auth.signOut();
                  window.location.href = "/";
                }}
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                Sign out
              </Button>
            )}
          </div>
        </div>

        {/* Tabs: a ruled list, the current one marked by a periwinkle dot */}
        <nav aria-label="Sections" className="mx-auto mt-2 max-w-7xl overflow-x-auto px-4 sm:px-6">
          <div className="flex gap-6">
            {tabs.map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setTab(item.id)}
                  aria-current={active ? "page" : undefined}
                  className={`inline-flex min-h-11 items-center gap-2 whitespace-nowrap border-b-2 text-sm font-medium transition-colors duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring ${
                    active
                      ? "border-signal text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {active && <span className="h-1.5 w-1.5 rounded-pill bg-signal" aria-hidden="true" />}
                  {item.label}
                </button>
              );
            })}
          </div>
        </nav>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        {syncToast && (
          <div
            role="status"
            className="flex items-center justify-between gap-4 rounded-inner border border-rule bg-paper2 px-4 py-3 text-sm text-ink2"
          >
            <span className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-signal" aria-hidden="true" />
              {syncToast}
            </span>
            <button
              onClick={() => setSyncToast(null)}
              className="min-h-9 shrink-0 rounded-inner px-2 text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
            >
              Dismiss
            </button>
          </div>
        )}

        {gmail?.sync_status === "error" && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-inner border border-owed/40 bg-owed/10 px-4 py-3 text-sm"
          >
            <span className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-owed" aria-hidden="true" />
              Syncing has stopped because Gmail access expired. Reconnect and it picks up where it left off.
            </span>
            <Button size="sm" asChild>
              <a href="/api/gmail/connect">
                <Mail className="h-4 w-4" aria-hidden="true" />
                Reconnect Gmail
              </a>
            </Button>
          </div>
        )}

        {!dataLoaded && (
          <p className="py-16 text-center text-sm text-muted-foreground" role="status">
            Loading your ledger…
          </p>
        )}

        {/* TAB 1: OVERVIEW */}
        {dataLoaded && tab === "overview" && (
          <div className="space-y-6">
            <div className="flex items-center gap-2">
              <Button
                size="icon"
                variant="ghost"
                aria-label="Previous month"
                disabled={month <= metrics.firstMonth}
                onClick={() => setMonth(shiftMonth(month, -1))}
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </Button>
              <h2 className="min-w-36 text-center font-display text-base font-medium" aria-live="polite">
                {monthLabel(month)}
              </h2>
              <Button
                size="icon"
                variant="ghost"
                aria-label="Next month"
                disabled={isCurrentMonth}
                onClick={() => setMonth(shiftMonth(month, 1))}
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>

            {metrics.insights.length > 0 && (
              <Card>
                <CardHeader>
                  <CardTitle>Worth a look</CardTitle>
                </CardHeader>
                <CardContent>
                  <ul className="divide-y divide-light/[0.07]">
                    {metrics.insights.slice(0, 6).map((i) => (
                      <li key={i.id} className="flex items-start gap-3 py-2.5 text-sm">
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-owed" aria-hidden="true" />
                        <div className="min-w-0">
                          <div className="font-medium">{i.title}</div>
                          <div className="num text-muted-foreground">{i.detail}</div>
                        </div>
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Card>
            )}

            {people.length > 0 && (
              <Card>
                <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0">
                  <CardTitle>Money to friends</CardTitle>
                  <Button variant="outline" size="sm" onClick={() => setTab("friends")}>
                    See who
                  </Button>
                </CardHeader>
                <CardContent>
                  <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                    {(
                      [
                        ["Lent this month", metrics.friends.lent],
                        ["Given for good", metrics.friends.given],
                        ["Came back", metrics.friends.cameBack],
                        ["Overall balance", metrics.friendsOverall.balance],
                      ] as const
                    ).map(([label, value]) => (
                      <div key={label}>
                        <dt className="text-sm text-muted-foreground">{label}</dt>
                        <dd className="num mt-1 font-display text-xl font-medium">{formatINR(value)}</dd>
                      </div>
                    ))}
                  </dl>
                  <p className="mt-3 text-xs text-muted-foreground">
                    Lent money isn&apos;t part of Net Spend. Money given for good is.
                  </p>
                </CardContent>
              </Card>
            )}

            {/* One ruled tally, not a row of stat tiles */}
            <Card>
              <dl className="grid divide-y divide-rule lg:grid-cols-[minmax(0,1.5fr)_repeat(3,minmax(0,1fr))] lg:divide-x lg:divide-y-0">
                <div className="p-6">
                  <dt className="text-sm text-muted-foreground">Net Spend</dt>
                  <dd className="num mt-2 font-display text-[2.5rem] font-medium leading-none tracking-[var(--tracking-display)]">
                    {formatINR(metrics.netExpense)}
                  </dd>
                  <dd className="num mt-3 flex flex-wrap gap-x-4 text-sm text-muted-foreground">
                    <span>{formatINR(metrics.grossExpense)} gross</span>
                    <span>-{formatINR(metrics.refunds)} refunds</span>
                  </dd>
                </div>
                <div className="p-6">
                  <dt className="text-sm text-muted-foreground">Income Credited</dt>
                  <dd className="num mt-2 font-display text-2xl font-medium">{formatINR(metrics.income)}</dd>
                  <dd className="mt-2 text-sm text-muted-foreground">Auto-detected from bank credit alerts</dd>
                </div>
                <div className="p-6">
                  <dt className="text-sm text-muted-foreground">SIP & Investments</dt>
                  <dd className="num mt-2 font-display text-2xl font-medium">
                    {formatINR(metrics.investments)}
                  </dd>
                  <dd className="mt-2 text-sm text-muted-foreground">Separated from everyday expenses</dd>
                </div>
                <div className="p-6">
                  <dt className="text-sm text-muted-foreground">Needs Review</dt>
                  <dd className="mt-2 flex items-baseline gap-2">
                    <span
                      className={`num font-display text-2xl font-medium ${
                        metrics.needsReview > 0 ? "text-owed" : ""
                      }`}
                    >
                      {metrics.needsReview}
                    </span>
                    <span className="text-sm text-muted-foreground">flagged alerts</span>
                  </dd>
                  <dd className="mt-2">
                    <Button variant="outline" size="sm" onClick={() => setTab("transactions")}>
                      Review transactions
                    </Button>
                  </dd>
                </div>
              </dl>
            </Card>

            <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-7">
              <Card className="lg:col-span-4">
                <CardHeader>
                  <CardTitle>6-Month Cashflow Overview</CardTitle>
                  <CardDescription>
                    Income vs. Net Expenses vs. SIP Investments (INR)
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="mb-4 flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground">
                    <span className="inline-flex items-center gap-2">
                      <span className="h-2.5 w-2.5 rounded-sm bg-ink2" aria-hidden="true" /> Income
                    </span>
                    <span className="inline-flex items-center gap-2">
                      <span className="h-2.5 w-2.5 rounded-sm bg-signal" aria-hidden="true" /> Expenses
                    </span>
                    <span className="inline-flex items-center gap-2">
                      <span className="h-2.5 w-2.5 rounded-sm bg-muted-foreground/50" aria-hidden="true" />{" "}
                      Investments
                    </span>
                  </div>
                  <div className="grid h-56 grid-cols-6 gap-1.5 border-b border-rule sm:gap-3">
                    {metrics.cashflow.map((m) => (
                      <div key={m.month} className="flex items-end justify-center gap-1">
                        {(
                          [
                            ["Income", m.income, "bg-ink2"],
                            ["Expenses", m.expense, "bg-signal"],
                            ["Investments", m.investment, "bg-muted-foreground/50"],
                          ] as const
                        ).map(([label, value, color]) => (
                          <div
                            key={label}
                            role="img"
                            aria-label={`${m.month} ${label}: ${formatINR(value)}`}
                            title={`${label}: ${formatINR(value)}`}
                            className={`w-full max-w-[14px] rounded-t-sm ${color}`}
                            style={{ height: `${Math.max(1, (value / cashflowMax) * 100)}%` }}
                          />
                        ))}
                      </div>
                    ))}
                  </div>
                  <div className="mt-2 grid grid-cols-6 gap-1.5 text-center text-sm text-muted-foreground sm:gap-3">
                    {metrics.cashflow.map((m) => (
                      <span key={m.month}>{m.month}</span>
                    ))}
                  </div>
                </CardContent>
              </Card>

              <Card className="lg:col-span-3">
                <CardHeader>
                  <CardTitle>Spending by Category</CardTitle>
                  <CardDescription>Auto-categorized by Gemini + Merchant Rules</CardDescription>
                </CardHeader>
                <CardContent>
                  {metrics.categoryBreakdown.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No spending recorded this month.</p>
                  ) : (
                    <ul className="space-y-3">
                      {metrics.categoryBreakdown.slice(0, 7).map((c) => (
                        <li key={c.name}>
                          <div className="flex items-baseline justify-between gap-3 text-sm">
                            <span className="truncate text-ink2">{c.name}</span>
                            <span className="num font-medium">{formatINR(c.value)}</span>
                          </div>
                          <div className="mt-1.5 h-1.5 overflow-hidden rounded-pill bg-light/[0.06]">
                            <div
                              className="h-full rounded-pill bg-signal"
                              style={{ width: `${(c.value / categoryMax) * 100}%` }}
                            />
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
            </div>

            <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-7">
              {/* A week as a strip of nights; today is still open, so it is apricot */}
              <Card className="lg:col-span-3">
                <CardHeader>
                  <CardTitle>Daily Spend Trend</CardTitle>
                  <CardDescription>Last 7 days auto-captured from bank alerts</CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="grid h-44 grid-cols-7 items-end gap-1.5 border-b border-rule sm:gap-3">
                    {metrics.dailyTrend.map((d, i) => (
                      <div
                        key={d.day}
                        role="img"
                        aria-label={`${d.day}: ${formatINR(d.amount)}`}
                        title={formatINR(d.amount)}
                        className={`mx-auto w-full max-w-[18px] rounded-t-pill ${
                          i === metrics.dailyTrend.length - 1 ? "bg-owed" : "bg-signal"
                        }`}
                        style={{ height: `${Math.max(1.5, (d.amount / dailyMax) * 100)}%` }}
                      />
                    ))}
                  </div>
                  <div className="mt-2 grid grid-cols-7 gap-1.5 text-center text-xs text-muted-foreground sm:gap-3">
                    {metrics.dailyTrend.map((d) => (
                      <span key={d.day}>{d.day}</span>
                    ))}
                  </div>
                </CardContent>
              </Card>

              <Card className="lg:col-span-2">
                <CardHeader>
                  <CardTitle>Monthly Budgets</CardTitle>
                  <CardDescription>Live progress vs. targets</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  {budgets.length === 0 && (
                    <Button variant="outline" size="sm" onClick={() => setTab("budgets")}>
                      Set a budget
                    </Button>
                  )}
                  {budgets.map((b) => {
                    const spent =
                      metrics.categoryBreakdown.find((c) => c.name === b.category_name)?.value || 0;
                    const pct = Math.min(100, Math.round((spent / b.monthly_limit) * 100));
                    return (
                      <div key={b.id}>
                        <div className="flex items-baseline justify-between gap-3 text-sm">
                          <span className="font-medium">{b.category_name}</span>
                          <span className="num text-muted-foreground">
                            {formatINR(spent)} / {formatINR(b.monthly_limit)}
                          </span>
                        </div>
                        <div className="mt-1.5 h-1.5 overflow-hidden rounded-pill bg-light/[0.06]">
                          <div
                            className={`h-full rounded-pill ${
                              pct >= b.alert_threshold_pct ? "bg-owed" : "bg-signal"
                            }`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </CardContent>
              </Card>

              <Card className="lg:col-span-2">
                <CardHeader>
                  <CardTitle>Recurring & AutoPay</CardTitle>
                  <CardDescription>Detected subscriptions, bills & SIPs</CardDescription>
                </CardHeader>
                <CardContent>
                  {metrics.recurring.length === 0 && (
                    <p className="text-sm text-muted-foreground">Nothing recurring detected yet.</p>
                  )}
                  <ul className="divide-y divide-light/[0.07]">
                    {metrics.recurring.slice(0, 5).map((r) => (
                      <li key={r.id} className="flex items-center gap-3 py-2.5">
                        <span
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-pill bg-light/[0.06] text-sm text-ink2"
                          aria-hidden="true"
                        >
                          {r.merchant.charAt(0)}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium">{r.merchant}</div>
                          <div className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                            <span>{r.category_name}</span>
                            <span>{r.payment_mode}</span>
                          </div>
                        </div>
                        <span className="num text-sm font-medium">{formatINR(r.amount)}</span>
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Card>
            </div>
          </div>
        )}

        {/* TAB 2: TRANSACTIONS */}
        {dataLoaded && tab === "transactions" && (
          <Card>
            <CardHeader>
              <CardTitle>All Transactions</CardTitle>
              <CardDescription>
                Filter by classification, search UTR/merchant, sort columns, and approve AI-flagged rows
              </CardDescription>
            </CardHeader>
            <CardContent>
              <TransactionsTable
                data={transactions}
                onEdit={(tx) => {
                  setEditingTx(tx);
                  setDialogOpen(true);
                }}
                onApprove={(ids) => updateTransactions(ids, { review_status: "reviewed" })}
                onIgnore={(id) => updateTransactions([id], { review_status: "ignored" })}
              />
            </CardContent>
          </Card>
        )}

        {/* TAB 3: FRIENDS & CASH */}
        {dataLoaded && tab === "friends" && needsMigration && (
          <Card>
            <CardHeader>
              <CardTitle>One database update needed</CardTitle>
              <CardDescription>
                Run supabase/migrations/0002_friends_cash_telegram.sql in the Supabase SQL Editor, then refresh
              </CardDescription>
            </CardHeader>
          </Card>
        )}
        {dataLoaded && tab === "friends" && !needsMigration && (
          <FriendsCash
            supabase={supabase}
            transactions={transactions}
            people={people}
            counts={counts}
            telegramLinked={telegramLinked}
            setTransactions={setTransactions}
            setPeople={setPeople}
            setCounts={setCounts}
            updateTransactions={updateTransactions}
            notify={setSyncToast}
          />
        )}

        {/* TAB 4: BUDGETS & RULES */}
        {dataLoaded && tab === "budgets" && (
          <BudgetsRules
            budgets={budgets}
            rules={rules}
            onSaveBudget={handleSaveBudget}
            onDeleteBudget={handleDeleteBudget}
            onSaveRule={handleSaveRule}
            onDeleteRule={handleDeleteRule}
          />
        )}

        {/* TAB 5: EMAIL-TO-TRANSACTION PIPELINE */}
        {dataLoaded && tab === "pipeline" && (
          <div className="space-y-6">
            <Card>
              <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4 space-y-0">
                <div className="space-y-1">
                  <CardTitle>8-Stage Automated Email-to-Transaction Pipeline</CardTitle>
                  <CardDescription>
                    Runs automatically every night at 10 PM IST via Inngest, with no manual CSV imports
                  </CardDescription>
                </div>
                <Button size="sm" variant="outline" asChild>
                  <a href="/api/gmail/connect">
                    <Mail className="h-4 w-4" aria-hidden="true" />
                    {gmail ? `${gmail.sync_status === "error" ? "Expired" : "Connected"}: ${gmail.google_email}, reconnect` : "Connect Gmail (Read-Only OAuth)"}
                  </a>
                </Button>
              </CardHeader>
              <CardContent>
                <ol className="grid gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-4">
                  {PIPELINE_STAGES.map((stage) => (
                    <li key={stage.step} className="border-t border-rule pt-3">
                      <div className="flex items-baseline gap-2 text-sm">
                        <span className="num text-signal">{stage.step}</span>
                        <span className="font-medium">{stage.title}</span>
                      </div>
                      <div className="mt-0.5 pl-4 text-sm text-muted-foreground">{stage.desc}</div>
                    </li>
                  ))}
                </ol>
              </CardContent>
            </Card>

            <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-2">
              {/* Signature: the sync log as an account list */}
              <Card className="lg:order-2">
                <CardHeader>
                  <CardTitle>Recent Syncs</CardTitle>
                  <CardDescription>
                    Emails read, transactions added and duplicates skipped
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  {syncRuns.length === 0 && (
                    <p className="text-sm text-muted-foreground">No sync runs yet.</p>
                  )}
                  <ul className="divide-y divide-light/[0.07]">
                    {syncRuns.map((run) => {
                      const done = run.status === "completed";
                      const StatusIcon = done ? CheckCircle2 : run.status === "failed" ? AlertCircle : RefreshCw;
                      return (
                        <li key={run.id} className="flex items-start justify-between gap-4 py-3">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                              <span className="font-medium">{TRIGGER_LABELS[run.trigger_source] ?? run.trigger_source}</span>
                              <span
                                className={`inline-flex items-center gap-1 capitalize ${
                                  done ? "text-signal" : "text-owed"
                                }`}
                              >
                                <StatusIcon className="h-3.5 w-3.5" aria-hidden="true" />
                                {run.status}
                              </span>
                            </div>
                            <div className="num mt-1 flex flex-wrap gap-x-4 text-sm text-muted-foreground">
                              <span>Scanned {run.emails_scanned}</span>
                              <span>Added {run.transactions_created}</span>
                              <span>Skipped {run.duplicates_skipped} dupes</span>
                            </div>
                            {run.error_message && (
                              <p className="mt-1 line-clamp-2 break-words text-sm text-owed" title={run.error_message}>
                                {run.error_message}
                              </p>
                            )}
                          </div>
                          <span className="num shrink-0 text-sm text-muted-foreground">
                            {new Date(run.started_at).toLocaleString("en-IN", {
                              day: "2-digit",
                              month: "short",
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </CardContent>
              </Card>

              <Card className="lg:order-1">
                <CardHeader>
                  <CardTitle>Live Email Extraction Tester</CardTitle>
                  <CardDescription>
                    Paste any bank debit/UPI/card email to test Zod + Gemini extraction
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div>
                    <label htmlFor="sample-subject" className="mb-1.5 block text-sm text-muted-foreground">
                      Email Subject
                    </label>
                    <input
                      id="sample-subject"
                      className="flex h-10 w-full rounded-inner border border-rule bg-paper3/60 px-3 text-sm transition-colors duration-150 hover:border-muted-foreground/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                      value={sampleSubject}
                      onChange={(e) => setSampleSubject(e.target.value)}
                    />
                  </div>
                  <div>
                    <label htmlFor="sample-body" className="mb-1.5 block text-sm text-muted-foreground">
                      Email Body
                    </label>
                    <textarea
                      id="sample-body"
                      rows={4}
                      className="w-full rounded-inner border border-rule bg-paper3/60 p-3 text-sm transition-colors duration-150 hover:border-muted-foreground/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                      value={sampleBody}
                      onChange={(e) => setSampleBody(e.target.value)}
                    />
                  </div>
                  <Button size="sm" onClick={handleTestParser} disabled={testingParser}>
                    <Sparkles className="h-4 w-4" aria-hidden="true" />
                    {testingParser ? "Extracting…" : "Run Extraction Pipeline"}
                  </Button>
                  {testResult && (
                    <pre className="max-h-56 overflow-auto rounded-inner bg-shade/60 p-3 text-xs text-ink2">
                      {testResult}
                    </pre>
                  )}
                </CardContent>
              </Card>
            </div>
          </div>
        )}
      </main>

      <TransactionDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        people={people}
        editingTx={editingTx}
        onSave={handleSaveTransaction}
      />
    </div>
  );
}

function LoginScreen({ notice }: { notice: string | null }) {
  const [email, setEmail] = React.useState("");
  const [status, setStatus] = React.useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = React.useState<string | null>(notice);

  const sendLink = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatus("sending");
    setError(null);
    const { error } = await createClient()!.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: `${window.location.origin}/auth/callback` },
    });
    if (error) {
      setError(error.message);
      setStatus("idle");
    } else {
      setStatus("sent");
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <Wallet className="mb-2 h-6 w-6 text-signal" aria-hidden="true" />
          <CardTitle>Sign in to PaisaFlow</CardTitle>
          <CardDescription>We&apos;ll email you a one-time sign-in link.</CardDescription>
        </CardHeader>
        <CardContent>
          {status === "sent" ? (
            <p className="text-sm">
              Check <span className="font-medium">{email}</span> and open the link in this browser.
            </p>
          ) : (
            <form onSubmit={sendLink} className="space-y-3">
              <input
                type="email"
                required
                autoComplete="email"
                placeholder="you@example.com"
                aria-label="Email address"
                className="flex h-10 w-full rounded-pill border border-rule bg-paper3/60 px-4 text-sm transition-colors duration-150 hover:border-muted-foreground/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              <Button type="submit" className="w-full" disabled={status === "sending"}>
                <Mail className="h-4 w-4" aria-hidden="true" />
                {status === "sending" ? "Sending…" : "Email me a sign-in link"}
              </Button>
            </form>
          )}
          {error && <p className="mt-3 text-sm text-error" role="alert">{error}</p>}
        </CardContent>
      </Card>
    </div>
  );
}
