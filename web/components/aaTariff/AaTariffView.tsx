"use client";
// web/components/aaTariff/AaTariffView.tsx — AA-1030: the agency's AA prices (lib/aaTariff.ts). The toolbar (currency,
// Download CSV through the BFF with AA's own file name, Print; S270: the currencies AA prices in today, and a busy
// download names the seconds of the BFF's Retry-After) and the table on the kit DataTable (a card per row on a
// phone, every row on one page so Print prints them all; its search box narrows the rows, and Print then prints those,
// the box itself hidden by the print rules). The prices are AA's B2B price for this agency; the page and
// the API serve them to the owner and the agent only. AA-1188 (D5): the price per person is the twin share, with the
// single supplement, child and infant prices beside it; a band AA quotes on request reads "On request" (the computed
// amount kept as a guide); a row with a departure that has its own price says so under its dates.
import type { ColumnDef } from "@tanstack/react-table";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge, Button, DataTable, K, Select } from "@/app/_kit";
import {
  AA_TARIFF_PATH,
  discountText,
  isOnRequest,
  paxBand,
  seasonText,
  tariffFilename,
  tariffPath,
  type TariffItem,
} from "@/lib/aaTariff";
import { bffDownload } from "@/lib/bffClient";
import { formatDate, type DateLocale } from "@/lib/dates";
import { fmt, plural, t, type Lang, type MessageKey } from "@/lib/i18n";
import { formatAmount } from "@/lib/proposals";

/** The eleven columns' width: on a desktop narrower than this the table scrolls inside its own frame (never the page);
 * below 768 px the kit shows a card per row. */
export const TARIFF_TABLE_MIN_WIDTH = 980;

const small: React.CSSProperties = { display: "block", fontSize: 12, color: K.muted, overflowWrap: "anywhere" };

/** The download's error text: a busy agency read (429 aa_tariff_busy) with the BFF's Retry-After seconds when given. */
export function downloadErrorText(lang: Lang, detail: string, retryAfter?: number): string {
  if (detail !== "aa_tariff_busy") return t(lang, "tariff.downloadError");
  return retryAfter ? fmt(t(lang, "tariff.err.busyIn"), { seconds: retryAfter }) : t(lang, "tariff.err.busy");
}

export function AaTariffToolbar({ currency, currencies, lang }: { currency: string; currencies: readonly string[]; lang: Lang }) {
  const router = useRouter();
  const tr = (key: string) => t(lang, key as MessageKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function download() {
    setBusy(true);
    setError(null);
    try {
      const res = await bffDownload(tariffPath(currency, "csv"), { filename: tariffFilename(currency) });
      if (!res.ok && !res.redirecting) {
        // A read already running for the agency (429 aa_tariff_busy) says when to try again (its Retry-After).
        setError(downloadErrorText(lang, res.detail, res.retryAfter));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div data-testid="tariff-toolbar" data-print="hide" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
      <Select
        size="sm"
        aria-label={tr("tariff.currency")}
        value={currency}
        data-testid="tariff-currency"
        onChange={(e) => router.push(`${AA_TARIFF_PATH}?currency=${encodeURIComponent(e.target.value)}`)}
        options={currencies.map((c) => ({ value: c, label: c }))}
      />
      <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={download} testId="tariff-download">
        {busy ? tr("tariff.downloading") : tr("tariff.download")}
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => window.print()} testId="tariff-print">
        {tr("tariff.print")}
      </Button>
      {error && (
        <span role="alert" style={{ color: K.danger, fontSize: 12.5 }}>
          {error}
        </span>
      )}
    </div>
  );
}

/** AA-1189 D1: the Content studio's page filters the rows itself (its CSV is the rows it shows), so it turns the
 *  table's own search box off (`searchable={false}`) and names its own table id. */
export function AaTariffTable({
  items,
  lang,
  locale,
  searchable = true,
  tableId = "crm-aa-tariff",
}: {
  items: TariffItem[];
  lang: Lang;
  locale: DateLocale;
  searchable?: boolean;
  tableId?: string;
}) {
  const tr = (key: string) => t(lang, key as MessageKey);
  const money = (m: { amount: string; currency: string } | null | undefined) => (m ? formatAmount(m.amount, m.currency, locale) : "—");
  const amountOf = (m: { amount: string } | null | undefined) => Number(m?.amount ?? 0);
  const columns: ColumnDef<TariffItem, unknown>[] = [
    {
      id: "tour",
      header: tr("tariff.col.tour"),
      // Title then country: what the search box matches and the order of a sort by tour.
      accessorFn: (i) => [i.title ?? i.source_id, i.country].filter(Boolean).join(" "),
      cell: ({ row }) => (
        <span data-testid="tariff-row" style={{ display: "block", minWidth: 0, overflowWrap: "anywhere" }}>
          <strong>{row.original.title ?? row.original.source_id}</strong>
          {(row.original.country || row.original.duration_days) && (
            <span style={small}>
              {[row.original.country, row.original.duration_days ? plural(lang, "aa.add.days", row.original.duration_days) : null]
                .filter(Boolean)
                .join(" · ")}
            </span>
          )}
        </span>
      ),
    },
    {
      id: "season",
      header: tr("tariff.col.season"),
      accessorFn: (i) => seasonText(i.season, lang),
      cell: ({ row }) => seasonText(row.original.season, lang),
    },
    {
      id: "dates",
      header: tr("tariff.col.dates"),
      accessorFn: (i) => i.valid_from,
      cell: ({ row }) => (
        <span style={{ display: "block" }}>
          <span style={{ whiteSpace: "nowrap" }}>
            {fmt(tr("tariff.dates"), { from: formatDate(row.original.valid_from, locale), to: formatDate(row.original.valid_to, locale) })}
          </span>
          {row.original.departure_adjusted && (
            <span style={small} data-testid="tariff-departure-adjusted">
              {tr("tariff.departureAdjusted")}
            </span>
          )}
        </span>
      ),
    },
    { id: "pax", header: tr("tariff.col.pax"), accessorFn: (i) => i.pax_min, cell: ({ row }) => paxBand(row.original, lang) },
    {
      id: "perPerson",
      header: tr("tariff.col.perPersonTwin"),
      meta: { align: "right" },
      accessorFn: (i) => amountOf(i.b2b_price_per_person),
      // D5: a band AA quotes on request shows "On request"; the computed amount stays visible as a guide.
      cell: ({ row }) =>
        isOnRequest(row.original) ? (
          <span style={{ display: "inline-flex", flexDirection: "column", alignItems: "flex-end", gap: 2 }}>
            <span data-testid="tariff-on-request">
              <Badge tone="warning">{tr("tariff.onRequest")}</Badge>
            </span>
            {row.original.b2b_price_per_person && (
              <span style={small}>{fmt(tr("tariff.guide"), { amount: money(row.original.b2b_price_per_person) })}</span>
            )}
          </span>
        ) : (
          <strong data-testid="tariff-price">{money(row.original.b2b_price_per_person)}</strong>
        ),
    },
    {
      id: "single",
      header: tr("tariff.col.single"),
      meta: { align: "right" },
      accessorFn: (i) => amountOf(i.b2b_single_supplement_per_person),
      cell: ({ row }) => <span data-testid="tariff-single">{money(row.original.b2b_single_supplement_per_person)}</span>,
    },
    {
      id: "child",
      header: tr("tariff.col.child"),
      meta: { align: "right" },
      accessorFn: (i) => amountOf(i.b2b_child_price_per_person),
      cell: ({ row }) => <span data-testid="tariff-child">{money(row.original.b2b_child_price_per_person)}</span>,
    },
    {
      id: "infant",
      header: tr("tariff.col.infant"),
      meta: { align: "right" },
      accessorFn: (i) => amountOf(i.b2b_infant_price),
      cell: ({ row }) => <span data-testid="tariff-infant">{money(row.original.b2b_infant_price)}</span>,
    },
    {
      id: "discount",
      header: tr("tariff.col.discount"),
      meta: { align: "right" },
      accessorFn: (i) => Number(i.agency_discount_pct),
      cell: ({ row }) => discountText(row.original.agency_discount_pct),
    },
    {
      id: "rrp",
      header: tr("tariff.col.rrp"),
      meta: { align: "right" },
      enableSorting: false,
      cell: ({ row }) => money(row.original.rrp_per_person),
    },
  ];
  return (
    <div data-testid="tariff-table" data-print="sheet" style={{ minWidth: 0 }}>
      <DataTable<TariffItem>
        data={items}
        columns={columns}
        tableId={tableId}
        getRowId={(i) => `${i.source_id}:${i.valid_from}:${i.pax_min}`}
        searchable={searchable}
        searchPlaceholder={tr("tariff.search")}
        paginate={false}
        compact
        tableMinWidth={TARIFF_TABLE_MIN_WIDTH}
        emptyTitle={tr("tariff.empty.title")}
        emptyDescription={tr("tariff.empty.body")}
      />
    </div>
  );
}
