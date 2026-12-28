import { istDateKey } from "@/lib/time";
import type { Transaction } from "@/types/database";

function cell(value: unknown): string {
  let s = value == null ? "" : String(value);
  // Merchant names come from emails. A leading = + - @ would run as a formula in Excel.
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function transactionsToCsv(rows: Transaction[]): string {
  const header = [
    "Date", "Merchant", "Category", "Type", "Direction", "Amount", "Currency",
    "Mode", "Bank", "Account", "Reference", "Status", "Notes",
  ];
  const lines = rows.map((t) =>
    [
      istDateKey(t.occurred_at), t.merchant, t.category_name, t.classification, t.direction,
      Number(t.amount), t.currency, t.payment_mode, t.bank_name, t.account_last4,
      // Long digit-only references lose digits in Excel unless they are text.
      t.reference_number ? `Ref ${t.reference_number}` : "", t.review_status, t.notes,
    ]
      .map(cell)
      .join(",")
  );
  return [header.join(","), ...lines].join("\r\n");
}

export function downloadCsv(rows: Transaction[]) {
  // The BOM makes Excel read the file as UTF-8.
  const blob = new Blob(["\uFEFF", transactionsToCsv(rows)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `paisaflow-${istDateKey(new Date())}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
