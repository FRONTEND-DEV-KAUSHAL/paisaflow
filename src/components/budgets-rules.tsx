"use client";

import * as React from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { CATEGORY_COLORS } from "@/lib/demo-data";
import type { Budget, MerchantRuleRow, TransactionClassification } from "@/types/database";

const CATEGORIES = Object.keys(CATEGORY_COLORS);
const NOT_SPENDING = ["Salary", "Freelance & Bonus", "Refund", "SIP & Investments", "Self Transfer", "Lent & Borrowed"];
const BUDGET_CATEGORIES = CATEGORIES.filter((c) => !NOT_SPENDING.includes(c));
const TYPES: TransactionClassification[] = ["expense", "income", "refund", "investment", "transfer"];

const selectClass =
  "flex h-9 w-full rounded-lg border border-input bg-card px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const labelClass = "mb-1 block text-xs font-medium text-muted-foreground";

interface Props {
  budgets: Budget[];
  rules: MerchantRuleRow[];
  onSaveBudget: (b: Omit<Budget, "id">) => Promise<boolean>;
  onDeleteBudget: (id: string) => void;
  onSaveRule: (r: Omit<MerchantRuleRow, "id">) => Promise<boolean>;
  onDeleteRule: (id: string) => void;
}

export function BudgetsRules(props: Props) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-2">
      <BudgetsCard {...props} />
      <RulesCard {...props} />
    </div>
  );
}

function BudgetsCard({ budgets, onSaveBudget, onDeleteBudget }: Props) {
  const [category, setCategory] = React.useState(BUDGET_CATEGORIES[0]);
  const [limit, setLimit] = React.useState("");
  const [alertAt, setAlertAt] = React.useState("80");
  const existing = budgets.find((b) => b.category_name === category);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await onSaveBudget({
      category_name: category,
      monthly_limit: Number(limit),
      alert_threshold_pct: Number(alertAt),
    });
    if (ok) setLimit("");
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Monthly Budgets</CardTitle>
        <CardDescription>You get an alert on the overview when spending nears a limit</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <form onSubmit={submit} className="grid grid-cols-2 items-end gap-3">
          <div className="col-span-2">
            <label htmlFor="budget-category" className={labelClass}>Category</label>
            <select
              id="budget-category"
              className={selectClass}
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              {BUDGET_CATEGORIES.map((c) => <option key={c}>{c}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="budget-limit" className={labelClass}>Monthly limit (₹)</label>
            <Input
              id="budget-limit" type="number" min="1" step="1" required placeholder="5000"
              value={limit} onChange={(e) => setLimit(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="budget-alert" className={labelClass}>Alert at (%)</label>
            <Input
              id="budget-alert" type="number" min="1" max="100" step="1" required
              value={alertAt} onChange={(e) => setAlertAt(e.target.value)}
            />
          </div>
          <Button type="submit" size="sm" className="col-span-2 justify-self-start">
            <Plus className="h-4 w-4" aria-hidden="true" />
            {existing ? "Update budget" : "Add budget"}
          </Button>
        </form>

        {budgets.length === 0 ? (
          <p className="text-sm text-muted-foreground">No budgets set yet.</p>
        ) : (
          <ul className="divide-y divide-light/[0.07]">
            {budgets.map((b) => (
              <li key={b.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                <button
                  type="button"
                  className="min-w-0 flex-1 text-left hover:underline"
                  title="Edit this budget"
                  onClick={() => {
                    setCategory(b.category_name);
                    setLimit(String(b.monthly_limit));
                    setAlertAt(String(b.alert_threshold_pct));
                  }}
                >
                  <span className="block truncate font-medium">{b.category_name}</span>
                  <span className="num text-xs text-muted-foreground">
                    ₹{Number(b.monthly_limit).toLocaleString("en-IN")} a month, alert at {b.alert_threshold_pct}%
                  </span>
                </button>
                <Button
                  size="icon" variant="ghost" className="h-9 w-9"
                  aria-label={`Delete the ${b.category_name} budget`}
                  onClick={() => onDeleteBudget(b.id)}
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function RulesCard({ rules, onSaveRule, onDeleteRule }: Props) {
  const [pattern, setPattern] = React.useState("");
  const [category, setCategory] = React.useState(CATEGORIES[0]);
  const [type, setType] = React.useState<TransactionClassification>("expense");
  const [recurring, setRecurring] = React.useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await onSaveRule({
      match_pattern: pattern.trim().toLowerCase(),
      assigned_category: category,
      assigned_classification: type,
      is_recurring: recurring,
    });
    if (ok) {
      setPattern("");
      setRecurring(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Merchant Rules</CardTitle>
        <CardDescription>
          Applied to new emails before the AI&apos;s category. You can also save one while editing a transaction
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <form onSubmit={submit} className="grid grid-cols-2 items-end gap-3">
          <div className="col-span-2">
            <label htmlFor="rule-pattern" className={labelClass}>Merchant name contains</label>
            <Input
              id="rule-pattern" required minLength={3} pattern=".*\S.*\S.*\S.*" placeholder="netflix"
              title="At least 3 characters"
              value={pattern} onChange={(e) => setPattern(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="rule-category" className={labelClass}>Category</label>
            <select
              id="rule-category" className={selectClass}
              value={category} onChange={(e) => setCategory(e.target.value)}
            >
              {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="rule-type" className={labelClass}>Type</label>
            <select
              id="rule-type" className={`${selectClass} capitalize`}
              value={type} onChange={(e) => setType(e.target.value as TransactionClassification)}
            >
              {TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
          <label className="col-span-2 flex items-center gap-2 text-sm">
            <input
              type="checkbox" className="h-4 w-4 accent-[var(--color-accent)]"
              checked={recurring} onChange={(e) => setRecurring(e.target.checked)}
            />
            Recurring payment
          </label>
          <Button type="submit" size="sm" className="col-span-2 justify-self-start">
            <Plus className="h-4 w-4" aria-hidden="true" />
            Save rule
          </Button>
        </form>

        {rules.length === 0 ? (
          <p className="text-sm text-muted-foreground">No rules yet.</p>
        ) : (
          <ul className="divide-y divide-light/[0.07]">
            {rules.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                <div className="min-w-0">
                  <div className="truncate font-medium">{r.match_pattern}</div>
                  <div className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                    <span>{r.assigned_category}</span>
                    <span className="capitalize">{r.assigned_classification}</span>
                    {r.is_recurring && <span>Recurring</span>}
                  </div>
                </div>
                <Button
                  size="icon" variant="ghost" className="h-9 w-9"
                  aria-label={`Delete the rule for ${r.match_pattern}`}
                  onClick={() => onDeleteRule(r.id)}
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
