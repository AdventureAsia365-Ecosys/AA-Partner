// AA-1456 (booking.b2b.v1 1.24): the price options of a tour several suppliers run. The short code of an option, the
// agency's own "from" price per option from its AA prices rows, the option the form starts on, the add form's body
// (a trip plan line only), the refusal wording, the line that shows the pick after a reload, and the AA prices row tag.
// No supplier is ever named: the CRM only ever has the opaque ref.
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { aaErrorKey, aaLineBody, defaultPriceOption, optionFromPrices, priceOptionCode, type AaBlock } from "@/lib/aa";
import { MESSAGES, type MessageKey } from "@/lib/i18n";
import type { Line, TripLines } from "@/lib/ledger";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
const { LinesPanel } = await import("@/components/ledger/LinesPanel");

const ID = "00000000-0000-4000-8000-0000000014a6";
const DEFAULT = "opt_1a2b3c4d5e6f7a8b9c0d";
const SECOND = "opt_9f8e7d6c5b4a39281706";

const form = {
  tourSourceId: "T-100",
  componentId: "tp:1",
  componentKind: "trip_plan",
  departureId: "",
  serviceDate: "2027-03-01",
  nights: "",
  adults: "2",
  children: "0",
  infants: "0",
  currency: "USD",
  sell: "",
};

function aa(over: Partial<AaBlock> = {}): AaBlock {
  return {
    sub_status: "quoted",
    tour_source_id: "T-100",
    component_kind: "trip_plan",
    currency: "USD",
    pax: { adult: 2, child: 0 },
    quote_valid_until: null,
    hold_expires_at: null,
    hold_id: null,
    booking_id: null,
    from_price: null,
    below_from_price: null,
    decline_code: null,
    result_code: null,
    no_longer_offered: false,
    pending: null,
    actions: ["hold", "release", "requote"],
    ...over,
  };
}

function render(block: AaBlock): string {
  const line: Line = {
    booking_line_id: ID,
    trip_id: ID,
    supplier_kind: "aa",
    agency_supplier_id: ID,
    supplier_name: "Adventure Asia",
    status: "planning",
    aa_sub_status: "quoted",
    title: "Invented Lagoon Loop",
    confirmation_no: null,
    service_from: "2027-03-01",
    service_to: "2027-03-03",
    collect: "agency",
    confirm_class: null,
    visible_to_travelers: false,
    confirmed_at: null,
    read_only: true,
    aa: block,
  };
  const view: TripLines = { trip_id: ID, lines: [line], base_currency: "USD", booking_validation_level: "basic", lost_reason_hint: null };
  return renderToString(createElement(LinesPanel, { tripId: ID, view, suppliers: [], role: "agent", lang: "en", locale: "en-AU" }));
}

describe("AA price options", () => {
  it("tells options apart by a short code of the opaque ref", () => {
    expect(priceOptionCode(DEFAULT)).toBe("1A2B3C");
    expect(priceOptionCode(SECOND)).toBe("9F8E7D");
    expect(priceOptionCode("opt_")).toBe("OPT_");
  });

  it("starts on AA's default, else the first option, else nothing", () => {
    expect(defaultPriceOption([{ price_option_ref: SECOND, default: false }, { price_option_ref: DEFAULT, default: true }])).toBe(DEFAULT);
    expect(defaultPriceOption([{ price_option_ref: SECOND, default: false }])).toBe(SECOND);
    expect(defaultPriceOption([])).toBe("");
    expect(defaultPriceOption(null)).toBe("");
  });

  it("reads the agency's cheapest price per person of each option from its AA prices rows", () => {
    const money = (amount: string) => ({ amount, currency: "USD" });
    const prices = optionFromPrices(
      [
        { source_id: "T-100", price_option_ref: DEFAULT, b2b_price_per_person: money("410.00") },
        { source_id: "T-100", price_option_ref: DEFAULT, b2b_price_per_person: money("388.00") },
        { source_id: "T-100", price_option_ref: SECOND, b2b_price_per_person: money("372.50") },
        { source_id: "T-200", price_option_ref: SECOND, b2b_price_per_person: money("1.00") },
        { source_id: "T-100", price_option_ref: null, b2b_price_per_person: money("2.00") },
        { source_id: "T-100", price_option_ref: SECOND },
      ],
      "T-100",
    );
    expect(Object.fromEntries(prices)).toEqual({ [DEFAULT]: money("388.00"), [SECOND]: money("372.50") });
  });

  it("sends the pick on a trip plan line only", () => {
    const picked = aaLineBody({ ...form, priceOptionRef: SECOND });
    expect(picked.ok && picked.body.price_option_ref).toBe(SECOND);
    const none = aaLineBody({ ...form, priceOptionRef: "" });
    expect(none.ok && "price_option_ref" in none.body).toBe(false);
    const hotel = aaLineBody({ ...form, componentKind: "hotel_room", nights: "2", priceOptionRef: SECOND });
    expect(hotel.ok && "price_option_ref" in hotel.body).toBe(false);
  });

  it("words the refusal of a price AA no longer offers, in both languages", () => {
    expect(aaErrorKey("invalid_price_option_ref")).toBe("aa.error.invalid_price_option_ref");
    for (const key of ["aa.option.label", "aa.option.default", "aa.option.from", "aa.option.picked", "aa.add.option",
      "aa.add.optionHint", "aa.add.noOption", "aa.error.invalid_price_option_ref"]) {
      expect(MESSAGES.en[key as MessageKey]).toBeTruthy();
      expect(MESSAGES.vi[key as MessageKey]).toBeTruthy();
    }
  });

  it("shows the pick on the line after a reload, and nothing for AA's default", () => {
    const html = render(aa({ price_option_ref: SECOND }));
    expect(html).toContain('data-testid="aa-price-option-picked"');
    expect(html).toContain("Your price: option 9F8E7D");
    expect(render(aa())).not.toContain("aa-price-option-picked");
    expect(render(aa({ price_option_ref: null }))).not.toContain("aa-price-option-picked");
  });
});
