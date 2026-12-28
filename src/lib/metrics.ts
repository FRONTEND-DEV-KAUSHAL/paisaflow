import { istDateKey, istMonthKey, monthLabel, shiftMonth } from "@/lib/time";
import { formatINR } from "@/lib/utils";
import type { Budget, Transaction, TransactionClassification } from "@/types/database";

const total = (list: Transaction[]) => list.reduce((s, t) => s + Number(t.amount), 0);

/** Rows marked "not a transaction" stay in the table but never count. */
export const countable = (transactions: Transaction[]) =>
  transactions.filter((t) => t.review_status !== "ignored");

export function monthMetrics(all: Transaction[], month: string) {
  const inMonth = countable(all).filter((t) => istMonthKey(t.occurred_at) === month);
  const sum = (c: TransactionClassification) => total(inMonth.filter((t) => t.classification === c));

  const byCategory = new Map<string, number>();
  for (const t of inMonth) {
    if (t.classification !== "expense") continue;
    byCategory.set(t.category_name, (byCategory.get(t.category_name) || 0) + Number(t.amount));
  }

  const grossExpense = sum("expense");
  const refunds = sum("refund");
  return {
    grossExpense,
    refunds,
    netExpense: Math.max(0, grossExpense - refunds),
    income: sum("income"),
    investments: sum("investment"),
    categoryBreakdown: Array.from(byCategory, ([name, value]) => ({ name, value })).sort(
      (a, b) => b.value - a.value
    ),
  };
}

/** The six months ending with `month` */
export function cashflow(all: Transaction[], month: string) {
  return Array.from({ length: 6 }, (_, i) => {
    const key = shiftMonth(month, i - 5);
    const m = monthMetrics(all, key);
    return {
      month: monthLabel(key, "short"),
      income: m.income,
      expense: m.netExpense,
      investment: m.investments,
    };
  });
}

export function lastSevenDays(all: Transaction[], now = new Date()) {
  const expenses = countable(all).filter((t) => t.classification === "expense");
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(now.getTime() - (6 - i) * 86_400_000);
    const key = istDateKey(d);
    return {
      day: d.toLocaleString("en-IN", { day: "2-digit", month: "short", timeZone: "Asia/Kolkata" }),
      amount: total(expenses.filter((t) => istDateKey(t.occurred_at) === key)),
    };
  });
}

/** One row per merchant: its latest recurring payment */
export function recurringPayments(all: Transaction[]) {
  const latest = new Map<string, Transaction>();
  for (const t of countable(all)) {
    if (!t.is_recurring || t.direction !== "debit") continue;
    const key = t.merchant.trim().toLowerCase();
    const seen = latest.get(key);
    if (!seen || t.occurred_at > seen.occurred_at) latest.set(key, t);
  }
  return Array.from(latest.values()).sort((a, b) => b.amount - a.amount);
}

export interface Insight {
  id: string;
  title: string;
  detail: string;
}

const UNUSUAL_MIN_AMOUNT = 1000;
const UNUSUAL_MIN_HISTORY = 5;
const UNUSUAL_MULTIPLE = 3;

export function buildInsights(all: Transaction[], budgets: Budget[], month: string): Insight[] {
  const active = countable(all);
  const { categoryBreakdown } = monthMetrics(all, month);
  const insights: Insight[] = [];

  for (const b of budgets) {
    const spent = categoryBreakdown.find((c) => c.name === b.category_name)?.value || 0;
    const pct = Math.round((spent / b.monthly_limit) * 100);
    if (spent > b.monthly_limit) {
      insights.push({
        id: `budget-${b.id}`,
        title: `${b.category_name} is over budget`,
        detail: `${formatINR(spent)} spent, ${formatINR(spent - b.monthly_limit)} over the limit`,
      });
    } else if (pct >= b.alert_threshold_pct) {
      insights.push({
        id: `budget-${b.id}`,
        title: `${b.category_name} is at ${pct}% of budget`,
        detail: `${formatINR(b.monthly_limit - spent)} left this month`,
      });
    }
  }

  const expenses = active.filter((t) => t.classification === "expense");
  for (const t of expenses) {
    if (istMonthKey(t.occurred_at) !== month || t.amount < UNUSUAL_MIN_AMOUNT) continue;
    const others = expenses
      .filter((o) => o.category_name === t.category_name && o.id !== t.id && o.occurred_at < t.occurred_at)
      .map((o) => Number(o.amount))
      .sort((a, b) => a - b);
    if (others.length < UNUSUAL_MIN_HISTORY) continue;
    const typical = others[Math.floor(others.length / 2)];
    if (t.amount >= typical * UNUSUAL_MULTIPLE) {
      insights.push({
        id: `unusual-${t.id}`,
        title: `Larger than usual: ${t.merchant}`,
        detail: `${formatINR(t.amount)}, when ${t.category_name} is typically about ${formatINR(typical)}`,
      });
    }
  }

  // "New" only means something when the whole month before is on record. Otherwise every
  // subscription looks new in the app's first weeks.
  const coveredFrom = `${shiftMonth(month, -1)}-05`;
  if (active.some((t) => istDateKey(t.occurred_at) <= coveredFrom)) {
    for (const t of recurringPayments(active.filter((x) => istMonthKey(x.occurred_at) <= month))) {
      const name = t.merchant.trim().toLowerCase();
      const isNew = !active.some(
        (o) => o.merchant.trim().toLowerCase() === name && istMonthKey(o.occurred_at) < month
      );
      if (isNew) {
        insights.push({
          id: `recurring-${t.id}`,
          title: `New recurring payment: ${t.merchant}`,
          detail: `${formatINR(t.amount)} in ${t.category_name}`,
        });
      }
    }
  }

  return insights;
}
