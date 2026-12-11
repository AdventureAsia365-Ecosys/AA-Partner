// web/app/(crm)/aa-tariff/page.tsx — AA-1030: AA prices, the agency's own AA tariff (AA's B2B price for this agency per
// tour, season and number of travellers, with its tier or contract discount; GET /crm/v1/aa/tariff, live from AA). Owner and
// agent (/me permissions.aa_tariff_view; the API refuses the assistant too). Currency select, Download CSV (AA's file,
// through the BFF) and Print (app/globals.css print rules). Indicative: every AA price is provisional until AA confirms
// it with its suppliers (AA-1359).
// S270: the currency select offers USD plus the currencies AA has an approved FX rate for today (GET
// /crm/v1/aa/tariff/currencies, read first: the API caches it); a ?currency= that is not offered shows USD with a
// role=status notice, and a 422 aa_tariff_invalid says "pick another currency", never "AA cannot be reached".
// AA-1188: "Priced tours N of M", the notes under the table (twin share + single supplement, early booking,
// departures with their own price; AA-1356: no group-size note, AA tours are private, FIT) and "Booking conditions with AA" (GET
// /crm/v1/aa/terms) below the prices; the sidebar lists the page under Money (D10).
// AA-1395 (root ADR 0025 d8): the assistant reads the page too while the owner's "AA prices for every member" switch is
// on (/me permissions.aa_tariff_view); the API answers its prices as agency_* (mapped back by toTariffView) and the
// CSV download is owner and agent only (permissions.aa_tariff_download).
import { EmptyState, ErrorState, K } from "@/app/_kit";
import { AaTariffTable, AaTariffToolbar } from "@/components/aaTariff/AaTariffView";
import { AaTermsPanel } from "@/components/aaTariff/AaTermsPanel";
import { PageTitle } from "@/components/PageTitle";
import {
  coverageText,
  offeredCurrencies,
  downloadsAaTariff,
  pickCurrency,
  seesAaTariff,
  TARIFF_CURRENCIES_PATH,
  TARIFF_TIMEOUT_MS,
  tariffErrorKey,
  tariffNotes,
  type TariffCurrencies,
  type TariffView,
} from "@/lib/aaTariff";
import { AA_TERMS_PATH, type AaTerms } from "@/lib/aaTerms";
import { crmCall } from "@/lib/crmApi";
import { crmContext } from "@/lib/crmContext";
import { formatDate, type DateLocale } from "@/lib/dates";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import { serverContext } from "@/lib/serverContext";
import { toTariffView } from "@/lib/studio/aaPrices";

export const dynamic = "force-dynamic";

function tierLabel(code: string): string {
  return code ? code.charAt(0).toUpperCase() + code.slice(1).replace(/_/g, " ") : "";
}

/** The prices once AA answered (AA-1188: the coverage line and the notes under the table). */
function TariffBody({ view, lang, locale }: { view: TariffView; lang: Lang; locale: DateLocale }) {
  const tr = (key: string) => t(lang, key as MessageKey);
  const coverage = coverageText(view, lang);
  return (
    <>
      <p style={{ margin: 0, fontSize: 12.5, color: K.muted }} data-testid="tariff-meta">
        {fmt(tr("tariff.pricedOn"), { date: formatDate(view.priced_on, locale) })}
        {view.tier_code ? ` · ${fmt(tr("tariff.tier"), { tier: tierLabel(view.tier_code) })}` : ""}
        {coverage ? <span data-testid="tariff-coverage">{` · ${coverage}`}</span> : null}
      </p>
      {view.truncated && (
        <p role="status" style={{ margin: 0, fontSize: 12.5, color: K.amberDeep }} data-testid="tariff-truncated">
          {tr("tariff.truncated")}
        </p>
      )}
      <AaTariffTable items={view.items} lang={lang} locale={locale} />
      <ul data-testid="tariff-notes" style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: K.muted, lineHeight: 1.6 }}>
        {tariffNotes(view, lang).map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
    </>
  );
}

/** AA-1395: an assistant's answer carries the prices as agency_* (the owner's and agent's as b2b_*): one table shape;
 *  a refusal, or a body of another shape, is the error to show. */
function tariffShown(read: { ok: true; data: unknown } | { ok: false; detail: string }): { view: TariffView } | { detail: string } {
  if (!read.ok) return { detail: read.detail };
  const view = toTariffView(read.data);
  return view ? { view } : { detail: "booking_unavailable" };
}

export default async function AaTariffPage({ searchParams }: { searchParams: Promise<{ currency?: string | string[] }> }) {
  const ctx = await crmContext();
  if (ctx.apiDown) return null;
  const tr = (key: string) => t(ctx.lang, key as MessageKey);
  if (!seesAaTariff(ctx.me)) {
    return (
      <div data-testid="crm-section-forbidden">
        <PageTitle title={tr("tariff.title")} />
        <EmptyState title={tr("section.forbidden.title")} description={tr("section.forbidden.body")} />
      </div>
    );
  }
  const { session } = await serverContext();
  if (!session) return null;
  const offered = offeredCurrencies(await crmCall<TariffCurrencies>(ctx.cfg, session, "GET", TARIFF_CURRENCIES_PATH));
  const { currency, fellBack } = pickCurrency((await searchParams).currency, offered);
  const [view, terms] = await Promise.all([
    crmCall<unknown>(ctx.cfg, session, "GET", "aa/tariff", {
      query: new URLSearchParams({ currency }),
      timeoutMs: TARIFF_TIMEOUT_MS,
    }),
    crmCall<AaTerms>(ctx.cfg, session, "GET", AA_TERMS_PATH),
  ]);
  const shown = tariffShown(view);
  return (
    // minmax(0, 1fr): the table's min width never stretches the page's grid (S254 lesson).
    <div data-testid="crm-aa-tariff" style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 12, maxWidth: 1200 }}>
      <PageTitle title={tr("tariff.title")} subtitle={tr("tariff.subtitle")} />
      <p data-testid="tariff-indicative" style={{ margin: 0, fontSize: 13, color: K.ink, fontWeight: 600 }}>
        {tr("tariff.indicative")}
      </p>
      <AaTariffToolbar currency={currency} currencies={offered} lang={ctx.lang} download={downloadsAaTariff(ctx.me)} />
      {fellBack && (
        <p role="status" style={{ margin: 0, fontSize: 12.5, color: K.amberDeep }} data-testid="tariff-currency-fallback">
          {fmt(tr("tariff.currencyFallback"), { currency: fellBack })}
        </p>
      )}
      {"detail" in shown ? (
        <div data-testid="tariff-error" data-detail={shown.detail}>
          <ErrorState message={tr(tariffErrorKey(shown.detail))} />
        </div>
      ) : (
        <TariffBody view={shown.view} lang={ctx.lang} locale={ctx.locale} />
      )}
      <AaTermsPanel terms={terms.ok ? terms.data : null} lang={ctx.lang} />
    </div>
  );
}
