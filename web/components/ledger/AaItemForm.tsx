"use client";
// web/components/ledger/AaItemForm.tsx — "Add AA item" on the trip's Bookings tab (AA-947, card CRM-19). The agent
// never types an AA line: they search the AA catalog (GET aa/catalog, the CIS cache), pick a tour, then one of its
// bookable parts and dates from Booking (GET aa/products/{id}?currency=, live), the travellers (counts only) and,
// owner / agent only, the sell amount. A sell per person below AA's public "from" price shows a warning and never
// blocks. POST trips/{id}/aa-lines then creates the line as "AA pending"; Booking's quote fills it in.
// AA-1456: a tour AA offers at more than one price (booking.b2b.v1 1.24 price_options) shows a "Price" choice on the
// whole-tour part, each option by its short code with the agency's own "from" price per person when its AA prices are
// readable (GET aa/tariff?source_id=, the same gate as the AA prices page); never who runs the tour.
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge, Button, CurrencySelect, Field, K, Select, TEXT, useEnabledCurrencies, useHydrated } from "@/app/_kit";
import { defaultCurrency } from "@/app/_kit/core/currency";
import { AaFromPriceLine } from "@/components/AaFromPriceLine";
import { DateInput } from "@/components/DateInput";
import {
  aaErrorKey,
  aaLineBody,
  belowFromPrice,
  defaultPriceOption,
  optionFromPrices,
  priceOptionCode,
  type AaProduct,
  type CatalogTour,
} from "@/lib/aa";
import type { TariffView } from "@/lib/aaTariff";
import { bffSend } from "@/lib/bffClient";
import { formatDate, type DateLocale } from "@/lib/dates";
import { fmt, plural, t, type Lang, type MessageKey } from "@/lib/i18n";

const field: React.CSSProperties = {
  font: "inherit",
  fontSize: 13,
  padding: "6px 8px",
  borderRadius: 8,
  border: `1px solid ${K.line2}`,
  background: K.card,
  color: K.ink,
  boxSizing: "border-box",
  minWidth: 0,
  width: "100%",
};
const label: React.CSSProperties = { display: "grid", gap: 2, fontSize: 12 };

export function AaItemForm({
  tripId,
  baseCurrency,
  canSell,
  lang,
  locale,
  onClose,
}: {
  tripId: string;
  baseCurrency: string;
  canSell: boolean;
  lang: Lang;
  locale: DateLocale;
  onClose: () => void;
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  const tr = (key: string) => t(lang, key as MessageKey);
  const enabledList = useEnabledCurrencies();
  const [query, setQuery] = useState("");
  const [tours, setTours] = useState<CatalogTour[] | null>(null);
  const [tour, setTour] = useState<CatalogTour | null>(null);
  const [product, setProduct] = useState<AaProduct | null>(null);
  const [componentId, setComponentId] = useState("");
  const [departureId, setDepartureId] = useState("");
  const [priceOption, setPriceOption] = useState("");
  const [optionPrices, setOptionPrices] = useState<Map<string, { amount: string; currency: string }>>(new Map());
  // AA-1219: an enabled currency (the agency's base currency while it is enabled, else USD)
  const [currency, setCurrency] = useState(() => defaultCurrency(enabledList, { preferred: baseCurrency }) || "USD");
  const [adults, setAdults] = useState("2");
  const [children, setChildren] = useState("0");
  const [infants, setInfants] = useState("0");
  const [nights, setNights] = useState("");
  const [sell, setSell] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function search() {
    setBusy(true);
    setError(null);
    const res = await bffSend<{ tours: CatalogTour[] }>("GET", `aa/catalog?${new URLSearchParams({ q: query.trim() })}`);
    setBusy(false);
    if (res.ok) setTours(res.data.tours);
    else setError(tr(aaErrorKey(res.detail)));
  }

  async function load(next: CatalogTour, cur: string) {
    setTour(next);
    setProduct(null);
    setBusy(true);
    setError(null);
    const params = /^[A-Z]{3}$/.test(cur) ? `?currency=${cur}` : "";
    const res = await bffSend<AaProduct>("GET", `aa/products/${encodeURIComponent(next.source_id)}${params}`);
    setBusy(false);
    if (!res.ok) {
      setError(tr(aaErrorKey(res.detail)));
      return;
    }
    setProduct(res.data);
    const first = res.data.components.find((c) => c.kind === "trip_plan") ?? res.data.components[0];
    setComponentId(first?.component_id ?? "");
    setPriceOption(defaultPriceOption(res.data.price_options));
    setOptionPrices(new Map());
    if ((res.data.price_options?.length ?? 0) > 1 && /^[A-Z]{3}$/.test(cur)) {
      // The agency's own price per option, when this member may read its AA prices (a refusal shows no price).
      const prices = await bffSend<TariffView>("GET", `aa/tariff?${new URLSearchParams({ currency: cur, source_id: next.source_id })}`);
      if (prices.ok) setOptionPrices(optionFromPrices(prices.data.items, next.source_id));
    }
  }

  const component = product?.components.find((c) => c.component_id === componentId) ?? null;
  const options = component?.kind === "trip_plan" ? (product?.price_options ?? null) : null;
  const noOption = options !== null && options.length === 0;
  const below = canSell ? belowFromPrice(sell, currency, Number(adults) || 0, Number(children) || 0, product?.from_price ?? null) : null;

  async function submit(form: FormData) {
    const departure = product?.departures.find((d) => d.departure_id === departureId);
    const built = aaLineBody({
      tourSourceId: tour?.source_id ?? "",
      componentId,
      componentKind: component?.kind ?? "",
      departureId,
      serviceDate: departure ? departure.start_date : String(form.get("service_date") ?? ""),
      nights,
      adults,
      children,
      infants,
      currency,
      sell: canSell ? sell : "",
      priceOptionRef: options && options.length > 0 ? priceOption : "",
    });
    if (!built.ok) {
      setError(tr(built.error));
      return;
    }
    setBusy(true);
    setError(null);
    const res = await bffSend<unknown>("POST", `trips/${tripId}/aa-lines`, built.body);
    setBusy(false);
    if (!res.ok) {
      setError(tr(aaErrorKey(res.detail)));
      return;
    }
    onClose();
    router.refresh();
  }

  return (
    <form action={submit} style={{ display: "grid", gap: 8, maxWidth: 560 }} data-testid="aa-add-form">
      <p style={{ margin: 0, fontSize: 12.5, color: K.muted }}>{tr("aa.add.hint")}</p>
      <div style={{ display: "flex", gap: 8, alignItems: "end", flexWrap: "wrap" }}>
        <label style={{ ...label, flex: "1 1 220px" }}>
          {tr("aa.add.search")}
          <input style={field} value={query} maxLength={80} onChange={(e) => setQuery(e.target.value)} data-testid="aa-search" />
        </label>
        <Button size="sm" disabled={!hydrated || busy} onClick={search}>
          {tr("aa.add.find")}
        </Button>
      </div>
      {tours && tours.length === 0 && <p style={{ margin: 0, fontSize: 12.5 }}>{tr("aa.add.noTours")}</p>}
      {tours && tours.length > 0 && (
        <label style={label}>
          {tr("aa.add.tour")}
          <select
            style={field}
            value={tour?.source_id ?? ""}
            onChange={(e) => {
              const next = tours.find((x) => x.source_id === e.target.value);
              if (next) void load(next, currency);
            }}
            data-testid="aa-tour"
          >
            <option value="">{tr("plan.choose")}</option>
            {tours.map((x) => (
              <option key={x.source_id} value={x.source_id}>
                {x.title}
                {x.duration_days ? ` · ${plural(lang, "aa.add.days", x.duration_days)}` : ""}
                {x.country_code ? ` · ${x.country_code}` : ""}
              </option>
            ))}
          </select>
        </label>
      )}
      {product && (
        <>
          <label style={label}>
            {tr("aa.add.component")}
            <select style={field} value={componentId} onChange={(e) => setComponentId(e.target.value)} data-testid="aa-component">
              {product.components.map((c) => (
                <option key={c.component_id} value={c.component_id}>
                  {tr(`aa.kind.${c.kind}`)}
                  {c.day_no ? ` · ${fmt(tr("aa.add.dayNo"), { n: c.day_no })}` : ""}
                </option>
              ))}
            </select>
          </label>
          {product.departures.length > 0 && component?.kind === "trip_plan" && (
            <label style={label}>
              {tr("aa.add.departure")}
              <select style={field} value={departureId} onChange={(e) => setDepartureId(e.target.value)} data-testid="aa-departure">
                <option value="">{tr("aa.add.ownDate")}</option>
                {product.departures.map((d) => (
                  <option key={d.departure_id} value={d.departure_id}>
                    {formatDate(d.start_date, locale)} · {plural(lang, "aa.add.seats", d.available)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {options && options.length > 0 && (
            <Field label={tr("aa.add.option")} hint={options.length > 1 ? tr("aa.add.optionHint") : undefined}>
              <Select
                size="sm"
                value={priceOption}
                onChange={(e) => setPriceOption(e.target.value)}
                data-testid="aa-price-option"
                options={options.map((o) => {
                  const price = optionPrices.get(o.price_option_ref);
                  return {
                    value: o.price_option_ref,
                    label: [
                      fmt(tr("aa.option.label"), { code: priceOptionCode(o.price_option_ref) }),
                      o.default ? tr("aa.option.default") : null,
                      price ? fmt(tr("aa.option.from"), { amount: `${price.amount} ${price.currency}` }) : null,
                    ]
                      .filter(Boolean)
                      .join(" · "),
                  };
                })}
              />
            </Field>
          )}
          {noOption && (
            <p role="status" style={{ ...TEXT.small, margin: 0 }} data-testid="aa-no-price-option">
              {tr("aa.add.noOption")}
            </p>
          )}
          {!departureId && (
            <DateInput locale={locale} name="service_date" label={tr("aa.add.date")} readAs={tr("settings.readAs")} invalid={tr("settings.invalidDate")} />
          )}
          {component?.kind === "hotel_room" && (
            <label style={label}>
              {tr("aa.add.nights")}
              <input style={field} inputMode="numeric" value={nights} onChange={(e) => setNights(e.target.value)} />
            </label>
          )}
          <div style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))" }}>
            {(
              [
                ["aa.add.adults", adults, setAdults],
                ["aa.add.children", children, setChildren],
                ["aa.add.infants", infants, setInfants],
              ] as const
            ).map(([key, value, set]) => (
              <label key={key} style={label}>
                {tr(key)}
                <input style={field} inputMode="numeric" value={value} onChange={(e) => set(e.target.value)} />
              </label>
            ))}
            <label style={label}>
              {tr("proposal.currency")}
              {/* AA-1219: the kit picker, enabled currencies only; a new currency re-reads AA's prices at once */}
              <CurrencySelect
                style={field}
                value={currency}
                onChange={(e) => {
                  const next = e.target.value;
                  setCurrency(next);
                  if (tour && product?.from_price?.currency !== next) void load(tour, next);
                }}
              />
            </label>
          </div>
          {canSell && (
            <label style={label}>
              {tr("aa.add.sell")}
              <input style={field} inputMode="decimal" value={sell} onChange={(e) => setSell(e.target.value)} data-testid="aa-sell" />
            </label>
          )}
          <AaFromPriceLine fromPrice={product.from_price} lang={lang} locale={locale} />
          {below && (
            <p role="status" style={{ margin: 0 }} data-testid="aa-from-warning">
              <Badge tone="warning">{tr("aa.belowFrom")}</Badge>
            </p>
          )}
        </>
      )}
      {error && (
        <p role="status" style={{ margin: 0, fontSize: 13, color: K.danger }} data-testid="aa-add-error">
          {error}
        </p>
      )}
      <div style={{ display: "flex", gap: 8 }}>
        <Button type="submit" size="sm" variant="primary" disabled={!hydrated || busy || !product || !componentId || noOption}>
          {tr("aa.add.submit")}
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>
          {tr("ledger.close")}
        </Button>
      </div>
    </form>
  );
}
