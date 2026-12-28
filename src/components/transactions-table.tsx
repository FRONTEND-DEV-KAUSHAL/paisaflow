"use client";

import * as React from "react";
import {
  useReactTable,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  getPaginationRowModel,
  flexRender,
  createColumnHelper,
  type SortingState,
} from "@tanstack/react-table";
import { ArrowUpDown, CheckCircle2, Download, EyeOff, Pencil, Repeat, Search, Undo2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CATEGORY_COLORS } from "@/lib/demo-data";
import { downloadCsv } from "@/lib/csv";
import { formatINR, formatShortDate } from "@/lib/utils";
import type { Transaction, TransactionClassification } from "@/types/database";

const columnHelper = createColumnHelper<Transaction>();

interface Props {
  data: Transaction[];
  onEdit: (tx: Transaction) => void;
  onApprove: (ids: string[]) => void;
  onIgnore: (id: string) => void;
}

const CLASSIFICATIONS: Array<{ label: string; value: "all" | TransactionClassification }> = [
  { label: "All", value: "all" },
  { label: "Expenses", value: "expense" },
  { label: "Income", value: "income" },
  { label: "Refunds", value: "refund" },
  { label: "Investments", value: "investment" },
  { label: "Transfers", value: "transfer" },
];

export function TransactionsTable({ data, onEdit, onApprove, onIgnore }: Props) {
  const [sorting, setSorting] = React.useState<SortingState>([
    { id: "occurred_at", desc: true },
  ]);
  const [globalFilter, setGlobalFilter] = React.useState("");
  const [classFilter, setClassFilter] = React.useState<"all" | TransactionClassification>("all");
  const [onlyNeedsReview, setOnlyNeedsReview] = React.useState(false);

  const [showIgnored, setShowIgnored] = React.useState(false);

  const filteredData = React.useMemo(() => {
    return data.filter((tx) => {
      if ((tx.review_status === "ignored") !== showIgnored) return false;
      if (classFilter !== "all" && tx.classification !== classFilter) return false;
      if (onlyNeedsReview && !showIgnored && tx.review_status !== "needs_review") return false;
      return true;
    });
  }, [data, classFilter, onlyNeedsReview, showIgnored]);

  const columns = React.useMemo(
    () => [
      columnHelper.accessor("occurred_at", {
        header: ({ column }) => (
          <button
            className="inline-flex items-center gap-1 font-medium hover:text-foreground"
            onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}
          >
            Date <ArrowUpDown className="h-3.5 w-3.5" />
          </button>
        ),
        cell: (info) => (
          <span className="whitespace-nowrap text-xs text-muted-foreground">
            {formatShortDate(info.getValue())}
          </span>
        ),
      }),
      columnHelper.accessor("merchant", {
        header: "Merchant & Source",
        cell: (info) => {
          const tx = info.row.original;
          return (
            <div className="min-w-[180px]">
              <div className="flex items-center gap-1.5 font-medium text-foreground">
                <span>{tx.merchant}</span>
                {tx.is_recurring && (
                  <Repeat className="h-3.5 w-3.5 text-muted-foreground" aria-label="Recurring" />
                )}
              </div>
              <div className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                <span>{tx.bank_name || "Manual"}</span>
                {tx.account_last4 && <span>XX{tx.account_last4}</span>}
                {tx.reference_number && <span>Ref {tx.reference_number.slice(-6)}</span>}
              </div>
            </div>
          );
        },
      }),
      columnHelper.accessor("category_name", {
        header: "Category",
        cell: (info) => {
          const cat = info.getValue();
          const color = CATEGORY_COLORS[cat] || "#94a3b8";
          return (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium">
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} />
              {cat}
            </span>
          );
        },
      }),
      columnHelper.accessor("classification", {
        header: "Type",
        cell: (info) => {
          const val = info.getValue();
          const variant =
            val === "income"
              ? "success"
              : val === "refund"
              ? "info"
              : val === "investment"
              ? "default"
              : val === "transfer"
              ? "secondary"
              : "outline";
          return (
            <Badge variant={variant} className="capitalize">
              {val}
            </Badge>
          );
        },
      }),
      columnHelper.accessor("payment_mode", {
        header: "Mode",
        cell: (info) => <span className="text-xs text-muted-foreground">{info.getValue()}</span>,
      }),
      columnHelper.accessor("amount", {
        header: ({ column }) => (
          <button
            className="inline-flex items-center gap-1 font-medium hover:text-foreground"
            onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}
          >
            Amount <ArrowUpDown className="h-3.5 w-3.5" />
          </button>
        ),
        cell: (info) => {
          const tx = info.row.original;
          const isCredit = tx.direction === "credit";
          return (
            <span
              className={`whitespace-nowrap font-semibold tabular-nums ${
                isCredit ? "text-signal" : "text-foreground"
              }`}
            >
              {isCredit ? "+" : "-"}
              {formatINR(tx.amount, tx.currency)}
            </span>
          );
        },
      }),
      columnHelper.accessor("review_status", {
        header: "Status",
        cell: (info) => {
          const status = info.getValue();
          if (status === "needs_review") {
            return <Badge variant="warning">Needs Review</Badge>;
          }
          if (status === "reviewed") {
            return <Badge variant="success">Reviewed</Badge>;
          }
          if (status === "ignored") {
            return <Badge variant="info">Ignored</Badge>;
          }
          return <Badge variant="secondary">Auto</Badge>;
        },
      }),
      columnHelper.display({
        id: "actions",
        header: "",
        cell: (info) => {
          const tx = info.row.original;
          return (
            <div className="flex items-center justify-end gap-1">
              {tx.review_status === "needs_review" && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-9 px-3 text-signal hover:bg-signal/10"
                  onClick={() => onApprove([tx.id])}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Approve
                </Button>
              )}
              {tx.review_status === "ignored" ? (
                <Button size="sm" variant="ghost" className="h-9 px-3" onClick={() => onApprove([tx.id])}>
                  <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Restore
                </Button>
              ) : (
                <>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-7 w-7"
                    aria-label={`Edit ${tx.merchant}`}
                    title="Edit"
                    onClick={() => onEdit(tx)}
                  >
                    <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-7 w-7 text-muted-foreground"
                    aria-label={`Ignore ${tx.merchant}`}
                    title="Ignore: leave out of all totals"
                    onClick={() => onIgnore(tx.id)}
                  >
                    <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </>
              )}
            </div>
          );
        },
      }),
    ],
    [onApprove, onEdit, onIgnore]
  );

  const table = useReactTable({
    data: filteredData,
    columns,
    state: { sorting, globalFilter },
    onSortingChange: setSorting,
    onGlobalFilterChange: setGlobalFilter,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    initialState: { pagination: { pageSize: 10 } },
  });

  const matching = table.getSortedRowModel().rows.map((r) => r.original);
  const toReview = matching.filter((t) => t.review_status === "needs_review");

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative max-w-sm flex-1">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search merchant, bank, UTR, category..."
            value={globalFilter ?? ""}
            onChange={(e) => setGlobalFilter(e.target.value)}
            className="pl-9"
          />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {CLASSIFICATIONS.map((c) => (
            <button
              key={c.value}
              onClick={() => setClassFilter(c.value)}
              className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                classFilter === c.value
                  ? "bg-primary text-primary-foreground"
                  : "bg-secondary text-muted-foreground hover:text-foreground"
              }`}
            >
              {c.label}
            </button>
          ))}
          <button
            onClick={() => setOnlyNeedsReview((v) => !v)}
            className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
              onlyNeedsReview
                ? "border-owed/40 bg-owed/10 text-owed"
                : "border-border bg-card text-muted-foreground hover:text-foreground"
            }`}
          >
            Needs Review
          </button>
          <button
            onClick={() => setShowIgnored((v) => !v)}
            aria-pressed={showIgnored}
            className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
              showIgnored
                ? "border-signal/40 bg-signal/10 text-signal"
                : "border-border bg-card text-muted-foreground hover:text-foreground"
            }`}
          >
            Ignored
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" disabled={!matching.length} onClick={() => downloadCsv(matching)}>
          <Download className="h-4 w-4" aria-hidden="true" />
          Export CSV ({matching.length})
        </Button>
        {onlyNeedsReview && toReview.length > 1 && (
          <Button size="sm" variant="outline" onClick={() => onApprove(toReview.map((t) => t.id))}>
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            Approve all {toReview.length}
          </Button>
        )}
      </div>

      <div className="overflow-x-auto rounded-xl border bg-card">
        <table className="w-full text-left text-sm">
          <thead className="border-b bg-muted/40 text-xs text-muted-foreground">
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id}>
                {hg.headers.map((header) => (
                  <th key={header.id} className="px-4 py-3 font-medium">
                    {header.isPlaceholder
                      ? null
                      : flexRender(header.column.columnDef.header, header.getContext())}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody className="divide-y">
            {table.getRowModel().rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="px-4 py-8 text-center text-sm text-muted-foreground">
                  No transactions match your filters.
                </td>
              </tr>
            ) : (
              table.getRowModel().rows.map((row) => (
                <tr key={row.id} className="hover:bg-muted/30">
                  {row.getVisibleCells().map((cell) => (
                    <td key={cell.id} className="px-4 py-3">
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>
          Showing {table.getRowModel().rows.length} of {filteredData.length} transactions
        </span>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => table.previousPage()}
            disabled={!table.getCanPreviousPage()}
          >
            Previous
          </Button>
          <span>
            Page {table.getState().pagination.pageIndex + 1} of {Math.max(1, table.getPageCount())}
          </span>
          <Button
            size="sm"
            variant="outline"
            onClick={() => table.nextPage()}
            disabled={!table.getCanNextPage()}
          >
            Next
          </Button>
        </div>
      </div>
    </div>
  );
}
