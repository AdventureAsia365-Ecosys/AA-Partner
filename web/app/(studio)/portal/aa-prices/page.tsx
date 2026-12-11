"use client";
// web/app/(studio)/portal/aa-prices/page.tsx — AA-1189 D1: "AA prices for your agency" in the Content studio, read
// only, for every agency Adventure Asia has activated for B2B (the CRM add-on is not needed). Fed by the studio's route
// handler (app/api/studio/aa-prices -> CRM API /crm/v1/studio/aa-prices: CIS checks the studio membership, the read
// is audited, Booking prices the tenant only; lib/studio/aaPrices.ts). Owner and editors see the prices; AA-1395: a
// viewer too while the owner's "AA prices for every member" switch is on (on screen only: no Export CSV), else told to
// ask the owner; an agency AA has not activated is told so. USD only. The search box and the country filter
// narrow the rows; Export CSV saves exactly the rows shown, Print prints them (app/globals.css + studio.css print
// rules leave the shell and the controls out). The table is the CRM's (components/aaTariff/AaTariffView.tsx).
// Kit: PageHeader, Input, Select, Button, EmptyState, ErrorState, SkeletonBar, K; react-query key ["studio-aa-prices"].
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import {
  ApiError, apiGet, Button, downloadCsv, EmptyState, ErrorState, Input, K, PageHeader, sans, Select, SkeletonBar, useLang,
} from "@/app/_kit";
import { useStudioRole } from "@/app/_kit/local/studio/useShellData";
import { StudioLockNote } from "../_components/StudioRoleGate";
import { AaTariffTable } from "@/components/aaTariff/AaTariffView";
import { coverageText, tariffErrorKey, tariffNotes, type TariffView } from "@/lib/aaTariff";
import { formatDate } from "@/lib/dates";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import {
  priceCountries,
  pricesCsv,
  pricesFilename,
  STUDIO_AA_PRICES_API,
  studioPricesState,
  studioExportsPrices,
  studioSeesPrices,
  visiblePrices,
  type StudioPricesAnswer,
  type StudioPricesState,
} from "@/lib/studio/aaPrices";

const KEY = ["studio-aa-prices"] as const;
const small: React.CSSProperties = { margin: 0, fontSize: 12.5, color: K.muted };

function errorDetail(e: unknown): string {
  if (e instanceof ApiError) return e.code || e.detail || "error";
  return "api_unreachable";
}

function Prices({ view, lang, exports }: { view: TariffView; lang: Lang; exports: boolean }) {
  const tr = (key: string) => t(lang, key as MessageKey);
  const locale = lang === "vi" ? "vi-VN" : "en-GB";
  const [query, setQuery] = useState("");
  const [country, setCountry] = useState("");
  const countries = useMemo(() => priceCountries(view.items), [view.items]);
  const shown = useMemo(() => visiblePrices(view.items, query, country, lang), [view.items, query, country, lang]);
  const coverage = coverageText(view, lang);
  return (
    <>
      <p style={small} data-testid="studio-prices-meta">
        {fmt(tr("tariff.pricedOn"), { date: formatDate(view.priced_on, locale) })}
        {coverage ? ` · ${coverage}` : ""}
      </p>
      {view.truncated && (
        <p role="status" style={{ ...small, color: K.amberDeep }}>{tr("tariff.truncated")}</p>
      )}
      <div data-print="hide" data-testid="studio-prices-toolbar"
           style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <div style={{ flex: "1 1 220px", minWidth: 0, maxWidth: 360 }}>
          <Input size="sm" type="search" value={query} onChange={(e) => setQuery(e.target.value)}
                 placeholder={tr("tariff.search")} aria-label={tr("tariff.search")} data-testid="studio-prices-search" />
        </div>
        <Select size="sm" aria-label={tr("studioPrices.country")} value={country} data-testid="studio-prices-country"
                onChange={(e) => setCountry(e.target.value)}
                options={[{ value: "", label: tr("studioPrices.allCountries") }, ...countries.map((c) => ({ value: c, label: c }))]} />
        {exports && (
          <span data-testid="studio-prices-export">
            <Button type="button" size="sm" variant="secondary" disabled={!shown.length}
                    onClick={() => downloadCsv(pricesFilename(view.currency), pricesCsv(shown, view.currency, lang))}>
              {tr("studioPrices.export")}
            </Button>
          </span>
        )}
        <span data-testid="studio-prices-print">
          <Button type="button" size="sm" variant="ghost" onClick={() => window.print()}>{tr("tariff.print")}</Button>
        </span>
        <span style={small} data-testid="studio-prices-shown">
          {fmt(tr("studioPrices.shown"), { n: shown.length, m: view.items.length })}
        </span>
      </div>
      <AaTariffTable items={shown} lang={lang} locale={locale} searchable={false} tableId="studio-aa-prices" />
      <ul data-testid="studio-prices-notes" style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: K.muted, lineHeight: 1.6 }}>
        {tariffNotes(view, lang).map((note) => <li key={note}>{note}</li>)}
      </ul>
    </>
  );
}

function Notice({ state, lang, detail, onRetry }: {
  state: Exclude<StudioPricesState, "ok" | "loading">;
  lang: Lang;
  detail: string;
  onRetry: () => void;
}) {
  const tr = (key: string) => t(lang, key as MessageKey);
  // AA-1240: the studio's one "only … can" style (the kit lock note): AA prices are the owner's and editors' to see.
  if (state === "no_access") return <StudioLockNote need="see" testId="studio-prices-no-access" />;
  if (state === "prices_off") {
    return (
      <div data-testid="studio-prices-off">
        <EmptyState title={tr("studioPrices.pricesOff.title")} description={tr("studioPrices.pricesOff.body")} />
      </div>
    );
  }
  if (state === "not_linked") {
    return (
      <div data-testid="studio-prices-not-linked">
        <EmptyState title={tr("studioPrices.notLinked.title")} description={tr("studioPrices.notLinked.body")} />
      </div>
    );
  }
  return (
    <div data-testid="studio-prices-error" data-detail={detail}>
      <ErrorState message={tr(tariffErrorKey(detail))} onRetry={onRetry} />
    </div>
  );
}

function Body({ role, lang }: { role: string | null; lang: Lang }) {
  const answer = useQuery({
    queryKey: KEY,
    queryFn: () => apiGet<StudioPricesAnswer>(STUDIO_AA_PRICES_API),
    enabled: studioSeesPrices(role),
    retry: false,
    staleTime: 60_000,
  });
  const state = studioPricesState(role, answer);
  if (state === "loading") return <SkeletonBar h={240} r={12} />;
  if (state === "ok" && answer.data?.kind === "ok") return <Prices view={answer.data.view} lang={lang} exports={studioExportsPrices(role)} />;
  const notice = state === "ok" ? "error" : state;
  return <Notice state={notice} lang={lang} detail={errorDetail(answer.error)} onRetry={() => void answer.refetch()} />;
}

export default function StudioAaPricesPage() {
  const lang = useLang();
  const role = useStudioRole();
  return (
    // minmax(0, 1fr): the table's min width never stretches the page's grid (S254 lesson).
    <div data-testid="studio-aa-prices"
         style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 12, fontFamily: sans, maxWidth: 1200 }}>
      <PageHeader title={t(lang, "studioPrices.title")} description={t(lang, "studioPrices.subtitle")} />
      <p data-testid="studio-prices-indicative" style={{ margin: 0, fontSize: 13, color: K.ink, fontWeight: 600 }}>
        {t(lang, "tariff.indicative")}
      </p>
      <Body role={role} lang={lang} />
    </div>
  );
}
