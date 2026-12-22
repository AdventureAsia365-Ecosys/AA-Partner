// web/components/home/WhatYouSell.tsx — AA-1395 (root ADR 0025 d8, ADR 0019 d7): "What you sell" on Home, for every
// agency member: AA's tours with AA's price to the agency ("from" per person, twin share) and AA's suggested retail
// price, read only. Server component, streamed (app/(crm)/page.tsx wraps it in Suspense: the tariff waits on AA).
//
// - A member who reads AA prices (/me permissions.aa_tariff_view: owner and agent always, the assistant while the
//   owner's "AA prices for every member" switch is on) gets GET /crm/v1/aa/tariff (USD; the API audits each read and
//   answers the assistant's prices as agency_*, mapped back by lib/studio/aaPrices.ts toTariffView).
// - Otherwise (the switch is off), or when AA cannot be reached, the catalogue's tours (GET /crm/v1/aa/catalog,
//   every role) without a price, and the reason in one line.
// Never the agency's margin or commission: the tariff carries none, and the API strips any margin key for the
// assistant.
import Link from "next/link";
import { Badge, formatMoney, K, SPACE, TYPE } from "@/app/_kit";
import { countryName } from "@/app/_kit/core/country";
import { AaSimulatedPill } from "@/components/AaSimulatedPill";
import { Panel } from "@/components/PageTitle";
import type { CatalogTour } from "@/lib/aa";
import { sellState, SELL_LIMIT, type SellState, type SellTour } from "@/lib/agencyToday";
import { AA_TARIFF_PATH, seesAaTariff, TARIFF_TIMEOUT_MS, type TariffView } from "@/lib/aaTariff";
import type { WebConfig } from "@/lib/config";
import { crmCall, type Me } from "@/lib/crmApi";
import type { DateLocale } from "@/lib/dates";
import { fmt, t, type Lang } from "@/lib/i18n";
import { moneyLang } from "@/lib/money";
import type { Session } from "@/lib/session";
import { toTariffView } from "@/lib/studio/aaPrices";

export const SELL_CURRENCY = "USD";

async function readTariff(cfg: WebConfig, session: Session): Promise<TariffView | null> {
  const res = await crmCall<unknown>(cfg, session, "GET", "aa/tariff", {
    query: new URLSearchParams({ currency: SELL_CURRENCY }),
    timeoutMs: TARIFF_TIMEOUT_MS,
  });
  return res.ok ? toTariffView(res.data) : null;
}

async function readCatalog(cfg: WebConfig, session: Session): Promise<CatalogTour[] | null> {
  const res = await crmCall<{ tours: CatalogTour[] }>(cfg, session, "GET", "aa/catalog", {
    query: new URLSearchParams({ limit: String(SELL_LIMIT) }),
  });
  return res.ok && Array.isArray(res.data.tours) ? res.data.tours : null;
}

function place(country: string | null, lang: Lang): string | null {
  if (!country) return null;
  return /^[A-Z]{2}$/.test(country) ? countryName(country, lang) : country;
}

function TourRow({ tour, lang, locale }: { tour: SellTour; lang: Lang; locale: DateLocale }) {
  const money = (m: { amount: string; currency: string }) => formatMoney(m.amount, m.currency, moneyLang(locale));
  const where = [place(tour.country, lang), tour.days ? fmt(t(lang, "sell.days"), { n: tour.days }) : null].filter(Boolean).join(" · ");
  return (
    <li
      data-testid="sell-tour"
      style={{
        display: "flex", flexWrap: "wrap", gap: `${SPACE.xs} ${SPACE.md}`, alignItems: "baseline", justifyContent: "space-between",
        padding: `${SPACE.md} 0`, borderTop: `1px solid ${K.line}`, minWidth: 0,
      }}
    >
      <span style={{ display: "grid", gap: SPACE["2xs"], minWidth: 0, flex: "1 1 220px" }}>
        <span style={{ fontSize: TYPE.body, fontWeight: 600, color: K.ink, overflowWrap: "anywhere" }}>{tour.title}</span>
        {where && <span style={{ fontSize: TYPE.caption, color: K.muted }}>{where}</span>}
      </span>
      <span style={{ display: "grid", gap: SPACE["2xs"], justifyItems: "end", textAlign: "right", flex: "0 1 auto" }}>
        {tour.from && (
          <strong data-testid="sell-price" style={{ fontSize: TYPE.small, color: K.ink, fontVariantNumeric: "tabular-nums" }}>
            {fmt(t(lang, "sell.from"), { amount: money(tour.from) })}
          </strong>
        )}
        {tour.rrp && (
          <span data-testid="sell-rrp" style={{ fontSize: TYPE.caption, color: K.muted, fontVariantNumeric: "tabular-nums" }}>
            {fmt(t(lang, "sell.rrp"), { amount: money(tour.rrp) })}
          </span>
        )}
        <AaSimulatedPill label={tour.simulatedLabel} />
        {tour.onRequest && <Badge tone="warning">{t(lang, "sell.onRequest")}</Badge>}
      </span>
    </li>
  );
}

/** What the member sees: AA prices when they read them and AA answered, else the catalogue's tours (and why). */
async function readSell(cfg: WebConfig, session: Session, me: Me): Promise<SellState> {
  const seesPrices = seesAaTariff(me);
  const tariff = seesPrices ? await readTariff(cfg, session) : null;
  const catalog = seesPrices && tariff ? null : await readCatalog(cfg, session);
  return sellState({ seesPrices, tariff: tariff?.items ?? null, catalog });
}

function SellList({ state, lang, locale }: { state: SellState; lang: Lang; locale: DateLocale }) {
  if (state.kind === "error") {
    return <p data-testid="sell-error" style={{ margin: 0, fontSize: TYPE.small, color: K.danger }}>{t(lang, "sell.error")}</p>;
  }
  if (state.tours.length === 0) {
    return <p data-testid="sell-none" style={{ margin: 0, fontSize: TYPE.small, color: K.muted }}>{t(lang, "sell.none")}</p>;
  }
  return (
    <ul style={{ listStyle: "none", margin: 0, padding: 0 }} data-testid="sell-tours">
      {state.tours.map((tour) => <TourRow key={tour.sourceId} tour={tour} lang={lang} locale={locale} />)}
    </ul>
  );
}

function SellFooter({ lang }: { lang: Lang }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: SPACE.md, alignItems: "baseline", justifyContent: "space-between" }}>
      <span style={{ fontSize: TYPE.caption, color: K.muted }}>{t(lang, "sell.indicative")}</span>
      <Link href={AA_TARIFF_PATH} data-testid="sell-all-prices" style={{ fontSize: TYPE.small, fontWeight: 600, color: K.accentDeep }}>
        {t(lang, "sell.allPrices")} →
      </Link>
    </div>
  );
}

export async function WhatYouSell({ cfg, session, me, lang, locale }: {
  cfg: WebConfig; session: Session; me: Me; lang: Lang; locale: DateLocale;
}) {
  const state = await readSell(cfg, session, me);
  const why = state.kind === "tours" ? state.why : null;
  return (
    <div id="what-you-sell" style={{ scrollMarginTop: 72, minWidth: 0 }}>
      <Panel title={t(lang, "sell.title")} testId="what-you-sell">
        <div data-testid="what-you-sell-body" data-state={why ?? state.kind} style={{ display: "grid", gap: SPACE.sm }}>
          <p style={{ margin: 0, fontSize: TYPE.small, color: K.muted }}>
            {t(lang, state.kind === "prices" ? "sell.subtitle" : "sell.subtitleNoPrices")}
          </p>
          {why && (
            <p role="status" data-testid={`sell-${why}`} style={{ margin: 0, fontSize: TYPE.caption, color: K.amberDeep }}>
              {t(lang, why === "prices_off" ? "sell.pricesOff" : "sell.pricesUnavailable")}
            </p>
          )}
          <SellList state={state} lang={lang} locale={locale} />
          {state.kind === "prices" && <SellFooter lang={lang} />}
        </div>
      </Panel>
    </div>
  );
}

/** The Suspense fallback while AA answers. */
export function WhatYouSellLoading({ lang }: { lang: Lang }) {
  return (
    <Panel title={t(lang, "sell.title")} testId="what-you-sell-loading">
      <p role="status" style={{ margin: 0, fontSize: TYPE.small, color: K.muted }}>{t(lang, "sell.loading")}</p>
    </Panel>
  );
}
