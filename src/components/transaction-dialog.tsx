"use client";

import * as React from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CATEGORY_COLORS } from "@/lib/demo-data";
import { istDateKey } from "@/lib/time";
import { friendFields } from "@/lib/ledger/people";
import type { Person, Transaction } from "@/types/database";

const TransactionFormSchema = z.object({
  merchant: z.string().min(2, "Enter a merchant or title"),
  amount: z.coerce.number().positive("Amount must be greater than 0"),
  classification: z.enum(["expense", "income", "refund", "investment", "transfer"]),
  category_name: z.string().min(1, "Select a category"),
  payment_mode: z.string().min(1),
  occurred_at: z.string().min(1),
  notes: z.string().optional(),
  person_id: z.string().optional(),
});

type TransactionFormValues = z.infer<typeof TransactionFormSchema>;

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingTx?: Transaction | null;
  people?: Person[];
  onSave: (tx: Transaction, rememberMerchant: boolean) => void;
}

export function TransactionDialog({ open, onOpenChange, editingTx, people = [], onSave }: Props) {
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
    watch,
    setValue,
  } = useForm<TransactionFormValues>({
    resolver: zodResolver(TransactionFormSchema),
    defaultValues: {
      merchant: "",
      amount: 0,
      classification: "expense",
      category_name: "Food & Dining",
      payment_mode: "UPI",
      occurred_at: istDateKey(new Date()),
      notes: "",
    },
  });

  const [remember, setRemember] = React.useState(false);
  const merchant = watch("merchant");

  React.useEffect(() => {
    setRemember(false);
    if (editingTx) {
      reset({
        merchant: editingTx.merchant,
        amount: editingTx.amount,
        classification: editingTx.classification,
        category_name: editingTx.category_name,
        payment_mode: editingTx.payment_mode,
        occurred_at: istDateKey(editingTx.occurred_at),
        notes: editingTx.notes || "",
        person_id: editingTx.person_id || "",
      });
    } else {
      reset({
        merchant: "",
        amount: 0,
        classification: "expense",
        category_name: "Food & Dining",
        payment_mode: "Cash",
        occurred_at: istDateKey(new Date()),
        notes: "",
        person_id: "",
      });
    }
  }, [editingTx, open, reset]);

  const onSubmit = (values: TransactionFormValues) => {
    const inferred: Transaction["direction"] =
      values.classification === "income" || values.classification === "refund"
        ? "credit"
        : "debit";
    // A transfer can go either way, so keep what the bank said.
    const direction =
      editingTx && values.classification === "transfer" ? editingTx.direction : inferred;
    // Keep the original time unless the date itself was changed.
    const occurredAt =
      editingTx && istDateKey(editingTx.occurred_at) === values.occurred_at
        ? editingTx.occurred_at
        : new Date(`${values.occurred_at}T12:00:00+05:30`).toISOString();

    const saved: Transaction = {
      ...(editingTx || {
        id: `tx-manual-${Date.now()}`,
        user_id: "demo",
        currency: "INR",
        is_recurring: false,
        confidence_score: 1,
        bank_name: "Manual Entry",
      }),
      merchant: values.merchant,
      amount: values.amount,
      classification: values.classification,
      direction,
      category_name: values.category_name,
      payment_mode: values.payment_mode,
      occurred_at: occurredAt,
      review_status: "reviewed",
      notes: values.notes || null,
      // Only sent when used, so saving also works before migration 0002.
      ...(values.person_id || editingTx?.person_id ? { person_id: values.person_id || null } : {}),
    };
    onSave(saved, remember);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {editingTx ? "Review & Edit Transaction" : "Add Manual / Cash Transaction"}
          </DialogTitle>
          <DialogDescription>
            Validated with Zod and React Hook Form. Auto-synced bank transactions appear automatically.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2">
              <label className="mb-1 block text-xs font-medium text-muted-foreground">
                Merchant / Description
              </label>
              <Input placeholder="e.g. Chai & Snacks, Swiggy" {...register("merchant")} />
              {errors.merchant && (
                <p className="mt-1 text-xs text-error">{errors.merchant.message}</p>
              )}
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-muted-foreground">
                Amount (INR)
              </label>
              <Input type="number" step="0.01" {...register("amount")} />
              {errors.amount && (
                <p className="mt-1 text-xs text-error">{errors.amount.message}</p>
              )}
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-muted-foreground">
                Date
              </label>
              <Input type="date" {...register("occurred_at")} />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-muted-foreground">
                Classification
              </label>
              <select
                {...register("classification")}
                className="flex h-9 w-full rounded-lg border border-input bg-card px-3 text-sm"
              >
                <option value="expense">Expense</option>
                <option value="income">Income</option>
                <option value="refund">Refund</option>
                <option value="investment">Investment</option>
                <option value="transfer">Transfer</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-muted-foreground">
                Category
              </label>
              <select
                {...register("category_name")}
                className="flex h-9 w-full rounded-lg border border-input bg-card px-3 text-sm"
              >
                {Object.keys(CATEGORY_COLORS).map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            <div className="col-span-2">
              <label className="mb-1 block text-xs font-medium text-muted-foreground">
                Payment Mode
              </label>
              <select
                {...register("payment_mode")}
                className="flex h-9 w-full rounded-lg border border-input bg-card px-3 text-sm"
              >
                <option value="UPI">UPI</option>
                <option value="Credit Card">Credit Card</option>
                <option value="Debit Card">Debit Card</option>
                <option value="IMPS/NEFT">IMPS/NEFT</option>
                <option value="NetBanking">NetBanking</option>
                <option value="Auto-Debit">Auto-Debit</option>
                <option value="Cash">Cash</option>
                {editingTx?.payment_mode === "Adjustment" && <option value="Adjustment">Adjustment</option>}
              </select>
            </div>

            {people.length > 0 && (
              <div className="col-span-2">
                <label className="mb-1 block text-xs font-medium text-muted-foreground">
                  Friend (optional)
                </label>
                <select
                  {...register("person_id", {
                    onChange: (e) => {
                      const person = people.find((p) => p.id === e.target.value);
                      if (!person) return;
                      const fields = friendFields(
                        person.usual === "gift" ? "gift" : "loan",
                        editingTx?.direction ?? "debit"
                      );
                      setValue("classification", fields.classification);
                      setValue("category_name", fields.category_name);
                    },
                  })}
                  className="flex h-9 w-full rounded-lg border border-input bg-card px-3 text-sm"
                >
                  <option value="">Not a friend</option>
                  {people.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
                <p className="mt-1 text-xs text-muted-foreground">
                  Transfer means lent. Expense means given for good.
                </p>
              </div>
            )}

            <div className="col-span-2">
              <label className="mb-1 block text-xs font-medium text-muted-foreground">
                Notes (optional)
              </label>
              <Input placeholder="Split with friends, invoice #, etc." {...register("notes")} />
            </div>

            {(merchant ?? "").trim().length >= 3 && (
              <label className="col-span-2 flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-accent)]"
                  checked={remember}
                  onChange={(e) => setRemember(e.target.checked)}
                />
                <span>
                  Always use this category and type for {merchant.trim()}
                  <span className="block text-xs text-muted-foreground">
                    Also updates their other transactions you haven&apos;t reviewed
                  </span>
                </span>
              </label>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit">
              {editingTx ? "Save & Mark Reviewed" : "Add Transaction"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
