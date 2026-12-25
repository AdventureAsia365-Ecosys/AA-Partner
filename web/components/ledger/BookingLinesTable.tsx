"use client";
// web/components/ledger/BookingLinesTable.tsx — the A-11 Bookings list (AA-944, card CRM-16) on the kit DataTable
// (AA-1008, S6f: no raw <table> in page code). AA-1334: one group per trip, headed by the trip (a link to its Bookings
// tab), how many lines it shows and what they sell for; then one row a booking line: service day, item, supplier,
// confirmation number, status and sell. The rate and "who collects" columns are drawn only when a row has something to
// say there, and the money columns only when the API sent money (never to an assistant). Cards on a phone.
import type { ColumnDef } from "@tanstack/react-table";
import Link from "next/link";
import { Badge, DataTable, K, formatMoney, SPACE, TYPE } from "@/app/_kit";
import { formatDate, type DateLocale } from "@/lib/dates";
import { fmt, plural, t, type Lang, type MessageKey } from "@/lib/i18n";
import { fxReading, type Line, sellTotals } from "@/lib/ledger";
import { moneyLang } from "@/lib/money";
import { tripHref } from "@/lib/tripTabs";

const TONE = { planning: "neutral", requested: "info", confirmed: "success", cancelled: "danger" } as const;

/** The six columns' width: the content of a 900 px window beside the sidebar, so nothing is off to the right. */
export const BOOKING_LINES_MIN_WIDTH = 590;

const words: React.CSSProperties = { overflowWrap: "anywhere" };

function columnsOf(lines: Line[], lang: Lang, locale: DateLocale): ColumnDef<Line, unknown>[] {
  const tr = (key: string) => t(lang, key as MessageKey);
  const text = (id: string, header: string, value: (l: Line) => string): ColumnDef<Line, unknown> => ({
    id,
    header: tr(header),
    enableSorting: false,
    cell: ({ row }) => <span style={words}>{value(row.original)}</span>,
  });
  const columns: ColumnDef<Line, unknown>[] = [
    text("day", "ledger.col.day", (l) => (l.service_from ? formatDate(l.service_from, locale) : "—")),
    text("item", "ledger.col.item", (l) => l.title),
    text("supplier", "ledger.col.supplier", (l) => l.supplier_name ?? "—"),
    text("conf", "ledger.col.conf", (l) => l.confirmation_no ?? "—"),
    {
      id: "status",
      header: tr("ledger.col.status"),
      enableSorting: false,
      cell: ({ row }) => <Badge tone={TONE[row.original.status]}>{tr(`ledger.status.${row.original.status}`)}</Badge>,
    },
  ];
  if (lines.some((l) => l.money?.sell)) {
    columns.push({
      id: "sell",
      header: tr("ledger.col.sell"),
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => {
        const sell = row.original.money?.sell;
        return sell ? formatMoney(sell.amount, sell.currency, moneyLang(locale)) : "—";
      },
    });
  }
  if (lines.some((l) => fxReading(l.money?.sell))) columns.push(text("fx", "ledger.col.fx", (l) => fxReading(l.money?.sell) ?? "—"));
  if (lines.some((l) => l.collect !== "agency")) columns.push(text("collect", "ledger.col.collect", (l) => tr(`ledger.collect.${l.collect}`)));
  return columns;
}

export function BookingLinesTable({ lines, lang, locale }: { lines: Line[]; lang: Lang; locale: DateLocale }) {
  const tripHead = (tripId: string, rows: Line[]) => {
    const sells = sellTotals(rows);
    return (
      <span data-testid="bookings-trip" style={{ display: "flex", flexWrap: "wrap", gap: `${SPACE["2xs"]} ${SPACE.sm}`, alignItems: "baseline", minWidth: 0 }}>
        <Link href={tripHref(tripId, "bookings")} style={{ ...words, fontSize: TYPE.small }}>
          {rows[0]?.trip_title}
        </Link>
        <span style={{ color: K.muted, fontWeight: 400 }}>{plural(lang, "money.bookings.lines", rows.length)}</span>
        {sells.length > 0 && (
          <span style={{ color: K.muted, fontWeight: 400 }}>
            {fmt(t(lang, "money.bookings.sell"), { amounts: sells.map((x) => formatMoney(x.amount, x.currency, moneyLang(locale))).join(" · ") })}
          </span>
        )}
      </span>
    );
  };
  return (
    <div data-testid="bookings-lines" style={{ minWidth: 0 }}>
      <DataTable<Line>
        data={lines}
        columns={columnsOf(lines, lang, locale)}
        tableId="crm-bookings-lines"
        getRowId={(l) => l.booking_line_id}
        groupBy={(l) => l.trip_id}
        groupLabel={tripHead}
        searchable={false}
        columnPicker={false}
        caption={t(lang, "money.bookings.caption")}
        compact
        paginate={false}
        tableMinWidth={BOOKING_LINES_MIN_WIDTH}
        emptyTitle={t(lang, "ledger.empty")}
      />
    </div>
  );
}
