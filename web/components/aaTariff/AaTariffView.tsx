"use client";
// web/components/aaTariff/AaTariffView.tsx — AA-1030: the agency's AA prices (lib/aaTariff.ts). The toolbar (currency,
// Download CSV through the BFF with AA's own file name, Print; S270: the currencies AA prices in today, and a busy
// download names the seconds of the BFF's Retry-After) and the table on the kit DataTable (a card per row on a
// phone, every row on one page so Print prints them all; its search box narrows the rows, and Print then prints those,
// the box itself hidden by the print rules). The prices are AA's B2B price for this agency; the page and
// the API serve them to the owner and the agent only. AA-1188 (D5): the price per person is the twin share, with the
// single supplement, child and infant prices beside it; a band AA quotes on request reads "On request" (the computed
// amount kept as a guide); a row with a departure that has its own price says so under its dates. AA-1369 (contract
// 1.16): each tour says what its price includes under its title ("Includes 4 nights BB, 2 dinners") and "What's
// included" opens the detail (the boards, the meals, AA's included and not included lists) in a kit Drawer.
import type { ColumnDef } from "@tanstack/react-table";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge, Button, CurrencySelect, DataTable, Drawer, K, TEXT, TYPE, space, formatMoney } from "@/app/_kit";
import {
  AA_TARIFF_PATH,
  coverageText,
  discountText,
  hasIncludes,
  includesText,
  isOnRequest,
  paxBand,
  seasonText,
  tariffFilename,
  tariffOptionalColumns,
  tariffPath,
  validToText,
  type TariffIncludes,
  type TariffItem,
  type TariffView,
} from "@/lib/aaTariff";
import { priceOptionCode } from "@/lib/aa";
import { AaSimulatedPill } from "@/components/AaSimulatedPill";
import { bffDownload } from "@/lib/bffClient";
import { formatDate, type DateLocale } from "@/lib/dates";
import { fmt, plural, t, type Lang, type MessageKey } from "@/lib/i18n";
import { moneyLang } from "@/lib/money";

/** The columns' width: on a desktop narrower than this the table scrolls inside its own frame (never the page);
 * below 768 px the kit shows a card per row. */
export const TARIFF_TABLE_MIN_WIDTH = 980;
/** S299: the tour column never narrows below this (titles wrap by word, never letter by letter). */
export const TOUR_COLUMN_MIN_WIDTH = 200;

const small: React.CSSProperties = { display: "block", fontSize: 12, color: K.muted, overflowWrap: "break-word" };
const nowrap: React.CSSProperties = { whiteSpace: "nowrap" };

function tierLabel(code: string): string {
  return code ? code.charAt(0).toUpperCase() + code.slice(1).replace(/_/g, " ") : "";
}

/**
 * AA-1437 (step 10b, one AA price source): the line over the AA price table, the same on the CRM's AA prices page and
 * the Content studio's: the date AA priced on, the agency's tier when AA names one, and "Priced tours N of M"
 * (coverageText). Both pages read one Booking answer (the CRM API's one TariffReader: /crm/v1/aa/tariff and
 * /crm/v1/studio/aa-prices share its cache) and show it through this one component, so the count cannot be
 * formatted or picked differently on the two pages. `testId` keeps each page's own hook; the count is always
 * `aa-price-coverage`.
 */
export function AaPriceMeta({ view, lang, locale, testId }: {
  view: Pick<TariffView, "priced_on" | "tier_code" | "tours_priced" | "catalog_tours">;
  lang: Lang;
  locale: DateLocale;
  testId: string;
}) {
  const coverage = coverageText(view, lang);
  return (
    <p style={{ margin: 0, fontSize: TYPE.caption, color: K.muted }} data-testid={testId}>
      {fmt(t(lang, "tariff.pricedOn"), { date: formatDate(view.priced_on, locale) })}
      {view.tier_code ? ` · ${fmt(t(lang, "tariff.tier"), { tier: tierLabel(view.tier_code) })}` : ""}
      {coverage ? <span data-testid="aa-price-coverage">{` · ${coverage}`}</span> : null}
    </p>
  );
}

/** The download's error text: a busy agency read (429 aa_tariff_busy) with the BFF's Retry-After seconds when given. */
export function downloadErrorText(lang: Lang, detail: string, retryAfter?: number): string {
  if (detail !== "aa_tariff_busy") return t(lang, "tariff.downloadError");
  return retryAfter ? fmt(t(lang, "tariff.err.busyIn"), { seconds: retryAfter }) : t(lang, "tariff.err.busy");
}

export function AaTariffToolbar({ currency, currencies, lang, download: canDownload = true }: {
  currency: string; currencies: readonly string[]; lang: Lang;
  /** AA-1395: false for the assistant (AA prices on screen only; the CSV file is owner and agent). */
  download?: boolean;
}) {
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
      {/* AA-1219: the kit currency picker; `currencies` is the API's answer (enabled, with an FX rate today) */}
      <CurrencySelect
        size="sm"
        aria-label={tr("tariff.currency")}
        value={currency}
        enabled={currencies}
        data-testid="tariff-currency"
        onChange={(e) => router.push(`${AA_TARIFF_PATH}?currency=${encodeURIComponent(e.target.value)}`)}
      />
      {canDownload && (
        <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={download} testId="tariff-download">
          {busy ? tr("tariff.downloading") : tr("tariff.download")}
        </Button>
      )}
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
 *  table's own search box off (`searchable={false}`) and names its own table id.
 *  S299 (live check at 1440 px: the tour titles wrapped letter by letter in a ~40 px column and the table scrolled):
 *  the tour column keeps TOUR_COLUMN_MIN_WIDTH and wraps by word, the season sits under the dates (one column fewer),
 *  amounts never break, the headers are short (the full wording stays in the notes and the CSV), and a price column
 *  no row fills (no single supplement, child or infant price, no discount) is left out (`tariffOptionalColumns`). */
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
  const [detail, setDetail] = useState<TariffItem | null>(null);
  const money = (m: { amount: string; currency: string } | null | undefined) => (m ? formatMoney(m.amount, m.currency, moneyLang(locale)) : "—");
  const amountOf = (m: { amount: string } | null | undefined) => Number(m?.amount ?? 0);
  const amountCell = (testId: string, m: { amount: string; currency: string } | null | undefined) => (
    <span data-testid={testId} style={nowrap}>{money(m)}</span>
  );
  const optional = new Set(tariffOptionalColumns(items));
  const columns: ColumnDef<TariffItem, unknown>[] = [
    {
      id: "tour",
      header: tr("tariff.col.tour"),
      // Title then country: what the search box matches and the order of a sort by tour.
      accessorFn: (i) => [i.title ?? i.source_id, i.country].filter(Boolean).join(" "),
      cell: ({ row }) => (
        <span data-testid="tariff-row" style={{ display: "block", minWidth: TOUR_COLUMN_MIN_WIDTH, overflowWrap: "break-word" }}>
          <strong>{row.original.title ?? row.original.source_id}</strong>
          {(row.original.country || row.original.duration_days) && (
            <span style={small}>
              {[row.original.country, row.original.duration_days ? plural(lang, "aa.add.days", row.original.duration_days) : null]
                .filter(Boolean)
                .join(" · ")}
            </span>
          )}
          <AaSimulatedPill label={row.original.simulated_label} />
          {/* AA-1456: AA offers this agency more than one price for the tour: one row set per option, by its code */}
          {row.original.price_option_ref && (
            <span style={small} data-testid="tariff-price-option">
              {fmt(tr("aa.option.label"), { code: priceOptionCode(row.original.price_option_ref) })}
            </span>
          )}
          <IncludesLine item={row.original} lang={lang} onOpen={() => setDetail(row.original)} />
        </span>
      ),
    },
    {
      id: "dates",
      header: tr("tariff.th.dates"),
      // The start date first (a sort by dates), then the season words (what the search box matches).
      accessorFn: (i) => `${i.valid_from} ${i.season ? seasonText(i.season, lang) : ""}`.trim(),
      cell: ({ row }) => (
        <span style={{ display: "block" }}>
          <span style={nowrap}>
            {fmt(tr("tariff.dates"), { from: formatDate(row.original.valid_from, locale), to: validToText(row.original.valid_to, lang, (d) => formatDate(d, locale)) })}
          </span>
          {row.original.season && (
            <span style={small} data-testid="tariff-season">
              {seasonText(row.original.season, lang)}
            </span>
          )}
          {row.original.departure_adjusted && (
            <span style={small} data-testid="tariff-departure-adjusted">
              {tr("tariff.departureAdjusted")}
            </span>
          )}
        </span>
      ),
    },
    {
      id: "pax",
      header: tr("tariff.col.pax"),
      accessorFn: (i) => i.pax_min,
      cell: ({ row }) => <span style={nowrap}>{paxBand(row.original, lang)}</span>,
    },
    {
      id: "perPerson",
      header: tr("tariff.th.perPerson"),
      meta: { align: "right" },
      accessorFn: (i) => amountOf(i.b2b_price_per_person),
      // D5: a band AA quotes on request shows "On request"; the computed amount stays visible as a guide.
      cell: ({ row }) =>
        isOnRequest(row.original) ? (
          <span style={{ display: "inline-flex", flexDirection: "column", alignItems: "flex-end", gap: 2 }}>
            <span data-testid="tariff-on-request" style={nowrap}>
              <Badge tone="warning">{tr("tariff.onRequest")}</Badge>
            </span>
            {row.original.b2b_price_per_person && (
              <span style={{ ...small, whiteSpace: "nowrap" }}>
                {fmt(tr("tariff.guide"), { amount: money(row.original.b2b_price_per_person) })}
              </span>
            )}
          </span>
        ) : (
          <strong data-testid="tariff-price" style={nowrap}>{money(row.original.b2b_price_per_person)}</strong>
        ),
    },
    ...(optional.has("single")
      ? [{
          id: "single",
          header: tr("tariff.th.single"),
          meta: { align: "right" },
          accessorFn: (i: TariffItem) => amountOf(i.b2b_single_supplement_per_person),
          cell: ({ row }: { row: { original: TariffItem } }) => amountCell("tariff-single", row.original.b2b_single_supplement_per_person),
        } as ColumnDef<TariffItem, unknown>]
      : []),
    ...(optional.has("child")
      ? [{
          id: "child",
          header: tr("tariff.col.child"),
          meta: { align: "right" },
          accessorFn: (i: TariffItem) => amountOf(i.b2b_child_price_per_person),
          cell: ({ row }: { row: { original: TariffItem } }) => amountCell("tariff-child", row.original.b2b_child_price_per_person),
        } as ColumnDef<TariffItem, unknown>]
      : []),
    ...(optional.has("infant")
      ? [{
          id: "infant",
          header: tr("tariff.col.infant"),
          meta: { align: "right" },
          accessorFn: (i: TariffItem) => amountOf(i.b2b_infant_price),
          cell: ({ row }: { row: { original: TariffItem } }) => amountCell("tariff-infant", row.original.b2b_infant_price),
        } as ColumnDef<TariffItem, unknown>]
      : []),
    ...(optional.has("discount")
      ? [{
          id: "discount",
          header: tr("tariff.th.discount"),
          meta: { align: "right" },
          accessorFn: (i: TariffItem) => Number(i.agency_discount_pct),
          cell: ({ row }: { row: { original: TariffItem } }) => <span style={nowrap}>{discountText(row.original.agency_discount_pct)}</span>,
        } as ColumnDef<TariffItem, unknown>]
      : []),
    {
      id: "rrp",
      header: tr("tariff.th.rrp"),
      meta: { align: "right" },
      enableSorting: false,
      cell: ({ row }) => amountCell("tariff-rrp", row.original.rrp_per_person),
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
      {detail && hasIncludes(detail.includes) && (
        <IncludesDrawer item={detail} includes={detail.includes} lang={lang} onClose={() => setDetail(null)} />
      )}
    </div>
  );
}

/** AA-1369: "Includes 4 nights BB, 2 dinners" under the tour, and the "What's included" button (nothing from an older
 *  AA without the block). */
function IncludesLine({ item, lang, onOpen }: { item: TariffItem; lang: Lang; onOpen: () => void }) {
  if (!hasIncludes(item.includes)) return null;
  const text = includesText(item.includes, lang);
  return (
    <span style={{ ...small, marginTop: space(0.5) }}>
      {text && (
        <span data-testid="tariff-includes" style={{ display: "block", color: K.ink }}>
          {t(lang, "tariff.incl.label")}: {text}
        </span>
      )}
      <span data-print="hide">
        <Button type="button" size="sm" variant="ghost" onClick={onOpen} testId="tariff-includes-open">
          {t(lang, "tariff.incl.details")}
        </Button>
      </span>
    </span>
  );
}

const listStyle: React.CSSProperties = { margin: 0, marginTop: space(1), paddingLeft: space(4), display: "flex", flexDirection: "column", gap: space(0.5) };
const headStyle: React.CSSProperties = { ...TEXT.small, margin: 0, marginTop: space(4), fontWeight: 600, color: K.ink };

/** AA-1369: the detail of one tour's price: the hotel nights per board and the meal services that price it, then AA's
 *  included and not included lists (as AA's tour description words them). */
function IncludesDrawer({ item, includes, lang, onClose }: { item: TariffItem; includes: TariffIncludes; lang: Lang; onClose: () => void }) {
  const tr = (key: string) => t(lang, key as MessageKey);
  const meals = includesText({ ...includes, hotel_nights: [] }, lang);
  return (
    <Drawer open onClose={onClose} title={tr("tariff.incl.title")} testId="tariff-includes-drawer" width={460}>
      <div style={{ ...TEXT.body, color: K.body, overflowWrap: "break-word" }}>
        <strong style={{ display: "block", color: K.ink }}>{item.title ?? item.source_id}</strong>
        <AaSimulatedPill label={item.simulated_label} />
        <p style={headStyle}>{tr("tariff.incl.priced")}</p>
        {includes.source === "none" ? (
          <p style={{ margin: 0, marginTop: space(1) }}>{tr("tariff.incl.none")}</p>
        ) : (
          <ul style={listStyle} data-testid="tariff-includes-priced">
            {includes.hotel_nights.map((h) => (
              <li key={h.meal_plan}>
                {plural(lang, "tariff.incl.nights", h.nights, { board: h.meal_plan })} · {tr(`tariff.incl.board.${h.meal_plan}`)}
              </li>
            ))}
            {meals && <li>{meals}</li>}
          </ul>
        )}
        {includes.inclusions.length > 0 && (
          <>
            <p style={headStyle}>{tr("tariff.incl.included")}</p>
            <ul style={listStyle} data-testid="tariff-includes-cis">
              {includes.inclusions.map((line, i) => (
                <li key={`in-${i}`}>{line}</li>
              ))}
            </ul>
          </>
        )}
        {includes.exclusions.length > 0 && (
          <>
            <p style={headStyle}>{tr("tariff.incl.excluded")}</p>
            <ul style={listStyle} data-testid="tariff-excludes-cis">
              {includes.exclusions.map((line, i) => (
                <li key={`ex-${i}`}>{line}</li>
              ))}
            </ul>
          </>
        )}
      </div>
    </Drawer>
  );
}
