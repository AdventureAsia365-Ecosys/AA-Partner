// AA-1189 D1 — "AA prices for your agency" in the Content studio: who sees it, the API's `agency_*` view back into the
// CRM table's shape, the display states (200 + kind), the filters, and the CSV of exactly the rows shown. The CRM API
// is reached on a server-only route (lib/bff.ts), never through /bff from the browser.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BFF_ROUTES, matchBff, SERVER_ONLY_ROUTES } from "@/lib/bff";
import type { TariffItem } from "@/lib/aaTariff";
import {
  priceCountries,
  pricesCsv,
  pricesFilename,
  STUDIO_AA_PRICES_UPSTREAM,
  STUDIO_PRICE_KEYS,
  studioPricesAnswer,
  studioPricesState,
  studioExportsPrices,
  studioSeesPrices,
  toTariffView,
  visiblePrices,
} from "@/lib/studio/aaPrices";

const usd = (amount: string) => ({ amount, currency: "USD" });

function studioItem(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    source_id: "tour-1",
    title: "Invented River Ramble",
    country: "Invented Land",
    duration_days: 3,
    season: "high",
    valid_from: "2031-01-05",
    valid_to: "2031-03-31",
    pax_min: 2,
    pax_max: 4,
    priced_for_pax: 2,
    agency_price: usd("776.00"),
    agency_price_per_person: usd("388.00"),
    agency_discount_pct: "0.0300",
    rrp_per_person: usd("500.00"),
    agency_child_price_per_person: usd("290.00"),
    agency_infant_price: null,
    agency_single_supplement_per_person: usd("120.00"),
    availability: "available",
    departure_adjusted: false,
    ...over,
  };
}

const STUDIO_BODY = {
  currency: "USD",
  priced_on: "2031-01-05",
  tier_code: "silver",
  basis: "per_person_band_min_twin_share",
  rate_date: "2031-01-05",
  truncated: false,
  items: [
    studioItem(),
    studioItem({ source_id: "tour-2", title: "Made-up Hill Walk", country: "Fictionland", season: "low", pax_min: 11, pax_max: null, availability: "on_request" }),
  ],
};

describe("who sees the studio's AA prices", () => {
  it("is the owner, editors and (AA-1395, by the owner's switch, decided by the API) viewers", () => {
    expect(studioSeesPrices("owner")).toBe(true);
    expect(studioSeesPrices("editor")).toBe(true);
    expect(studioSeesPrices("viewer")).toBe(true);
    for (const role of ["", null, undefined, "admin"]) expect(studioSeesPrices(role)).toBe(false);
  });

  it("AA-1395: a viewer reads on screen only (no Export CSV), like the CRM's assistant", () => {
    expect(studioExportsPrices("owner")).toBe(true);
    expect(studioExportsPrices("editor")).toBe(true);
    for (const role of ["viewer", "", null, undefined]) expect(studioExportsPrices(role)).toBe(false);
  });

  it("AA-1395: the owner's switch off is its own display state, not an error", () => {
    expect(studioPricesAnswer({ ok: false, status: 403, detail: "aa_prices_off" })).toEqual({ status: 200, body: { kind: "prices_off" } });
  });

  it("reaches the CRM API on a server-only route, never through /bff", () => {
    expect(matchBff("GET", STUDIO_AA_PRICES_UPSTREAM, SERVER_ONLY_ROUTES)?.card).toBe("AA-1189");
    expect(matchBff("GET", STUDIO_AA_PRICES_UPSTREAM, BFF_ROUTES)).toBeNull();
    expect(matchBff("POST", STUDIO_AA_PRICES_UPSTREAM, SERVER_ONLY_ROUTES)).toBeNull();
  });

  it("the route handler checks the studio role before the CRM API and uses the verified tenant", () => {
    const src = readFileSync(path.join(__dirname, "..", "app", "api", "studio", "aa-prices", "route.ts"), "utf8");
    expect(src.indexOf("studioSeesPrices(")).toBeGreaterThan(-1);
    expect(src.indexOf("studioSeesPrices(")).toBeLessThan(src.indexOf("crmCall<"));
    expect(src).toContain("tid: auth.tenantId");
    expect(src).not.toMatch(/export (async )?function (POST|PUT|PATCH|DELETE)/);
  });
});

describe("what the page shows", () => {
  const read = (over: Partial<{ isLoading: boolean; error: unknown; data: unknown }> = {}) =>
    ({ isLoading: false, error: null, data: undefined, ...over }) as Parameters<typeof studioPricesState>[1];
  it("follows the role, then the read", () => {
    expect(studioPricesState(null, read())).toBe("loading");
    expect(studioPricesState("admin", read())).toBe("no_access");
    expect(studioPricesState("viewer", read({ data: { kind: "prices_off" } }))).toBe("prices_off");
    expect(studioPricesState("owner", read({ isLoading: true }))).toBe("loading");
    expect(studioPricesState("owner", read({ error: new Error("x") }))).toBe("error");
    expect(studioPricesState("editor", read({ data: { kind: "no_access" } }))).toBe("no_access");
    expect(studioPricesState("editor", read({ data: { kind: "not_linked" } }))).toBe("not_linked");
    expect(studioPricesState("owner", read({ data: { kind: "ok", view: {} } }))).toBe("ok");
    expect(studioPricesState("owner", read())).toBe("error");
  });
});

describe("the API's studio view", () => {
  it("turns agency_* prices back into the CRM table's b2b_* keys, the discount kept", () => {
    const view = toTariffView(STUDIO_BODY);
    expect(view).not.toBeNull();
    const first = view!.items[0];
    expect(first.b2b_price_per_person).toEqual(usd("388.00"));
    expect(first.b2b_single_supplement_per_person).toEqual(usd("120.00"));
    expect(first.b2b_child_price_per_person).toEqual(usd("290.00"));
    expect(first.b2b_infant_price).toBeNull();
    expect(first.agency_discount_pct).toBe("0.0300");
    expect(Object.keys(first).filter((k) => k in STUDIO_PRICE_KEYS)).toEqual([]);
    // Only the listed price keys are mapped: an unknown agency_* key keeps its name.
    expect(toTariffView({ ...STUDIO_BODY, items: [studioItem({ agency_markup: usd("40.00") })] })!.items[0]).toMatchObject({
      agency_markup: usd("40.00"),
    });
    expect(Object.values(STUDIO_PRICE_KEYS).sort()).toEqual(
      ["b2b_child_price_per_person", "b2b_infant_price", "b2b_price", "b2b_price_per_person", "b2b_single_supplement_per_person"],
    );
    expect(toTariffView({ items: "all" })).toBeNull();
    expect(toTariffView(null)).toBeNull();
  });

  it("answers display states as 200 with a kind and keeps real failures", () => {
    expect(studioPricesAnswer({ ok: true, data: STUDIO_BODY })).toMatchObject({ status: 200, body: { kind: "ok" } });
    expect(studioPricesAnswer({ ok: false, status: 409, detail: "aa_partner_not_active" })).toEqual({ status: 200, body: { kind: "not_linked" } });
    expect(studioPricesAnswer({ ok: false, status: 403, detail: "role_forbidden" })).toEqual({ status: 200, body: { kind: "no_access" } });
    expect(studioPricesAnswer({ ok: false, status: 403, detail: "not_studio_member" })).toEqual({ status: 200, body: { kind: "no_access" } });
    expect(studioPricesAnswer({ ok: false, status: 429, detail: "aa_tariff_busy" })).toEqual({ status: 429, body: { detail: "aa_tariff_busy" } });
    expect(studioPricesAnswer({ ok: false, status: 0, detail: "api_unreachable" })).toEqual({ status: 503, body: { detail: "api_unreachable" } });
    expect(studioPricesAnswer({ ok: true, data: { nope: 1 } })).toEqual({ status: 503, body: { detail: "booking_unavailable" } });
  });
});

describe("filters and the CSV of the rows shown", () => {
  const items = toTariffView(STUDIO_BODY)!.items as TariffItem[];

  it("lists the countries and narrows by country and words", () => {
    expect(priceCountries(items)).toEqual(["Fictionland", "Invented Land"]);
    expect(visiblePrices(items, "", "", "en")).toHaveLength(2);
    expect(visiblePrices(items, "", "Fictionland", "en").map((i) => i.source_id)).toEqual(["tour-2"]);
    expect(visiblePrices(items, "river RAMBLE", "", "en").map((i) => i.source_id)).toEqual(["tour-1"]);
    expect(visiblePrices(items, "low season", "", "en").map((i) => i.source_id)).toEqual(["tour-2"]);
    expect(visiblePrices(items, "river", "Fictionland", "en")).toEqual([]);
  });

  it("exports only the rows given, with plain amounts and the currency column", () => {
    const shown = visiblePrices(items, "river", "", "en");
    const csv = pricesCsv(shown, "USD", "en").split("\n");
    expect(csv).toHaveLength(2);
    expect(csv[0]).toContain("Per person, twin share");
    expect(csv[0].endsWith("Currency")).toBe(true);
    expect(csv[1]).toContain("Invented River Ramble");
    expect(csv[1]).toContain(",388.00,120.00,290.00,,3%,500.00,");
    expect(csv[1].endsWith(",USD")).toBe(true);
    expect(csv.join("\n")).not.toContain("Made-up Hill Walk");
  });

  it("marks a band AA quotes on request and words the headers in Vietnamese", () => {
    const row = pricesCsv(visiblePrices(items, "", "Fictionland", "en"), "USD", "en").split("\n")[1];
    expect(row).toContain("On request");
    expect(row).toContain("11+ people");
    expect(pricesCsv(items, "USD", "vi").split("\n")[0]).toContain("Quốc gia");
  });

  it("names the file by currency and day", () => {
    expect(pricesFilename("USD", new Date("2026-11-30T10:00:00Z"))).toBe("aa-prices-usd-2026-11-30.csv");
  });
});
