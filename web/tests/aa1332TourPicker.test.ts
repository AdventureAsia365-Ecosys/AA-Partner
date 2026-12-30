// AA-1332 (S300 UI audit T5/T6): the builder AA drawer's tour picker and quote preview. A tour AA has no agency price
// for, a part AA cannot price, a tour outside the assortment and a full block each get a plain message with the next
// step (never the generic "Something went wrong"); the preview shows agency net, AA's RRP, the suggested selling price
// and the margin to owner / agent, AA's RRP only to the assistant; an AA tour becomes an option of the kit TourPicker (AA-1243).
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BuilderAaPreview } from "@/components/proposals/BuilderAaPreview";
import { aaTourOption, pickerSearchPath, type PickerTour } from "@/components/proposals/AaTourField";
import { aaSoldOut } from "@/components/proposals/BuilderAaPreview";
import {
  aaAddProblem,
  aaPreviewPath,
  builderErrorKey,
  nightsInput,
  previewNote,
  previewPathOf,
  previewRows,
  type AaQuotePreview,
} from "@/lib/builder";
import { MESSAGES, t, type MessageKey } from "@/lib/i18n";

const P = "00000000-0000-4000-8000-000000001332";
const B = "00000000-0000-4000-8000-0000000013b2";
const GENERIC = "builder.err.generic";

const PREVIEW: AaQuotePreview = {
  currency: "USD",
  party: 2,
  availability: "instant",
  valid_until: "2027-01-01T00:00:00+00:00",
  priced: true,
  rrp_per_person: "600.00",
  rrp_amount: "1200.00",
  suggested_sell: "960.00",
  suggested_basis: "agency_markup",
  net_amount: "800.00",
  margin_amount: "160.00",
  warnings: [],
  simulated_label: null,
};

describe("AA-1332 refusals in the AA drawer", () => {
  it.each(["aa_product_not_found", "aa_quote_refused", "aa_tour_not_offered", "too_many_options", "aa_sold_out",
    "aa_tour_not_served", "day_has_no_date", "booking_unavailable", "invalid_nights"])(
    "%s has its own message in both languages",
    (code) => {
      const key = builderErrorKey(code);
      expect(key).not.toBe(GENERIC);
      for (const lang of ["en", "vi"] as const) {
        expect(MESSAGES[lang][key]).toBeTruthy();
        expect(MESSAGES[lang][key]).not.toMatch(/something went wrong|có lỗi/i);
      }
    },
  );

  it("names the next step for a tour AA has no agency price for", () => {
    expect(t("en", builderErrorKey("aa_product_not_found"))).toMatch(/Agency price.*ask AA/);
  });

  it("names what is missing when Add is pressed", () => {
    expect(aaAddProblem({ hasPart: false, isHotel: false, nights: "", sell: "" })).toBe("builder.err.pick_part");
    expect(aaAddProblem({ hasPart: true, isHotel: true, nights: "0", sell: "" })).toBe("aa.error.nights");
    expect(aaAddProblem({ hasPart: true, isHotel: false, nights: "", sell: "12,5x" })).toBe("builder.err.sell_format");
    expect(aaAddProblem({ hasPart: true, isHotel: true, nights: "3", sell: "1,500.50" })).toBeNull();
    for (const key of ["builder.err.pick_part", "builder.err.sell_format"] as MessageKey[]) {
      expect(MESSAGES.vi[key]).toBeTruthy();
    }
  });

  it("reads a hotel room's nights as 1-60 whole nights", () => {
    expect([nightsInput("3"), nightsInput(" 60 "), nightsInput("0"), nightsInput("61"), nightsInput("2.5")]).toEqual([3, 60, null, null, null]);
  });
});

describe("AA-1332 quote preview", () => {
  it("asks for the part as the add would send it", () => {
    const path = aaPreviewPath(P, B, { tour_source_id: "T-9", component_id: "hr:2", component_kind: "hotel_room", nights: 2 });
    expect(path).toBe(`proposals/${P}/blocks/${B}/aa-quote-preview?tour_source_id=T-9&component_id=hr%3A2&component_kind=hotel_room&nights=2`);
    expect(aaPreviewPath(P, B, { tour_source_id: "T-9", component_id: "tp:1", component_kind: "trip_plan", departure_id: "d-1" })).toContain("departure_id=d-1");
  });

  it("asks nothing until the pick is complete", () => {
    const tour = { source_id: "T-9" };
    const hotel = { component_id: "hr:2", kind: "hotel_room" };
    expect(previewPathOf(P, B, { tour: null, part: hotel, departureId: "", nights: "2" })).toBeNull();
    expect(previewPathOf(P, B, { tour, part: hotel, departureId: "", nights: "" })).toBeNull();
    expect(previewPathOf(P, B, { tour, part: hotel, departureId: "", nights: "2" })).toContain("nights=2");
    expect(previewPathOf(P, B, { tour, part: { component_id: "tp:1", kind: "trip_plan" }, departureId: "", nights: "9" })).not.toContain("nights");
    expect([aaSoldOut(null), aaSoldOut({ ...PREVIEW, availability: "sold_out" })]).toEqual([false, true]);
  });

  it("lists net, RRP, suggested price and margin for owner / agent, RRP only for the assistant", () => {
    const rows = previewRows(PREVIEW, true);
    expect(rows.map((r) => r.key)).toEqual(["net", "rrp", "suggested", "margin"]);
    expect(rows[3]).toEqual({ key: "margin", amount: "160.00", pct: "16.7" });
    expect(previewRows({ ...PREVIEW, net_amount: undefined, margin_amount: undefined }, false)).toEqual([{ key: "rrp", amount: "1200.00" }]);
  });

  it("says why there is no price instead of failing", () => {
    expect(previewNote(PREVIEW, true)).toBeNull();
    expect(previewNote({ ...PREVIEW, priced: false, net_amount: null }, true)).toBe("builder.preview.unpriced");
    expect(previewNote({ ...PREVIEW, availability: "sold_out" }, true)).toBe("builder.err.aa_sold_out");
    expect(previewNote(PREVIEW, false)).toBe("builder.preview.assistant");
  });

  it("renders the figures for the agent and hides the net from the assistant", () => {
    const agent = renderToString(createElement(BuilderAaPreview, { preview: PREVIEW, loading: false, canMoney: true, lang: "en", locale: "en" }));
    expect(agent).toContain("Agency net");
    expect(agent).toContain("Suggested selling price");
    expect(agent).toContain("from your markup");
    expect(agent).toMatch(/16\.7 %/);
    const assistant = renderToString(
      createElement(BuilderAaPreview, { preview: { ...PREVIEW, net_amount: undefined, margin_amount: undefined, suggested_sell: null, suggested_basis: null }, loading: false, canMoney: false, lang: "vi", locale: "vi" }),
    );
    expect(assistant).not.toContain(t("vi", "builder.preview.net"));
    expect(assistant).toContain(t("vi", "builder.preview.assistant"));
    const unpriced = renderToString(
      createElement(BuilderAaPreview, { preview: { ...PREVIEW, priced: false, net_amount: null, suggested_sell: null, margin_amount: null }, loading: false, canMoney: true, lang: "en", locale: "en" }),
    );
    expect(unpriced).toContain("Not priced");
    expect(unpriced).not.toMatch(/something went wrong/i);
  });
});

describe("AA-1332 / AA-1243 an AA tour in the kit TourPicker", () => {
  const tour = { source_id: "T-1", title: "Lantern Valley", country_code: "VN", duration_days: 5 };

  it("searches the priced catalogue with the term trimmed", () => {
    expect(pickerSearchPath("  river walk ")).toBe("aa/catalog?q=river+walk&priced=true");
  });

  it("maps title, country, length and the agency price badge, EN and VI", () => {
    expect(aaTourOption({ ...tour, aa_priced: true }, "en")).toMatchObject({
      id: "T-1", title: "Lantern Valley", country: "VN", length: "5 days", badge: { tone: "success", label: "Agency price" },
    });
    expect(aaTourOption({ ...tour, aa_priced: false }, "vi")).toMatchObject({
      length: "5 ngày", badge: { tone: "warning", label: "Chưa có giá đại lý" },
    });
    expect(aaTourOption({ ...tour, country_code: null, duration_days: null, aa_priced: null }, "en"))
      .toMatchObject({ country: null, length: null, badge: null });
  });

  it("puts no price and no supplier in an option", () => {
    const option = aaTourOption({ ...tour, aa_priced: true, net_amount: "800.00", supplier_name: "SYNTHETIC" } as PickerTour, "en");
    expect(option.fromPrice).toBeUndefined();
    expect(option.note).toBeUndefined();
  });
});
