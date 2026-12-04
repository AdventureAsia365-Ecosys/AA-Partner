// AA-1359 (Jira PR-33 rule R3): every AA price is provisional until AA confirms. An AA line whose final price (from
// AA's suppliers' confirmed nets) is higher says so with both prices and offers "Accept AA's final price" and "Decline"
// to the owner / agent only (never "Confirm with AA" meanwhile); EN and VI wording, never an issue id; the builder
// row shows the decision to the owner / agent of a sent version. A quoted or held AA line and a priced AA option in the
// builder say "Provisional until AA confirms" until AA's final price applied or was accepted.
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { aaFinalKey, aaProvisional, allowedAaActions, type AaBlock, type AaFinal } from "@/lib/aa";
import type { BuilderOption } from "@/lib/builder";
import { MESSAGES, type MessageKey } from "@/lib/i18n";
import type { Line, TripLines } from "@/lib/ledger";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
const { LinesPanel } = await import("@/components/ledger/LinesPanel");
const { OptionTitle } = await import("@/components/proposals/OptionTitle");

const ID = "00000000-0000-4000-8000-0000000013b9";
const WAITING: AaFinal = { status: "awaiting_acceptance", b2b_price: "550.00", b2b_provisional_price: "500.00", currency: "USD" };

function aa(final: AaFinal | null, actions: AaBlock["actions"] = ["accept_final", "decline_final", "release"]): AaBlock {
  return {
    sub_status: "held",
    tour_source_id: "T-100",
    component_kind: "trip_plan",
    currency: "USD",
    pax: { adult: 2, child: 0 },
    quote_valid_until: null,
    hold_expires_at: "2026-12-06T00:00:00+00:00",
    hold_id: "h-1359",
    booking_id: null,
    from_price: null,
    below_from_price: null,
    decline_code: null,
    result_code: null,
    no_longer_offered: false,
    pending: null,
    actions,
    supplier: { state: "price_changed", due_at: null },
    final,
  };
}

function render(final: AaFinal | null, role = "agent", lang: "en" | "vi" = "en"): string {
  const line: Line = {
    booking_line_id: ID,
    trip_id: ID,
    supplier_kind: "aa",
    agency_supplier_id: ID,
    supplier_name: "Adventure Asia",
    status: "planning",
    aa_sub_status: "held",
    title: "Invented Valley 3 days",
    confirmation_no: null,
    service_from: "2026-12-20",
    service_to: "2026-12-22",
    collect: "agency",
    confirm_class: null,
    visible_to_travelers: false,
    confirmed_at: null,
    read_only: true,
    aa: aa(final),
    money: { cost: { amount: "500.00", currency: "USD" }, sell: { amount: "700.00", currency: "USD" } },
  };
  const view: TripLines = { trip_id: ID, lines: [line], base_currency: "USD", booking_validation_level: "basic", lost_reason_hint: null };
  return renderToString(createElement(LinesPanel, { tripId: ID, view, suppliers: [], role, lang, locale: "en-AU", timeZone: "UTC" }));
}

describe("AA final price on an AA line", () => {
  it("names a key per status", () => {
    expect(aaFinalKey(aa(WAITING))).toBe("aa.final.awaitingPrice");
    expect(aaFinalKey(aa({ ...WAITING, b2b_price: undefined }))).toBe("aa.final.awaiting"); // the assistant: no amounts
    expect(aaFinalKey(aa({ ...WAITING, status: "applied" }))).toBe("aa.final.applied");
    expect(aaFinalKey(aa({ ...WAITING, status: "accepted" }))).toBe("aa.final.accepted");
    expect(aaFinalKey(aa({ ...WAITING, status: "declined" }))).toBe("aa.final.declined");
    expect(aaFinalKey(aa(null))).toBeNull();
  });

  it("lets only the owner and the agent decide", () => {
    const all: AaBlock["actions"] = ["accept_final", "decline_final", "release"];
    expect(allowedAaActions(all, "agent")).toEqual(all);
    expect(allowedAaActions(all, "assistant")).toEqual(["release"]);
  });

  it("has EN and VI wording, without issue ids", () => {
    const keys = ["aa.final.awaiting", "aa.final.awaitingPrice", "aa.final.applied", "aa.final.accepted", "aa.final.declined",
      "aa.action.accept_final", "aa.action.decline_final", "aa.result.final_quote_not_accepted", "aa.result.final_quote_not_pending",
      "bell.event.aa_final_quote", "builder.aaFinal.awaiting", "builder.aaFinal.accept", "builder.aaFinal.decline",
      "builder.aaFinal.accepted", "builder.aaFinal.declined", "aa.provisional"];
    for (const key of keys) {
      for (const lang of ["en", "vi"] as const) {
        const text = MESSAGES[lang][key as MessageKey];
        expect(text, `${lang} ${key}`).toBeTruthy();
        expect(text).not.toMatch(/AA-\d+/);
      }
    }
  });

  it("shows both prices and the decision buttons on the Bookings tab", () => {
    const html = render(WAITING);
    expect(html).toContain('data-testid="aa-final"');
    expect(html).toContain("AA&#x27;s final price is higher: 550.00 USD (first quote 500.00 USD)");
    expect(html).toContain("Accept AA&#x27;s final price");
    expect(html).toContain("Decline (no charge)");
    expect(html).not.toContain("Confirm with AA");
    expect(render(WAITING, "agent", "vi")).toContain("Giá cuối của AA cao hơn");
    expect(render(null)).not.toContain('data-testid="aa-final"');
  });

  it("never calls the price binding", () => {
    for (const lang of ["en", "vi"] as const) {
      expect(MESSAGES[lang]["tariff.indicative" as MessageKey]).not.toMatch(/binding|ràng buộc/i);
    }
  });

  it("marks a quoted or held AA price provisional until the final price applied or was accepted", () => {
    expect(aaProvisional(aa(null))).toBe(true);
    expect(aaProvisional({ ...aa(null), sub_status: "quoted" })).toBe(true);
    expect(aaProvisional(aa(WAITING))).toBe(true); // a higher final price still waits for the agency
    expect(aaProvisional(aa({ ...WAITING, status: "applied" }))).toBe(false);
    expect(aaProvisional(aa({ ...WAITING, status: "accepted" }))).toBe(false);
    expect(aaProvisional({ ...aa(null), sub_status: null })).toBe(false); // AA confirmed: the sync clears the sub-status
    expect(aaProvisional({ ...aa(null), sub_status: "released" })).toBe(false);
    expect(aaProvisional({ ...aa(null), sub_status: "pending" })).toBe(false);
    expect(render(null)).toContain("Provisional until AA confirms");
    expect(render(null, "agent", "vi")).toContain("Giá tạm tính cho đến khi AA xác nhận");
    expect(render({ ...WAITING, status: "applied" })).not.toContain('data-testid="aa-provisional"');
  });

  it("marks a priced AA option in the builder provisional", () => {
    const tr = (key: string) => MESSAGES.en[key as MessageKey] ?? key;
    const option = (source: BuilderOption["source"], unpriced = false) =>
      ({ option_id: "o-1", source, title: "Invented Lake cruise", tier: null, aa: source === "aa" ? { unpriced } : undefined }) as unknown as BuilderOption;
    const html = (o: BuilderOption) => renderToString(createElement(OptionTitle, { option: o, editable: false, tr, onNote: async () => true }));
    expect(html(option("aa"))).toContain('data-testid="builder-option-aa-provisional"');
    expect(html(option("aa"))).toContain("Provisional until AA confirms");
    expect(html(option("aa", true))).not.toContain("builder-option-aa-provisional");
    expect(html(option("agency"))).not.toContain("builder-option-aa-provisional");
  });
});
