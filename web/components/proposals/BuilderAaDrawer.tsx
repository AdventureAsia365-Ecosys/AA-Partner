"use client";
// web/components/proposals/BuilderAaDrawer.tsx — the builder's "+ Add" drawer (AA-949, card CRM-21a; design WF-4, Fix
// E1): AA inventory (the AA catalog cache, then Booking's bookable parts of the tour, priced by a live quote when it
// is added: Net, sell, margin and availability) or an agency item (typed, optionally from the agency's Suppliers).
// The sell is a money field (owner / agent); the assistant adds items without one. When AA cannot be reached the
// drawer says so and AA adds stay disabled (WF-4). Sold-out items cannot be added (the API answers 409).
// AA-1030: owner and agent get a link to the agency's AA prices (opens in a new tab, the draft stays as it is).
// AA-1069: a third source, "From catalogue": a service of the agency's own catalogue, priced for the party (a copy).
// AA-1086: a whole AA tour fills the empty day titles and places from the tour's days (the hint says so; editable).
// AA-965 (R40): a fourth source, "AI ideas": AA options for the block's day from the trip's notes (closed list only).
// AA-1152: a fifth, "AA add-on": the optional activities AA sells on the block's day (BuilderAddonTab).
// AA-1332 (S300 UI audit T5/T6): one searchable TourPicker (country, length, "Agency price" badge) in place of the search
// box and the bare <select>, and a live quote preview (agency net, AA's RRP, suggested selling price, margin) before
// the selling price is asked; a tour or part AA cannot price says so with the next step, never the generic line.
import Link from "next/link";
import { useEffect, useState } from "react";
import { Badge, Button, Field, Input, K, TEXT, useHydrated } from "@/app/_kit";
import { AaFromPriceLine } from "@/components/AaFromPriceLine";
import { AaSimulatedPill } from "@/components/AaSimulatedPill";
import { BuilderCatalogueTab } from "@/components/catalogue/BuilderCatalogueTab";
import { AgencyBlockNote } from "@/components/proposals/AgencyBlockNote";
import { BuilderAddonTab } from "@/components/proposals/BuilderAddonTab";
import { BuilderAiIdeasTab } from "@/components/proposals/BuilderAiIdeasTab";
import { BuilderAaPreview } from "@/components/proposals/BuilderAaPreview";
import { TourPicker, type PickerTour } from "@/components/proposals/TourPicker";
import { type AaProduct } from "@/lib/aa";
import { AGENCY_ITEM_CATEGORIES, bundledValue, canBundle, drawerTabs, type AgencyItemCategory } from "@/lib/agencyItems";
import { AA_TARIFF_PATH } from "@/lib/aaTariff";
import { bffSend } from "@/lib/bffClient";
import {
  aaAddProblem,
  aaPreviewPath,
  builderErrorKey,
  dayOfBlock,
  moneyInput,
  nightsInput,
  TIERS,
  type AaQuotePreview,
  type BlockType,
  type BuilderView,
  type Tier,
} from "@/lib/builder";
import type { DateLocale } from "@/lib/dates";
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

export interface Supplier {
  agency_supplier_id: string;
  name: string;
  kind: string;
}

/** AA-1147 (T18): "Fold into the tour price", offered for a flight or the agency fee only. */
function BundleToggle({ category, checked, onChange, tr }: { category: AgencyItemCategory; checked: boolean; onChange: (v: boolean) => void; tr: (k: string) => string }) {
  if (!canBundle(category)) return null;
  return (
    <label style={{ display: "flex", gap: 6, alignItems: "flex-start", fontSize: 12 }}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} data-testid="builder-agency-bundled" />
      <span>
        {tr("agencyItem.bundled")}
        <span style={{ display: "block", color: K.muted, fontSize: 11.5 }}>{tr("agencyItem.bundledHint")}</span>
      </span>
    </label>
  );
}

export function BuilderAaDrawer({
  view,
  blockId,
  blockType,
  canMoney,
  canTariff = false,
  suppliers,
  lang,
  locale,
  write,
  onClose,
}: {
  view: BuilderView;
  blockId: string;
  /** AA-1144: the agency's own items (flight, visa, insurance, fee) only on an Other block. */
  blockType: BlockType;
  canMoney: boolean;
  /** AA-1030: the member may open the agency's AA prices (/me permissions.aa_tariff_view): the drawer links to them. */
  canTariff?: boolean;
  suppliers: Supplier[];
  lang: Lang;
  locale: string;
  /** The page's write: adds the version's seq, handles conflicts, replaces the view on success. */
  write: (method: "POST", path: string, body: Record<string, unknown>) => Promise<boolean>;
  onClose: () => void;
}) {
  const hydrated = useHydrated();
  const tr = (key: string) => t(lang, key as MessageKey);
  const [tab, setTab] = useState<"aa" | "addon" | "agency" | "catalogue" | "ai">("aa");
  const [tour, setTour] = useState<PickerTour | null>(null);
  const [product, setProduct] = useState<AaProduct | null>(null);
  const [componentId, setComponentId] = useState("");
  const [departureId, setDepartureId] = useState("");
  const [nights, setNights] = useState("");
  const [sell, setSell] = useState("");
  const [net, setNet] = useState("");
  const [title, setTitle] = useState("");
  const [tier, setTier] = useState<Tier | "">("");
  const [supplier, setSupplier] = useState("");
  const [category, setCategory] = useState<AgencyItemCategory>("flight");
  const [payOnArrival, setPayOnArrival] = useState(false);
  const [bundled, setBundled] = useState(false); // AA-1147 (T18): a flight or the agency fee only
  const [busy, setBusy] = useState(false);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // AA-1332: the live figures before the add, with the preview path they answer
  const [answer, setAnswer] = useState<{ key: string; data: AaQuotePreview | null } | null>(null);
  const part = product?.components.find((c) => c.component_id === componentId) ?? null;
  const isHotel = part?.kind === "hotel_room";
  const nightsOk = !isHotel || nightsInput(nights) !== null;

  function fail(detail: string) {
    if (detail === "booking_unavailable" || detail === "booking_not_configured") setOffline(true);
    setError(tr(builderErrorKey(detail)));
  }

  // AA-1332 (T6): the live quote of the part as picked (tour, part, departure, a hotel room's nights), shown before the
  // selling price; nothing is stored. A refusal (no agency price, no date, sold out) is worded with its next step. The
  // answer is kept with the path it answers, so a pick changed meanwhile never shows an older answer.
  const previewKey =
    tab === "aa" && tour && part && nightsOk
      ? aaPreviewPath(view.proposal_id, blockId, {
          tour_source_id: tour.source_id,
          component_id: part.component_id,
          component_kind: part.kind,
          departure_id: departureId || undefined,
          nights: isHotel ? (nightsInput(nights) ?? undefined) : undefined,
        })
      : null;
  useEffect(() => {
    if (!previewKey) return;
    let live = true;
    void bffSend<AaQuotePreview>("GET", previewKey).then((res) => {
      if (!live) return;
      setAnswer({ key: previewKey, data: res.ok ? res.data : null });
      if (res.ok) {
        setOffline(false);
        setError(null);
      } else fail(res.detail);
    });
    return () => {
      live = false;
    };
    // fail() only words the refusal; the path is everything the quote depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewKey]);
  const preview = answer && answer.key === previewKey ? answer.data : null;
  const previewing = previewKey !== null && answer?.key !== previewKey;

  async function pick(next: PickerTour) {
    setTour(next);
    setProduct(null);
    setBusy(true);
    setError(null);
    const res = await bffSend<AaProduct>("GET", `aa/products/${encodeURIComponent(next.source_id)}?currency=${view.currency}`);
    setBusy(false);
    if (!res.ok) {
      fail(res.detail);
      return;
    }
    setOffline(false);
    setProduct(res.data);
    const first = res.data.components.find((c) => c.kind === "trip_plan") ?? res.data.components[0];
    setComponentId(first?.component_id ?? "");
  }

  async function addAa() {
    const component = part;
    const money = moneyInput(sell);
    // AA-1332: what is missing is named (a part, a hotel room's nights, a selling price that reads), never the generic line.
    const problem = aaAddProblem({ hasPart: !!tour && !!component, isHotel, nights, sell: canMoney ? sell : "" });
    if (problem || !tour || !component || money === undefined) {
      setError(tr(problem ?? "builder.err.pick_part"));
      return;
    }
    const body: Record<string, unknown> = {
      tour_source_id: tour.source_id,
      component_id: component.component_id,
      component_kind: component.kind,
    };
    if (departureId) body.departure_id = departureId;
    if (isHotel) body.nights = nightsInput(nights);
    if (tier) body.tier = tier;
    if (canMoney && money !== null) body.sell_amount = money;
    setBusy(true);
    const ok = await write("POST", `proposals/${view.proposal_id}/blocks/${blockId}/aa-options`, body);
    setBusy(false);
    if (ok) onClose();
  }

  async function addAgency() {
    const sellMoney = moneyInput(sell);
    const netMoney = moneyInput(net);
    if (!title.trim() || sellMoney === undefined || netMoney === undefined) {
      setError(tr("builder.err.generic"));
      return;
    }
    const body: Record<string, unknown> = { title: title.trim(), pay_on_arrival: payOnArrival, category };
    body.bundled = bundledValue(bundled, category); // AA-1147 (T18): a flight or the agency fee only
    if (tier) body.tier = tier;
    if (supplier) body.agency_supplier_id = supplier;
    if (canMoney && sellMoney !== null) body.sell_amount = sellMoney;
    if (canMoney && netMoney !== null) body.net_amount = netMoney;
    setBusy(true);
    const ok = await write("POST", `proposals/${view.proposal_id}/blocks/${blockId}/options`, body);
    setBusy(false);
    if (ok) onClose();
  }

  const tierSelect = (
    <label style={label}>
      {tr("builder.option.tier")}
      <select style={field} value={tier} onChange={(e) => setTier(e.target.value as Tier | "")} data-testid="builder-tier">
        <option value="">{tr("builder.option.noTier")}</option>
        {TIERS.map((x) => (
          <option key={x} value={x}>
            {tr(`builder.tier.${x}`)}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    // AA-1008 (S6f): an inline panel under the block (it never overlays the page or traps focus), so a labelled group,
    // not a dialog (aa-kit/no-raw-dialog); the two sources are toggle buttons (aria-pressed), not a half-built tab list.
    <div role="group" aria-label={tr("builder.add")} data-testid="builder-drawer" style={{ display: "grid", gap: 8, padding: 12, borderRadius: 8, border: `1px solid ${K.line2}`, background: K.bg }}>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {drawerTabs(blockType).map((x) => (
          <Button key={x} size="sm" variant={tab === x ? "primary" : "ghost"} aria-pressed={tab === x} onClick={() => setTab(x)}>
            {tr(`builder.drawer.${x}`)}
          </Button>
        ))}
      </div>
      {tab === "aa" && (
        <div style={{ display: "grid", gap: 8 }} data-testid="builder-aa">
          {offline && (
            <p role="status" style={{ margin: 0 }} data-testid="builder-aa-offline">
              <Badge tone="warning">{tr("builder.aa.offline")}</Badge>
            </p>
          )}
          <TourPicker
            lang={lang}
            selected={tour}
            disabled={!hydrated}
            onPick={(next) => void pick(next)}
            onError={fail}
          />
          {error && (
            <p role="status" style={{ margin: 0, ...TEXT.small, color: K.danger }} data-testid="builder-drawer-error">
              {error}
            </p>
          )}
          {canTariff && (
            <p style={{ margin: 0, fontSize: 12.5 }}>
              <Link href={AA_TARIFF_PATH} target="_blank" rel="noopener" data-testid="builder-aa-tariff-link">
                {tr("tariff.drawerLink")}
              </Link>
            </p>
          )}
          {product && (
            <>
              <label style={label}>
                {tr("aa.add.component")}
                <select style={field} value={componentId} onChange={(e) => setComponentId(e.target.value)} data-testid="builder-aa-component">
                  {product.components.map((c) => (
                    <option key={c.component_id} value={c.component_id}>
                      {tr(`aa.kind.${c.kind}`)}
                      {c.day_no ? ` · ${fmt(tr("aa.add.dayNo"), { n: c.day_no })}` : ""}
                    </option>
                  ))}
                </select>
              </label>
              {product.departures.length > 0 && (
                <label style={label}>
                  {tr("aa.add.departure")}
                  <select style={field} value={departureId} onChange={(e) => setDepartureId(e.target.value)}>
                    <option value="">{tr("aa.add.ownDate")}</option>
                    {product.departures.map((d) => (
                      <option key={d.departure_id} value={d.departure_id} disabled={d.available <= 0}>
                        {d.start_date} · {d.available > 0 ? plural(lang, "aa.add.seats", d.available) : tr("builder.avail.sold_out")}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {product.components.find((c) => c.component_id === componentId)?.kind === "hotel_room" && (
                <label style={label}>
                  {tr("aa.add.nights")}
                  <input style={field} inputMode="numeric" value={nights} onChange={(e) => setNights(e.target.value)} />
                </label>
              )}
              <AaFromPriceLine fromPrice={product.from_price} lang={lang} locale={locale} />
              <AaSimulatedPill label={product.simulated_label} />
              <p style={{ margin: 0, fontSize: 12.5, color: K.muted }}>{tr("builder.aa.quoteHint")}</p>
              <p style={{ margin: 0, fontSize: 12.5, color: K.muted }} data-testid="builder-aa-days-hint">{tr("builder.aa.daysHint")}</p>
              <BuilderAaPreview preview={preview} loading={previewing} canMoney={canMoney} lang={lang} locale={locale} />
            </>
          )}
          {tierSelect}
          {canMoney && (
            <Field label={fmt(tr("builder.option.sellFor"), { currency: view.currency })} hint={preview?.suggested_sell ? tr("builder.preview.sellHint") : undefined}>
              <Input
                size="sm"
                inputMode="decimal"
                value={sell}
                placeholder={preview?.suggested_sell ?? undefined}
                onChange={(e) => setSell(e.target.value)}
                data-testid="builder-aa-sell"
              />
            </Field>
          )}
          <div style={{ display: "flex", gap: 8 }}>
            <Button
              size="sm"
              variant="primary"
              disabled={!hydrated || busy || offline || !product || !componentId || preview?.availability === "sold_out"}
              onClick={addAa}
            >
              {tr("builder.aa.add")}
            </Button>
            <Button size="sm" variant="ghost" onClick={onClose}>
              {tr("ledger.close")}
            </Button>
          </div>
        </div>
      )}
      <AgencyBlockNote blockType={blockType} tripId={view.trip_id} lang={lang} locale={locale as DateLocale} />
      <BuilderMoreTab tab={tab} view={view} blockId={blockId} canMoney={canMoney} lang={lang} locale={locale} write={write} onClose={onClose} />
      {tab === "agency" && (
        <div style={{ display: "grid", gap: 8 }} data-testid="builder-agency">
          <label style={label}>
            {tr("agencyItem.category")}
            <select style={field} value={category} onChange={(e) => setCategory(e.target.value as AgencyItemCategory)} data-testid="builder-agency-category">
              {AGENCY_ITEM_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {tr(`agencyItem.category.${c}`)}
                </option>
              ))}
            </select>
          </label>
          <label style={label}>
            {tr("builder.option.title")}
            <input style={field} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} data-testid="builder-agency-title" />
          </label>
          {suppliers.length > 0 && (
            <label style={label}>
              {tr("builder.option.supplier")}
              <select style={field} value={supplier} onChange={(e) => setSupplier(e.target.value)}>
                <option value="">{tr("builder.option.noSupplier")}</option>
                {suppliers.filter((s) => s.kind !== "aa").map((s) => (
                  <option key={s.agency_supplier_id} value={s.agency_supplier_id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <BundleToggle category={category} checked={bundled} onChange={setBundled} tr={tr} />
          {tierSelect}
          {canMoney && (
            <div style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))" }}>
              <label style={label}>
                {fmt(tr("builder.option.sellFor"), { currency: view.currency })}
                <input style={field} inputMode="decimal" value={sell} onChange={(e) => setSell(e.target.value)} data-testid="builder-agency-sell" />
              </label>
              <label style={label}>
                {fmt(tr("builder.option.netFor"), { currency: view.currency })}
                <input style={field} inputMode="decimal" value={net} onChange={(e) => setNet(e.target.value)} data-testid="builder-agency-net" />
              </label>
            </div>
          )}
          <label style={{ display: "flex", gap: 6, fontSize: 12.5, alignItems: "center" }}>
            <input type="checkbox" checked={payOnArrival} onChange={(e) => setPayOnArrival(e.target.checked)} />
            {tr("builder.option.payOnArrival")}
          </label>
          <div style={{ display: "flex", gap: 8 }}>
            <Button size="sm" variant="primary" disabled={!hydrated || busy} onClick={addAgency}>
              {tr("builder.agency.add")}
            </Button>
            <Button size="sm" variant="ghost" onClick={onClose}>
              {tr("ledger.close")}
            </Button>
          </div>
        </div>
      )}
      {error && tab !== "aa" && (
        <p role="status" style={{ margin: 0, fontSize: 13, color: K.danger }} data-testid="builder-drawer-error">
          {error}
        </p>
      )}
    </div>
  );
}

/** The drawer's catalogue (AA-1069) and AI ideas (AA-965) tabs: each needs the block's day. */
function BuilderMoreTab({
  tab,
  view,
  blockId,
  canMoney,
  lang,
  locale,
  write,
  onClose,
}: {
  tab: string;
  view: BuilderView;
  blockId: string;
  canMoney: boolean;
  lang: Lang;
  locale: string;
  write: (method: "POST", path: string, body: Record<string, unknown>) => Promise<boolean>;
  onClose: () => void;
}) {
  if (tab === "ai") return <BuilderAiIdeasTab view={view} blockId={blockId} lang={lang} write={write} onAdded={onClose} />;
  if (tab === "addon") return <BuilderAddonTab view={view} blockId={blockId} lang={lang} locale={locale} write={write} onAdded={onClose} />;
  if (tab !== "catalogue") return null;
  const dayDate = dayOfBlock(view, blockId)?.date ?? null;
  return <BuilderCatalogueTab view={view} blockId={blockId} dayDate={dayDate} canMargin={canMoney} lang={lang} locale={locale} write={write} onClose={onClose} />;
}
