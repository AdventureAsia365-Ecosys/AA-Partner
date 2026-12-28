// web/app/(crm)/bookings/page.tsx — A-11 Bookings (AA-944, card CRM-16; design v3 M6, R18): the agency's booking lines,
// a page of trips at a time (AA-1334, GET /bookings/by-trip): grouped by trip, trips still to run first, active lines by
// default, with a search and a counted status filter. Only confirmed lines count in the totals (base currency, frozen
// amounts); planning sell shows as pipeline value. Totals, cost and margin come only for owner and agent (the API
// decides) and cover every line, whatever the filter.
import { redirect } from "next/navigation";

import { EmptyState, ErrorState, K, KpiTile, formatMoney, SPACE, TYPE } from "@/app/_kit";
import { BookingFilters } from "@/components/ledger/BookingFilters";
import { BookingLinesTable } from "@/components/ledger/BookingLinesTable";
import { PageLinks } from "@/components/PageLinks";
import { PageTitle } from "@/components/PageTitle";
import { crmCall } from "@/lib/crmApi";
import { tabContext } from "@/lib/crmContext";
import { fmt, plural, t, type Lang, type MessageKey } from "@/lib/i18n";
import { LEDGER_FILTERS, type LedgerByTrip, type LedgerFilter, ledgerHref, type LedgerTotals } from "@/lib/ledger";
import { serverContext } from "@/lib/serverContext";
import { moneyLang } from "@/lib/money";
import type { DateLocale } from "@/lib/dates";

export const dynamic = "force-dynamic";

/** As long as the API reads (longer text is cut, never refused). */
const SEARCH_MAX = 120; // technical-constant: the max_length of the route's q

export default async function BookingsPage({ searchParams }: { searchParams: Promise<{ status?: string; q?: string; page?: string }> }) {
  const ctx = await tabContext("bookings"); // AA-1433: a hidden tab stops here
  if (ctx.apiDown) return null;
  const { session } = await serverContext();
  if (!session) return null;
  const params = await searchParams;
  const status: LedgerFilter = LEDGER_FILTERS.includes(params.status as LedgerFilter) ? (params.status as LedgerFilter) : "active";
  const q = typeof params.q === "string" ? params.q.trim().slice(0, SEARCH_MAX) : "";
  const page = typeof params.page === "string" && /^[1-9]\d{0,3}$/.test(params.page) ? Number(params.page) : 1;
  const query = new URLSearchParams({ status, page: String(page) });
  if (q) query.set("q", q);
  const view = await crmCall<LedgerByTrip>(ctx.cfg, session, "GET", "bookings/by-trip", { query });
  const tr = (key: string) => t(ctx.lang, key as MessageKey);
  if (!view.ok) return <ErrorState message={tr("error.api")} />;
  const { lines, totals, base_currency: base, counts, trips } = view.data;
  const pages = Math.max(1, Math.ceil(trips / view.data.page_size));
  // A saved link past the last page (trips were cancelled since) opens the last page, not "no line matches".
  if (page > pages) redirect(ledgerHref({ status, q, page: pages }));
  const filtered = q !== "" || counts.all > 0;
  return (
    <div data-testid="crm-bookings" style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: SPACE.lg, maxWidth: 1200 }}>
      <PageTitle title={tr("ledger.page.title")} subtitle={tr("money.bookings.subtitle")} />
      {totals && <Totals totals={totals} base={base} lang={ctx.lang} locale={ctx.locale} />}
      <BookingFilters counts={counts} lang={ctx.lang} />
      {lines.length === 0 ? (
        <div data-testid="bookings-empty">
          <EmptyState title={tr(filtered ? "money.bookings.noMatch" : "ledger.empty")} description={filtered ? tr("money.bookings.noMatchHint") : undefined} />
        </div>
      ) : (
        <>
          <p style={{ margin: 0, fontSize: TYPE.caption, color: K.muted }} data-testid="bookings-trip-count">
            {plural(ctx.lang, "money.bookings.trips", trips)}
          </p>
          <BookingLinesTable lines={lines} lang={ctx.lang} locale={ctx.locale} />
        </>
      )}
      <PageLinks
        page={page}
        pages={pages}
        href={(n) => ledgerHref({ status, q, page: n })}
        label={fmt(tr("money.bookings.page"), { page, pages })}
        prev={tr("money.prev")}
        next={tr("money.next")}
      />
      <a href="https://www.exchangerate-api.com" target="_blank" rel="noreferrer" style={{ fontSize: 11.5 }}>
        Rates By Exchange Rate API
      </a>
    </div>
  );
}

/** The base-currency totals (owner, agent): confirmed sell, cost, margin, cancellation cost when there is one, planning. */
function Totals({ totals, base, lang, locale }: { totals: LedgerTotals; base: string; lang: Lang; locale: DateLocale }) {
  const tr = (key: string) => t(lang, key as MessageKey);
  const money = (v: string | undefined) => formatMoney(v, base, moneyLang(locale));
  const tiles = [
    { key: "confirmedSell", value: totals.confirmed_sell_base },
    { key: "confirmedCost", value: totals.confirmed_cost_base },
    { key: "margin", value: totals.confirmed_margin_base, testId: "bookings-margin" },
    { key: "cancellationCost", value: Number(totals.cancellation_cost_base ?? 0) !== 0 ? totals.cancellation_cost_base : undefined, testId: "bookings-cancellation-cost" },
    { key: "pipeline", value: totals.pipeline_sell_base, hint: totals.pipeline_unconverted > 0 ? fmt(tr("ledger.totals.unconverted"), { n: totals.pipeline_unconverted }) : undefined },
  ].filter((x) => x.value !== undefined);
  return (
    <section data-testid="bookings-totals" aria-label={tr("ledger.totals")} style={{ display: "grid", gap: SPACE.sm, minWidth: 0 }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: SPACE.md }}>
        {tiles.map((x) => (
          <KpiTile key={x.key} size="sm" testId={x.testId} label={tr(`ledger.totals.${x.key}`)} value={money(x.value)} hint={x.hint} />
        ))}
      </div>
      {(totals.confirmed_other_base ?? 0) > 0 && (
        <p style={{ margin: 0, fontSize: TYPE.caption, color: K.muted }} data-testid="bookings-other-base">
          {fmt(tr("ledger.totals.otherBase"), { n: totals.confirmed_other_base ?? 0 })}
        </p>
      )}
    </section>
  );
}
