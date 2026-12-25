"use client";
// web/components/clients/ClientsTable.tsx — the client directory (A-06) on the kit DataTable (AA-1337): a table on a
// desktop, a card per client on a phone. Names only, as the API returns them: no e-mail, phone or digit of one.
// The table has no search box (the exact search is the sealed form above it) and no pager (the page's links are the
// pages). Its sort works on the rows it holds, so it is offered only when they are the whole list; it never asks the
// server, so it writes no audit event. Names are plain links: a router Link would prefetch client records.
import type { ColumnDef } from "@tanstack/react-table";
import { Badge, DataTable, K, SPACE } from "@/app/_kit";
import { leadSourceLabel, tripsCount, type ClientRow } from "@/lib/clients";
import { formatDate, type DateLocale } from "@/lib/dates";
import { type Lang, t } from "@/lib/i18n";
import { tagLabel } from "@/lib/tags";

function contactText(c: ClientRow, lang: Lang): string {
  const on = [c.has_email ? t(lang, "clients.hasEmail") : null, c.has_phone ? t(lang, "clients.hasPhone") : null].filter(Boolean);
  return on.join(" · ") || t(lang, "clients.noContact");
}

function RowTags({ row, lang }: { row: ClientRow; lang: Lang }) {
  if (!row.tags?.length) return <span>—</span>;
  return (
    <span data-testid="client-row-tags" style={{ display: "flex", flexWrap: "wrap", gap: SPACE.xs }}>
      {row.tags.map((x) => (
        <Badge key={x.code} tone={x.tone} dot={false}>
          {tagLabel(lang, x)}
        </Badge>
      ))}
    </span>
  );
}

function columnsOf(lang: Lang, locale: DateLocale, sortable: boolean): ColumnDef<ClientRow, unknown>[] {
  const columns: ColumnDef<ClientRow, unknown>[] = [
    {
      id: "name",
      header: t(lang, "clients.colName"),
      accessorFn: (c) => c.display_name,
      cell: ({ row }) => (
        <a href={`/clients/${row.original.traveler_id}`} style={{ color: K.ink, fontWeight: 500, overflowWrap: "anywhere" }}>
          {row.original.display_name}
        </a>
      ),
    },
    { id: "contact", header: t(lang, "clients.colContact"), accessorFn: (c) => contactText(c, lang) },
    { id: "trips", header: t(lang, "clients.colTrips"), accessorFn: (c) => c.trips, cell: ({ row }) => tripsCount(lang, row.original.trips) },
    { id: "source", header: t(lang, "clients.colSource"), accessorFn: (c) => (c.lead_source ? leadSourceLabel(lang, c.lead_source) : "—") },
    { id: "tags", header: t(lang, "clients.colTags"), enableSorting: false, cell: ({ row }) => <RowTags row={row.original} lang={lang} /> },
    { id: "added", header: t(lang, "clients.colAdded"), accessorFn: (c) => c.created_at, cell: ({ row }) => formatDate(row.original.created_at, locale, { year: true }) },
  ];
  return sortable ? columns : columns.map((c) => ({ ...c, enableSorting: false }));
}

/** `whole`: the rows are the whole list (one page), so sorting them here tells the truth. */
export function ClientsTable({ clients, whole, lang, locale }: { clients: ClientRow[]; whole: boolean; lang: Lang; locale: DateLocale }) {
  return (
    <div data-testid="client-list" style={{ minWidth: 0 }}>
      <DataTable<ClientRow>
        tableId="crm-clients"
        data={clients}
        columns={columnsOf(lang, locale, whole)}
        getRowId={(c) => c.traveler_id}
        rowTestId={() => "client-row"}
        searchable={false}
        paginate={false}
        columnPicker={false}
        caption={t(lang, "clients.caption")}
        tableMinWidth={640}
      />
    </div>
  );
}
