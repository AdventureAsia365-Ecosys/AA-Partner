"use client";
// web/components/ledger/AaItemForm.tsx — "Add AA item" on the trip's Bookings tab (AA-947, card CRM-19). The agent
// never types an AA line: they search the AA catalog (GET aa/catalog, the CIS cache), pick a tour, then one of its
// bookable parts and dates from Booking (GET aa/products/{id}?currency=USD, live), the travellers (counts only) and,
// owner / agent only, the sell amount. A sell per person below AA's public "from" price shows a warning and never
// blocks. POST trips/{id}/aa-lines then creates the line as "AA pending"; Booking's quote fills it in.
// AA-1484: USD only, so no currency to pick; closing asks once something was typed or picked.
// AA-1456: a tour AA offers at more than one price shows a "Price" choice on its whole-tour part (AaPriceOptionField).
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge, Button, K, useHydrated } from "@/app/_kit";
import { useUnsavedClose } from "@/app/_kit/core/useUnsavedClose";
import { AaFromPriceLine } from "@/components/AaFromPriceLine";
import { AaSimulatedPill } from "@/components/AaSimulatedPill";
import { DateInput } from "@/components/DateInput";
import { AaPriceOptionField, useAaPriceOptions } from "@/components/ledger/AaPriceOptionField";
import {
  aaErrorKey,
  aaLineBody,
  belowFromPrice,
  canAddAaItem,
  partPriceOptions,
  pickedPriceOption,
  type AaProduct,
  type CatalogTour,
} from "@/lib/aa";
import { simulatedSuffix, useAaSimulatedLabels } from "@/components/useAaSimulatedLabels";
import { bffSend } from "@/lib/bffClient";
import { BASE_CURRENCY } from "@/lib/currencies";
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
  canSell,
  lang,
  locale,
  onClose,
}: {
  tripId: string;
  canSell: boolean;
  lang: Lang;
  locale: DateLocale;
  onClose: () => void;
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  const tr = (key: string) => t(lang, key as MessageKey);
  const [query, setQuery] = useState("");
  const [tours, setTours] = useState<CatalogTour[] | null>(null);
  const [tour, setTour] = useState<CatalogTour | null>(null);
  const [product, setProduct] = useState<AaProduct | null>(null);
  const [componentId, setComponentId] = useState("");
  const [departureId, setDepartureId] = useState("");
  const priceOptions = useAaPriceOptions();
  const simulated = useAaSimulatedLabels(tours?.map((x) => x.source_id)); // AA-1471
  const [adults, setAdults] = useState("2");
  const [children, setChildren] = useState("0");
  const [infants, setInfants] = useState("0");
  const [nights, setNights] = useState("");
  const [sell, setSell] = useState("");
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Every field but the search shows only once a tour is picked, and a picked tour cannot be picked away.
  const { ifClean, unsavedDialog } = useUnsavedClose(tour !== null || query.trim() !== "", { saving });

  async function search() {
    setBusy(true);
    setError(null);
    const res = await bffSend<{ tours: CatalogTour[] }>("GET", `aa/catalog?${new URLSearchParams({ q: query.trim() })}`);
    setBusy(false);
    if (res.ok) setTours(res.data.tours);
    else setError(tr(aaErrorKey(res.detail)));
  }

  async function load(next: CatalogTour) {
    setTour(next);
    setProduct(null);
    setBusy(true);
    setError(null);
    const res = await bffSend<AaProduct>("GET", `aa/products/${encodeURIComponent(next.source_id)}?currency=${BASE_CURRENCY}`);
    setBusy(false);
    if (!res.ok) {
      setError(tr(aaErrorKey(res.detail)));
      return;
    }
    setProduct(res.data);
    const first = res.data.components.find((c) => c.kind === "trip_plan") ?? res.data.components[0];
    setComponentId(first?.component_id ?? "");
    await priceOptions.reset(res.data, next.source_id, BASE_CURRENCY);
  }

  const component = product?.components.find((c) => c.component_id === componentId) ?? null;
  const options = partPriceOptions(product, component);
  const below = canSell ? belowFromPrice(sell, BASE_CURRENCY, Number(adults) || 0, Number(children) || 0, product?.from_price ?? null) : null;

  // onSubmit, not `action`: React empties the date after an action, a refused one too.
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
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
      currency: BASE_CURRENCY,
      sell: canSell ? sell : "",
      priceOptionRef: pickedPriceOption(options, priceOptions.picked),
    });
    if (!built.ok) {
      setError(tr(built.error));
      return;
    }
    setBusy(true);
    setSaving(true);
    setError(null);
    const res = await bffSend<unknown>("POST", `trips/${tripId}/aa-lines`, built.body);
    setBusy(false);
    setSaving(false);
    if (!res.ok) {
      setError(tr(aaErrorKey(res.detail)));
      return;
    }
    onClose();
    router.refresh();
  }

  return (
    <form onSubmit={submit} style={{ display: "grid", gap: 8, maxWidth: 560 }} data-testid="aa-add-form">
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
              if (next) void load(next);
            }}
            data-testid="aa-tour"
          >
            <option value="">{tr("plan.choose")}</option>
            {tours.map((x) => (
              <option key={x.source_id} value={x.source_id}>
                {x.title}
                {x.duration_days ? ` · ${plural(lang, "aa.add.days", x.duration_days)}` : ""}
                {x.country_code ? ` · ${x.country_code}` : ""}
                {simulatedSuffix(simulated, x.source_id)}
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
          <AaPriceOptionField options={options} picked={priceOptions.picked} prices={priceOptions.prices} onPick={priceOptions.setPicked} lang={lang} />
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
          </div>
          {canSell && (
            <label style={label}>
              {tr("aa.add.sell")}
              <input style={field} inputMode="decimal" value={sell} onChange={(e) => setSell(e.target.value)} data-testid="aa-sell" />
            </label>
          )}
          <AaFromPriceLine fromPrice={product.from_price} lang={lang} locale={locale} />
          <AaSimulatedPill label={product.simulated_label} />
          {below && (
            <p role="status" style={{ margin: 0 }} data-testid="aa-from-warning">
              <Badge tone="warning" style={{ whiteSpace: "normal" }}>{tr("aa.belowFrom")}</Badge>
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
        <Button type="submit" size="sm" variant="primary" disabled={!canAddAaItem({ hydrated, busy, product, componentId, options })}>
          {tr("aa.add.submit")}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => ifClean(onClose)}>
          {tr("ledger.close")}
        </Button>
      </div>
      {unsavedDialog}
    </form>
  );
}
