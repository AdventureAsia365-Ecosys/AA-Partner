"use client";
// web/components/finance/AaAccountTables.tsx — AA-1334: the two lists of "My account with AA" (/aa-bookings) on the kit
// DataTable, cards on a phone with every cell wrapping (nothing wider than a 390 px screen). A cancelled booking says it
// is cancelled and whether AA invoiced it; only a live one can read "Not invoiced yet".
import type { ColumnDef } from "@tanstack/react-table";
import Link from "next/link";
import { Badge, DataTable, K, formatMoney, SPACE, TYPE } from "@/app/_kit";
import { formatDate, type DateLocale } from "@/lib/dates";
import { type AaBookingRow, aaCheck, type AaInvoiceRow } from "@/lib/finance";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import { moneyLang } from "@/lib/money";
import { tripHref } from "@/lib/tripTabs";

const words: React.CSSProperties = { display: "block", minWidth: 0, overflowWrap: "anywhere" };
const small: React.CSSProperties = { ...words, fontSize: TYPE.caption, color: K.muted };
const LINE_TONE: Record<string, "neutral" | "info" | "success" | "danger"> = { planning: "neutral", requested: "info", confirmed: "success", cancelled: "neutral" };
const INVOICE_TONE = { issued: "info", paid: "success", void: "neutral" } as const;

type Shared = { lang: Lang; locale: DateLocale };

export function AaBookingsTable({ bookings, lang, locale }: Shared & { bookings: AaBookingRow[] }) {
  const tr = (key: string) => t(lang, key as MessageKey);
  const money = (m: { amount: string; currency: string }) => formatMoney(m.amount, m.currency, moneyLang(locale));
  const columns: ColumnDef<AaBookingRow, unknown>[] = [
    {
      id: "trip",
      header: tr("aaBookings.col.trip"),
      accessorFn: (b) => b.trip_start_date ?? "",
      cell: ({ row: { original: b } }) => (
        <span style={words}>
          <Link href={tripHref(b.trip_id, "bookings")}>{b.trip_title}</Link>
          {b.trip_start_date && <span style={small}>{formatDate(b.trip_start_date, locale)}</span>}
        </span>
      ),
    },
    {
      id: "item",
      header: tr("aaBookings.col.item"),
      enableSorting: false,
      cell: ({ row: { original: b } }) => (
        <span style={words}>
          {b.title}
          {/* Short reference: the full id overflowed the 390 px card (S276 live check). */}
          {(b.booking_id ?? b.hold_id) && <span style={small}>{(b.booking_id ?? b.hold_id)?.slice(0, 8)}</span>}
        </span>
      ),
    },
    {
      id: "status",
      header: tr("aaBookings.col.status"),
      enableSorting: false,
      cell: ({ row: { original: b } }) => <Badge tone={LINE_TONE[b.status] ?? "neutral"}>{tr(`ledger.status.${b.status}`)}</Badge>,
    },
    {
      id: "quoted",
      header: tr("aaBookings.col.quoted"),
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row: { original: b } }) => (b.quoted_b2b ? money(b.quoted_b2b) : "—"),
    },
    {
      id: "invoiced",
      header: tr("aaBookings.col.invoiced"),
      enableSorting: false,
      cell: ({ row: { original: b } }) => {
        const check = aaCheck(b);
        return (
          <span data-testid="aa-booking-check" data-check={check.key} style={words}>
            {b.invoiced_b2b && <span style={words}>{money(b.invoiced_b2b)}</span>}
            <span style={{ ...small, color: check.warn ? K.amber : K.muted }}>{tr(check.key)}</span>
            {b.invoiced_b2b && b.booking_lines > 1 && b.booking_quoted_b2b && (
              <span style={small}>{fmt(tr("aaBookings.bookingQuoted"), { n: b.booking_lines, amount: money(b.booking_quoted_b2b) })}</span>
            )}
          </span>
        );
      },
    },
  ];
  return (
    <DataTable<AaBookingRow>
      data={bookings}
      columns={columns}
      tableId="crm-aa-bookings"
      getRowId={(b) => b.booking_line_id}
      searchable={false}
      columnPicker={false}
      caption={tr("aaBookings.bookings")}
      compact
      tableMinWidth={590}
      emptyTitle={tr("money.aa.noneInFilter")}
    />
  );
}

export function AaInvoicesTable({ invoices, lang, locale }: Shared & { invoices: AaInvoiceRow[] }) {
  const tr = (key: string) => t(lang, key as MessageKey);
  const columns: ColumnDef<AaInvoiceRow, unknown>[] = [
    {
      id: "number",
      header: tr("aaBookings.col.number"),
      accessorFn: (i) => i.issued_on,
      cell: ({ row: { original: i } }) => {
        const trips = [...new Map(i.bookings.flatMap((b) => b.lines.map((l) => [l.trip_id, l.trip_title] as const)))];
        return (
          <span data-testid="aa-invoice" style={words}>
            <strong>{i.number}</strong>
            <span style={small}>
              {tr(`aaBookings.kind.${i.invoice_kind}`)} · {fmt(tr("money.aa.issued"), { date: formatDate(i.issued_on, locale) })}
            </span>
            {trips.map(([id, title]) => (
              <span key={id} style={small}>
                <Link href={tripHref(id, "bookings")}>{title}</Link>
              </span>
            ))}
          </span>
        );
      },
    },
    {
      id: "status",
      header: tr("aaBookings.col.status"),
      enableSorting: false,
      cell: ({ row: { original: i } }) => (
        <span style={{ display: "flex", gap: SPACE.sm, flexWrap: "wrap" }}>
          <Badge tone={INVOICE_TONE[i.status]}>{tr(`aaBookings.status.${i.status}`)}</Badge>
          {i.overdue && <Badge tone="danger">{fmt(tr("aaBookings.overdueDays"), { days: i.overdue_days })}</Badge>}
        </span>
      ),
    },
    { id: "due", header: tr("aaBookings.col.due"), accessorFn: (i) => i.due_on, cell: ({ row: { original: i } }) => formatDate(i.due_on, locale) },
    {
      id: "total",
      header: tr("aaBookings.col.total"),
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row: { original: i } }) => formatMoney(i.b2b_total, i.currency, moneyLang(locale)),
    },
    {
      id: "balance",
      header: tr("aaBookings.col.balance"),
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row: { original: i } }) => <strong>{formatMoney(i.b2b_balance, i.currency, moneyLang(locale))}</strong>,
    },
  ];
  return (
    <DataTable<AaInvoiceRow>
      data={invoices}
      columns={columns}
      tableId="crm-aa-invoices"
      getRowId={(i) => i.number}
      searchable={false}
      columnPicker={false}
      caption={tr("aaBookings.invoices")}
      compact
      tableMinWidth={560}
      emptyTitle={tr("aaBookings.noInvoices")}
    />
  );
}
