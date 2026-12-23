// web/lib/studio/aaPrices.ts
// AA-1189 D1 — "AA prices for your agency" in the Content studio (STUDIO_AA_PRICES_PATH): the agency's own AA price per
// tour, season and number of travellers, read only, for every agency Adventure Asia has activated for B2B (Content plan; the CRM
// add-on is not needed). The studio's route handler (app/api/studio/aa-prices) asks the CRM API
// GET /crm/v1/studio/aa-prices with the person's own partner token and the studio's tenant; the API asks CIS which
// studio membership the person holds there (owner and editors read), writes the audit event, and reads Booking for that
// tenant only. Booking refuses an agency it has not activated (409 aa_partner_not_active).
//
// The API answers the prices as `agency_*` (its margin serializer strips `b2b_*` for a caller without a CRM role); the
// route handler turns them back into the CRM's TariffView shape, so the page reuses the CRM's table
// (components/aaTariff/AaTariffView.tsx AaTariffTable). Display states are 200 with a `kind` (lessons: a 4xx a page
// expects is a console error in the UI smoke): ok, not_linked (not activated), no_access (not a reader), prices_off
// (AA-1395: a viewer while the owner's "AA prices for every member" switch is off). USD only (S295).
// Pure helpers here (tests/studioAaPrices.test.ts).

import { toCsv } from "@/app/_kit/core/csv";
import { discountText, paxBand, seasonText, validToText, type TariffItem, type TariffView } from "@/lib/aaTariff";
import { t, type Lang, type MessageKey } from "@/lib/i18n";

export const STUDIO_AA_PRICES_PATH = "/portal/aa-prices";
export const STUDIO_AA_PRICES_API = "/api/studio/aa-prices";
/** The CRM API path (lib/bff.ts SERVER_ONLY_ROUTES). */
export const STUDIO_AA_PRICES_UPSTREAM = "studio/aa-prices";
/** S295: the studio shows AA prices in USD only (the platform's base currency). */
export const STUDIO_AA_PRICES_CURRENCY = "USD";

export type StudioPricesAnswer =
  | { kind: "ok"; view: TariffView }
  | { kind: "not_linked" }
  | { kind: "no_access" }
  | { kind: "prices_off" };

/** May this Content studio role (the verified studio token's csr) ask for AA prices? Owner and editors always;
 *  AA-1395 (root ADR 0025 d8): a viewer too, and the API answers by the owner's "AA prices for every member" switch
 *  (403 aa_prices_off when it is off). */
export function studioSeesPrices(role: string | null | undefined): boolean {
  return role === "owner" || role === "editor" || role === "viewer";
}

/** AA-1395: who may save the shown rows as a CSV file (owner and editors; a viewer reads on screen only, as the CRM's
 *  assistant). */
export function studioExportsPrices(role: string | null | undefined): boolean {
  return role === "owner" || role === "editor";
}

/** The price keys the API answers as `agency_*` (api/app/booking/tariff.py STUDIO_PRICE_KEYS), mapped back to the
 *  CRM table's names. Exactly these: any other key passes unchanged. */
export const STUDIO_PRICE_KEYS: Readonly<Record<string, keyof TariffItem>> = {
  agency_price: "b2b_price",
  agency_price_per_person: "b2b_price_per_person",
  agency_child_price_per_person: "b2b_child_price_per_person",
  agency_infant_price: "b2b_infant_price",
  agency_single_supplement_per_person: "b2b_single_supplement_per_person",
};

/** The API's studio view (prices as `agency_*`) as the CRM's TariffView (`b2b_*`); null for a body of another shape. */
export function toTariffView(body: unknown): TariffView | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const raw = body as Record<string, unknown>;
  if (!Array.isArray(raw.items) || typeof raw.currency !== "string") return null;
  const items = raw.items.map((item) => {
    const row: Record<string, unknown> = {};
    for (const [k, v] of Object.entries((item ?? {}) as Record<string, unknown>)) {
      row[Object.hasOwn(STUDIO_PRICE_KEYS, k) ? STUDIO_PRICE_KEYS[k] : k] = v;
    }
    return row as unknown as TariffItem;
  });
  return { ...(raw as unknown as TariffView), items };
}

/** The route handler's answer for a CRM API result: display states as 200 + kind, real failures as their status. */
export function studioPricesAnswer(
  result: { ok: true; data: unknown } | { ok: false; status: number; detail: string },
): { status: number; body: StudioPricesAnswer | { detail: string } } {
  if (result.ok) {
    const view = toTariffView(result.data);
    return view ? { status: 200, body: { kind: "ok", view } } : { status: 503, body: { detail: "booking_unavailable" } };
  }
  if (result.detail === "aa_partner_not_active") return { status: 200, body: { kind: "not_linked" } };
  if (result.detail === "aa_prices_off") return { status: 200, body: { kind: "prices_off" } };
  if (result.detail === "role_forbidden" || result.detail === "not_studio_member") {
    return { status: 200, body: { kind: "no_access" } };
  }
  return { status: result.status === 0 ? 503 : result.status, body: { detail: result.detail } };
}

/** What the page shows: the studio role first (null = still loading it), then the read. */
export type StudioPricesState = "loading" | "no_access" | "prices_off" | "error" | "not_linked" | "ok";

export function studioPricesState(
  role: string | null,
  read: { isLoading: boolean; error: unknown; data: StudioPricesAnswer | undefined },
): StudioPricesState {
  const kind = read.data?.kind;
  if (role === null) return "loading";
  if (!studioSeesPrices(role) || kind === "no_access") return "no_access";
  if (read.isLoading) return "loading";
  if (read.error || kind === undefined) return "error";
  return kind;
}

/** The countries of the rows, sorted, for the filter (rows without a country are left out of the list). */
export function priceCountries(items: readonly TariffItem[]): string[] {
  return [...new Set(items.map((i) => i.country).filter((c): c is string => !!c))].sort((a, b) => a.localeCompare(b));
}

/** The rows the page shows: the country picked ("" = all) and the search words (tour, country or season, any case). */
export function visiblePrices(items: readonly TariffItem[], query: string, country: string, lang: Lang): TariffItem[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((i) => {
    if (country && i.country !== country) return false;
    if (!words.length) return true;
    const text = [i.title ?? i.source_id, i.country, seasonText(i.season, lang)].filter(Boolean).join(" ").toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

const amount = (m: { amount: string } | null | undefined) => m?.amount ?? "";

/** The CSV of the rows the page shows (the visible rows only), one column per value, amounts as plain numbers with
 *  the currency in its own column, headers in the page's language. */
export function pricesCsv(items: readonly TariffItem[], currency: string, lang: Lang): string {
  const tr = (key: string) => t(lang, key as MessageKey);
  return toCsv<TariffItem>([...items], [
    { header: tr("tariff.col.tour"), value: (i) => i.title ?? i.source_id },
    { header: tr("studioPrices.csv.country"), value: (i) => i.country ?? "" },
    { header: tr("studioPrices.csv.days"), value: (i) => i.duration_days ?? "" },
    { header: tr("tariff.col.season"), value: (i) => (i.season ? seasonText(i.season, lang) : "") },
    { header: tr("studioPrices.csv.validFrom"), value: (i) => i.valid_from },
    { header: tr("studioPrices.csv.validTo"), value: (i) => validToText(i.valid_to, lang) }, // AA-1477: "no end date"
    { header: tr("tariff.col.pax"), value: (i) => paxBand(i, lang) },
    {
      header: tr("studioPrices.csv.availability"),
      value: (i) => (i.availability === "on_request" ? tr("tariff.onRequest") : tr("studioPrices.csv.available")),
    },
    { header: tr("tariff.col.perPersonTwin"), value: (i) => amount(i.b2b_price_per_person) },
    { header: tr("tariff.col.single"), value: (i) => amount(i.b2b_single_supplement_per_person) },
    { header: tr("tariff.col.child"), value: (i) => amount(i.b2b_child_price_per_person) },
    { header: tr("tariff.col.infant"), value: (i) => amount(i.b2b_infant_price) },
    { header: tr("tariff.col.discount"), value: (i) => { const d = discountText(i.agency_discount_pct); return d === "—" ? "" : d; } },
    { header: tr("tariff.col.rrp"), value: (i) => amount(i.rrp_per_person) },
    { header: tr("studioPrices.csv.departureAdjusted"), value: (i) => (i.departure_adjusted ? tr("studioPrices.csv.yes") : "") },
    { header: tr("studioPrices.csv.currency"), value: () => currency },
    // AA-1471: AA's label of an invented price, only when a row has one (a real price list keeps its columns)
    ...(items.some((i) => i.simulated_label)
      ? [{ header: tr("studioPrices.csv.priceLabel"), value: (i: TariffItem) => i.simulated_label ?? "" }]
      : []),
  ]);
}

/** "aa-prices-usd-2026-11-30.csv". */
export function pricesFilename(currency: string, today: Date = new Date()): string {
  return `aa-prices-${currency.toLowerCase()}-${today.toISOString().slice(0, 10)}.csv`;
}
