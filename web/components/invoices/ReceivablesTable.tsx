"use client";
// web/components/invoices/ReceivablesTable.tsx — the A-10 Payments list (card CRM-23) on the kit DataTable, and its
// status filter on the kit link tabs (AA-1237: Tabs variant="links"; AA-957 S262 round 3: the /commissions approach). Before, the list was a hand
// grid with a 640 px minimum that clipped "Amount due", Due and Status at 390 px, and the filter was four plain links
// with no visible active mark. Now a phone gets one card per invoice (the kit's phone card mode) and the active filter
// is the kit's marked tab, kept in view.
import type { ColumnDef } from "@tanstack/react-table";
import Link from "next/link";
import { Badge, DataTable, K, Tabs, formatMoney } from "@/app/_kit";
import { formatDate, formatInstant, type DateLocale } from "@/lib/dates";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import { claimNote, STATUS_TONE, type AgingBucket, type InvoiceStatus, type Receivable, type ReceivablesView } from "@/lib/invoices";
import { moneyLang } from "@/lib/money";
import { tripHref } from "@/lib/tripTabs";

/** The filters of /payments: unpaid (issued, not paid: the default), draft, paid, void. */
export const RECEIVABLE_FILTERS: readonly (InvoiceStatus | null)[] = [null, "draft", "paid", "void"];

export function receivablesHref(status: InvoiceStatus | null): string {
  return status ? `/payments?status=${status}` : "/payments";
}

/** Four columns plus the status: the content width of a 900 px window beside the sidebar (as A-12). */
export const RECEIVABLES_TABLE_MIN_WIDTH = 560;

const small: React.CSSProperties = { display: "block", fontSize: 12, color: K.muted, overflowWrap: "anywhere" };

export function bucketHref(key: string): string {
  return `/payments?bucket=${encodeURIComponent(key)}`;
}

/** "Not due yet", "1–30 days late", "Over 90 days late": the days of the bucket itself (a platform setting). */
export function bucketLabel(b: Pick<AgingBucket, "key" | "from_day" | "to_day">, lang: Lang): string {
  if (b.key === "not_due") return t(lang, "money.aging.not_due");
  return b.to_day === null
    ? fmt(t(lang, "money.aging.over"), { days: b.from_day - 1 })
    : fmt(t(lang, "money.aging.range"), { from: b.from_day, to: b.to_day });
}

/** AA-1334: all unpaid, one tab per aging bucket, then the other statuses, each with its count. An API without `aging`
 * leaves the status tabs of before. */
export function ReceivableFilters({
  status,
  bucket = null,
  aging = [],
  counts,
  lang,
}: {
  status: InvoiceStatus | null;
  bucket?: string | null;
  aging?: AgingBucket[];
  counts?: ReceivablesView["counts"];
  lang: Lang;
}) {
  const byStatus = (s: InvoiceStatus | null) => ({
    key: s ?? "unpaid",
    label: s ? t(lang, `invoice.status.${s}` as MessageKey) : t(lang, "receivables.unpaid"),
    href: receivablesHref(s),
    count: counts ? (counts[s ?? "unpaid"] ?? 0) : undefined,
  });
  const [unpaid, ...rest] = RECEIVABLE_FILTERS;
  return (
    <Tabs
      variant="links"
      testId="receivables-filters"
      ariaLabel={t(lang, "receivables.filter")}
      active={bucket ?? status ?? "unpaid"}
      tabs={[byStatus(unpaid), ...aging.map((b) => ({ key: b.key, label: bucketLabel(b, lang), href: bucketHref(b.key), count: b.count })), ...rest.map(byStatus)]}
    />
  );
}

export function ReceivablesTable({ invoices, lang, locale, timeZone }: { invoices: Receivable[]; lang: Lang; locale: DateLocale; timeZone: string }) {
  const tr = (key: string) => t(lang, key as MessageKey);
  const columns: ColumnDef<Receivable, unknown>[] = [
    {
      id: "number",
      header: tr("receivables.col.number"),
      accessorFn: (inv) => inv.number ?? "",
      cell: ({ row }) => (
        <span data-testid="receivable-row" data-overdue={row.original.overdue ? "true" : undefined} style={{ display: "block", minWidth: 0 }}>
          <strong>{row.original.number ?? tr("invoice.draftNumber")}</strong>
          <span style={small}>{tr(`invoice.kind.${row.original.kind}`)}</span>
        </span>
      ),
    },
    {
      id: "trip",
      header: tr("receivables.col.trip"),
      accessorFn: (inv) => inv.trip_title,
      cell: ({ row }) => (
        <Link href={tripHref(row.original.trip_id, "money")} style={{ overflowWrap: "break-word" }}>
          {row.original.trip_title}
        </Link>
      ),
    },
    {
      id: "amount",
      header: tr("receivables.col.amount"),
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => formatMoney(row.original.balance_amount ?? row.original.total_amount, row.original.currency, moneyLang(locale)),
    },
    {
      id: "due",
      header: tr("receivables.col.due"),
      accessorFn: (inv) => inv.due_on ?? "",
      cell: ({ row }) => (
        <span style={{ color: row.original.overdue ? K.danger : undefined }}>
          {row.original.due_on ? formatDate(row.original.due_on, locale) : "—"}
          {row.original.overdue && <span style={{ display: "block", fontSize: 12 }}>{tr("receivables.overdue")}</span>}
        </span>
      ),
    },
    {
      id: "status",
      header: tr("receivables.col.status"),
      enableSorting: false,
      cell: ({ row }) => {
        const inv = row.original;
        // AA-952 slice 4 (WF-9): "Client says paid; verify before <time>", a late deposit being re-held, ...
        const note = claimNote(inv);
        // The agency timezone with its label (S261 F2), as on the trip's Invoices card.
        const until = note ? formatInstant(note.vars.until, locale, timeZone) : "";
        const code = note && note.vars.code !== undefined ? tr(`invoice.rehold.${note.vars.code || "other"}`) : "";
        return (
          <span style={{ display: "grid", gap: 4, justifyItems: "start", minWidth: 0 }}>
            <Badge tone={STATUS_TONE[inv.status]}>{tr(`invoice.status.${inv.status}`)}</Badge>
            {note && (
              <span data-testid="receivable-claim-note" style={small}>
                {fmt(tr(note.key), { until, code })}
              </span>
            )}
          </span>
        );
      },
    },
  ];
  return (
    <div data-testid="receivables" style={{ minWidth: 0 }}>
      <DataTable<Receivable>
        data={invoices}
        columns={columns}
        tableId="crm-receivables"
        getRowId={(inv) => inv.invoice_id}
        searchable={false}
        columnPicker={false}
        caption={tr("money.aging.caption")}
        compact
        tableMinWidth={RECEIVABLES_TABLE_MIN_WIDTH}
        emptyTitle={tr("receivables.emptyFilter")}
      />
    </div>
  );
}
