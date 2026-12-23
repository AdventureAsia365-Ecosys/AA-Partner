// web/lib/aaTariff.ts
// AA-1030 — the agency's AA prices (its AA tariff): AA's B2B price for this agency per tour, season and pax band, with
// its tier or contract discount, read live from AA (the CRM API's GET /crm/v1/aa/tariff, booking.b2b.v1 1.4). Owner
// and agent only (the API's aa_tariff_view; /me `permissions` says so, the API refuses the assistant on its own). The
// prices are indicative: every AA price is provisional until AA confirms (AA-1359). Pure helpers, unit-tested.

import { currencyCode, normaliseCurrencies } from "@/app/_kit/core/currency";
import type { Me } from "./crmApi";
import type { Lang, MessageKey } from "./i18n";
import { fmt, plural, t } from "./i18n";

export const AA_TARIFF_PATH = "/aa-tariff";
export const TARIFF_CURRENCIES_PATH = "aa/tariff/currencies";
/** The whole tariff is one answer: the API waits up to 25 s for AA (api/app/booking/client.py BULK_TIMEOUT_S). */
export const TARIFF_TIMEOUT_MS = 30_000;
/** A tariff currency code (AA-1219: no list here; GET /crm/v1/aa/tariff/currencies says which ones are offered). */
export type TariffCurrency = string;

export interface TariffMoney {
  amount: string;
  currency: string;
}

export interface TariffItem {
  source_id: string;
  title: string | null;
  country: string | null;
  duration_days: number | null;
  season: string | null;
  valid_from: string;
  /** AA-1477 (booking.b2b.v1 1.26): null = no end date (shown "no end date"; an older AA sent 9999-12-31). */
  valid_to: string | null;
  pax_min: number;
  pax_max: number | null;
  priced_for_pax: number;
  /** Removed by the API's margin serializer for a role without view_margin (never this page's roles). */
  b2b_price?: TariffMoney;
  b2b_price_per_person?: TariffMoney;
  agency_discount_pct: string;
  rrp_per_person: TariffMoney | null;
  /** AA-1188 (booking.b2b.v1 1.7 / 1.12): the sell prices by age band and room (null: AA did not price it; absent
   * while the API is older). The price per person above is the twin share; the single supplement is on top. */
  b2b_child_price_per_person?: TariffMoney | null;
  b2b_infant_price?: TariffMoney | null;
  b2b_single_supplement_per_person?: TariffMoney | null;
  /** "on_request": AA confirms the price by hand (a provisional price; absent = available). Since booking.b2b.v1 1.14
   * (AA-1356, AA tours are private, FIT) never because of the number of travellers. */
  availability?: "available" | "on_request";
  /** A departure inside the row's dates has its own price adjustment. */
  departure_adjusted?: boolean;
  /** AA-1369 (booking.b2b.v1 1.16): what the tour's price includes; null or absent from an older AA. */
  includes?: TariffIncludes | null;
  /** AA-1456 (booking.b2b.v1 1.24): the price option of the row when AA offers this agency more than one price for the
   * tour (one row set per option); null or absent otherwise. */
  price_option_ref?: string | null;
  /** AA-1471 (booking.b2b.v1 1.25): AA's words for an invented rehearsal price; null or absent = a real price. */
  simulated_label?: string | null;
}

export type MealPlan = "RO" | "BB" | "HB" | "FB" | "AI";
export const MEAL_KINDS = ["breakfast", "lunch", "dinner", "other"] as const;
export type MealKind = (typeof MEAL_KINDS)[number];

/** AA-1369: what an AA tour price includes (the business owner's answer of 2026-12-02: hotels and meals are in the
 * price). `source` "components": the hotel nights (per board) and meal services that price it; "none": AA prices the
 * tour as a whole (only AA's included / not included lists). `summary` is AA's English line; the page words its own
 * from the counts (`includesText`) so it follows the member's language. */
export interface TariffIncludes {
  source: "components" | "none";
  summary: string | null;
  hotel_nights: { meal_plan: MealPlan; nights: number }[];
  meal_services: Partial<Record<MealKind, number>>;
  inclusions: string[];
  exclusions: string[];
}

export interface TariffView {
  currency: string;
  priced_on: string;
  tier_code: string;
  basis: string;
  rate_date: string;
  truncated: boolean;
  items: TariffItem[];
  /** AA-1188 (1.12): always null from a 1.14 AA (AA-1356: no number of travellers is quoted on request); not shown. */
  group_on_request_min_pax?: number | null;
  early_booking_days?: number | null;
  tours_priced?: number | null;
  catalog_tours?: number | null;
  /** AA-1477 (1.26): tours AA could not price right now and left out (null or absent: none, or an older AA). */
  skipped?: number | null;
}

/** AA-1477: the stored end of a row without an end date at an older AA (booking.b2b.v1 1.25 and before). */
export const OPEN_END = "9999-12-31";

/** AA-1477: whether a row has no end date (null from 1.26, the 9999-12-31 of an older AA). */
export function isOpenEnded(validTo: string | null | undefined): boolean {
  return validTo == null || validTo === "" || validTo.startsWith(OPEN_END);
}

/** AA-1477: a row's end date as the agency reads it: the date as given, or "no end date" (never 9999-12-31). */
export function validToText(validTo: string | null | undefined, lang: Lang, format: (day: string) => string = (d) => d): string {
  return isOpenEnded(validTo) ? t(lang, "tariff.noEndDate") : format(validTo as string);
}

/** AA-1188 (decision D5): the row's price is shown as "On request" (AA confirms it by hand). */
export function isOnRequest(item: Pick<TariffItem, "availability">): boolean {
  return item.availability === "on_request";
}

/** "Priced tours: 2 of 844" — null when the API did not count (an older AA answer, or a one-tour read). */
export function coverageText(view: Pick<TariffView, "tours_priced" | "catalog_tours">, lang: Lang): string | null {
  const priced = view.tours_priced;
  const total = view.catalog_tours;
  if (typeof priced !== "number" || typeof total !== "number" || total < 1) return null;
  return fmt(t(lang, "tariff.coverage"), { n: priced, m: total });
}

/** The notes under the table: twin share + single supplement, early booking, and that a departure may carry its own
 * price. Only the parts the answer supports. AA-1356 (PR-33 R1, AA tours are private, FIT): no group-size note, even
 * when an older AA still answers group_on_request_min_pax. */
export function tariffNotes(view: Pick<TariffView, "early_booking_days" | "skipped">, lang: Lang): string[] {
  const out = [t(lang, "tariff.note.twin")];
  if (typeof view.skipped === "number" && view.skipped > 0) {
    out.push(plural(lang, "tariff.note.skipped", view.skipped)); // AA-1477: some tours are missing for now
  }
  if (typeof view.early_booking_days === "number" && view.early_booking_days > 0) {
    out.push(fmt(t(lang, "tariff.note.early"), { days: view.early_booking_days }));
  }
  out.push(t(lang, "tariff.note.departure"));
  return out;
}

const SEASON_CODES = new Set(["low", "high", "peak", "festive"]);

/** AA's season calendar codes as words ("high" -> "High season"); a matrix label is shown as AA wrote it; none "—". */
export function seasonText(season: string | null, lang: Lang): string {
  if (!season) return "—";
  return SEASON_CODES.has(season) ? t(lang, `tariff.season.${season}` as MessageKey) : season;
}

/** Whether this member sees the AA prices page and its links: the API's matrix answer from /me, else (an older API)
 * the roles that see margins. */
export function seesAaTariff(me: Pick<Me, "member_role" | "permissions">): boolean {
  const answer = me.permissions?.aa_tariff_view;
  if (typeof answer === "boolean") return answer;
  return me.member_role === "owner" || me.member_role === "agent";
}

/** AA-1395: may this member download AA's CSV file (owner and agent; the assistant reads AA prices on screen only). */
export function downloadsAaTariff(me: Pick<Me, "member_role" | "permissions">): boolean {
  const answer = me.permissions?.aa_tariff_download;
  if (typeof answer === "boolean") return answer;
  return me.member_role === "owner" || me.member_role === "agent";
}

export function tariffCurrency(raw: string | string[] | undefined): TariffCurrency {
  return currencyCode(typeof raw === "string" ? raw : "") || "USD";
}

/** S270: GET /crm/v1/aa/tariff/currencies — USD plus the quote currencies AA has an approved FX rate for today
 * (`checked: false`: AA could not be asked, every quote currency is offered). */
export interface TariffCurrencies {
  currencies: string[];
  rate_date: string | null;
  checked: boolean;
}

/** The currencies the select offers, USD always first: the API's answer (only the platform's enabled currencies,
 * AA-1191, with an FX rate today), else (the read failed or answered nothing usable) USD only. AA-1219: the kit rule
 * (core/currency.ts normaliseCurrencies) instead of a web list; a malformed code is dropped. */
export function offeredCurrencies(answer: { ok: true; data: TariffCurrencies } | { ok: false } | null): TariffCurrency[] {
  const listed = answer?.ok && Array.isArray(answer.data?.currencies) ? answer.data.currencies : null;
  return normaliseCurrencies(listed);
}

/** The currency the page shows: the one asked for when it is offered, else USD. `fellBack` names the asked currency
 * when it was not offered (the page says so in a role=status notice); a missing `?currency=` is plain USD. */
export function pickCurrency(
  raw: string | string[] | undefined,
  offered: readonly string[],
): { currency: TariffCurrency; fellBack: string | null } {
  const v = typeof raw === "string" ? raw.toUpperCase() : "";
  if (v && offered.includes(v)) return { currency: tariffCurrency(v), fellBack: null };
  // Only a plain three-letter code is echoed in the notice; anything else is just USD.
  return { currency: "USD", fellBack: /^[A-Z]{3}$/.test(v) && v !== "USD" ? v : null };
}

/** "aa/tariff?currency=EUR&format=csv" for the BFF (lib/bff.ts allow-list). */
export function tariffPath(currency: string, format: "json" | "csv" = "json"): string {
  const q = new URLSearchParams({ currency });
  if (format === "csv") q.set("format", "csv");
  return `aa/tariff?${q.toString()}`;
}

/** The name the CSV is saved under when the API's answer names none. */
export function tariffFilename(currency: string, today: Date = new Date()): string {
  return `aa-tariff-${currency.toLowerCase()}-${today.toISOString().slice(0, 10)}.csv`;
}

/** "2–4 people", "11+ people", "1 person". */
export function paxBand(item: Pick<TariffItem, "pax_min" | "pax_max">, lang: Lang): string {
  if (item.pax_max === null) return fmt(t(lang, "tariff.pax.open"), { min: item.pax_min });
  if (item.pax_max === item.pax_min) {
    return fmt(t(lang, item.pax_min === 1 ? "tariff.pax.one" : "tariff.pax.exact"), { n: item.pax_min });
  }
  return fmt(t(lang, "tariff.pax.range"), { min: item.pax_min, max: item.pax_max });
}

/** "0.0300" -> "3%", "0.0325" -> "3.25%", "0" -> "—" (no discount). */
export function discountText(pct: string): string {
  const n = Number(pct);
  if (!Number.isFinite(n) || n <= 0) return "—";
  const value = Math.round(n * 10000) / 100;
  return `${value}%`;
}

/** The error message key of a failed tariff read (the API's detail). */
export function tariffErrorKey(
  detail: string,
): "tariff.err.notLinked" | "tariff.err.unavailable" | "tariff.err.busy" | "tariff.err.currency" | "tariff.err.generic" {
  if (detail === "aa_partner_not_active") return "tariff.err.notLinked";
  // S270: AA has no approved FX rate for the asked currency today (Booking 422 invalid): the agency's choice, not
  // an outage.
  if (detail === "aa_tariff_invalid") return "tariff.err.currency";
  // The API reads at most one tariff per agency at a time (429 aa_tariff_busy, Retry-After a few seconds).
  if (detail === "aa_tariff_busy") return "tariff.err.busy";
  if (detail === "booking_unavailable" || detail === "booking_not_configured" || detail === "api_timeout" || detail === "api_unreachable") {
    return "tariff.err.unavailable";
  }
  return "tariff.err.generic";
}

/** S299 (live check at 1440 px): the optional price columns of the table, left out when no row has a value for them,
 * so the columns that carry a price keep their room. The twin-share price, the dates, the number of travellers and the RRP are
 * always shown. */
export type OptionalTariffColumn = "single" | "child" | "infant" | "discount";

export function tariffOptionalColumns(items: readonly TariffItem[]): OptionalTariffColumn[] {
  // A price of 0 is a price (an infant who travels free); only a missing one leaves the column out.
  const present = (m: TariffMoney | null | undefined) => !!m;
  const out: OptionalTariffColumn[] = [];
  if (items.some((i) => present(i.b2b_single_supplement_per_person))) out.push("single");
  if (items.some((i) => present(i.b2b_child_price_per_person))) out.push("child");
  if (items.some((i) => present(i.b2b_infant_price))) out.push("infant");
  if (items.some((i) => discountText(i.agency_discount_pct) !== "—")) out.push("discount");
  return out;
}

/** AA-1369: "4 nights BB, 2 dinners" in the member's language, from the block's counts; null when the price is not
 * built from hotel nights or meals (a tour AA prices as a whole, or an older AA without the block). */
export function includesText(includes: TariffIncludes | null | undefined, lang: Lang): string | null {
  if (!includes) return null;
  const parts = includes.hotel_nights
    .filter((h) => h.nights > 0)
    .map((h) => plural(lang, "tariff.incl.nights", h.nights, { board: h.meal_plan }));
  for (const kind of MEAL_KINDS) {
    const n = includes.meal_services?.[kind] ?? 0;
    if (n > 0) parts.push(plural(lang, `tariff.incl.${kind}` as MessageKey, n));
  }
  return parts.length ? parts.join(", ") : null;
}

/** AA-1369: whether a row has anything to show in its "What's included" detail. */
export function hasIncludes(includes: TariffIncludes | null | undefined): includes is TariffIncludes {
  return !!includes && (includesText(includes, "en") !== null || includes.inclusions.length > 0 || includes.exclusions.length > 0);
}
