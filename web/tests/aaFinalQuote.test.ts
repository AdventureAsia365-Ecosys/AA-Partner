// AA-1359 (Jira PR-33 rule R3): every AA price is provisional until AA confirms. AA's final price (from its suppliers'
// confirmed nets) applies at once, up or down (business owner decision D4b = C): an AA line says "AA updated the price
// after the supplier confirmed: +50.00 USD (first quote 500.00 USD, now 550.00 USD)" (only the direction for a role
// that does not see AA's prices), offers no accept / decline and keeps "Confirm with AA"; EN and VI wording, never an
// issue id; the builder row tells a sent version's agency the same. A quoted or held AA line and a priced AA option in
// the builder say "Provisional until AA confirms" until AA's final price applied. The legal guard: a rise after the hold
// above Booking's policy value adds "you may cancel this AA booking at no charge" on the line and the builder row.
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { aaFinalKey, aaFreeCancel, aaProvisional, signedChange, type AaBlock, type AaFinal } from "@/lib/aa";
import type { BuilderOption } from "@/lib/builder";
import { MESSAGES, type MessageKey } from "@/lib/i18n";
import type { Line, TripLines } from "@/lib/ledger";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
const { LinesPanel } = await import("@/components/ledger/LinesPanel");
const { OptionTitle } = await import("@/components/proposals/OptionTitle");
const { amounts, freeCancelText, repriced } = await import("@/components/proposals/BuilderAaFinal");

const ID = "00000000-0000-4000-8000-0000000013b9";
const HIGHER: AaFinal = {
  status: "applied",
  direction: "higher",
  b2b_price: "550.00",
  b2b_provisional_price: "500.00",
  b2b_change: "50.00",
  currency: "USD",
};
const LOWER: AaFinal = { ...HIGHER, direction: "lower", b2b_price: "470.00", b2b_change: "-30.00" };
const FREE: AaFinal = { ...HIGHER, free_cancel: true, b2b_increase_pct: "10", free_cancel_above_pct: "8" };

function aa(final: AaFinal | null, actions: AaBlock["actions"] = ["confirm", "release"]): AaBlock {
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
  it("names a key with the amounts, else the direction", () => {
    expect(aaFinalKey(aa(HIGHER))).toBe("aa.final.changed");
    const stripped = { ...HIGHER, b2b_price: undefined, b2b_provisional_price: undefined, b2b_change: undefined };
    expect(aaFinalKey(aa(stripped))).toBe("aa.final.higher"); // the assistant: no amounts
    expect(aaFinalKey(aa({ ...stripped, direction: "lower" }))).toBe("aa.final.lower");
    expect(aaFinalKey(aa({ ...stripped, direction: null }))).toBe("aa.final.unchanged");
    expect(aaFinalKey(aa(null))).toBeNull();
  });

  it("signs the change", () => {
    expect(signedChange("50.00", "USD")).toBe("+50.00 USD");
    expect(signedChange("-30.00", "USD")).toBe("-30.00 USD");
    expect(signedChange("0.00", "USD")).toBe("0.00 USD");
    expect(signedChange(null, "USD")).toBe("");
  });

  it("has EN and VI wording, without issue ids", () => {
    const keys = ["aa.final.changed", "aa.final.higher", "aa.final.lower", "aa.final.unchanged", "bell.event.aa_final_quote",
      "bell.event.aa_final_price", "builder.aaFinal.changed", "builder.aaFinal.updated", "aa.provisional",
      "aa.final.freeCancel", "aa.final.freeCancelPlain", "builder.aaFinal.freeCancel", "bell.event.aa_free_cancel"];
    for (const key of keys) {
      for (const lang of ["en", "vi"] as const) {
        const text = MESSAGES[lang][key as MessageKey];
        expect(text, `${lang} ${key}`).toBeTruthy();
        expect(text).not.toMatch(/AA-\d+/);
      }
    }
    for (const gone of ["aa.action.accept_final", "aa.action.decline_final", "builder.aaFinal.accept"]) {
      expect(MESSAGES.en[gone as MessageKey]).toBeUndefined(); // no acceptance step (D4b = C)
    }
  });

  it("tells the agency the change on the Bookings tab, with no decision to take", () => {
    const html = render(HIGHER);
    expect(html).toContain('data-testid="aa-final"');
    expect(html).toContain("AA updated the price after the supplier confirmed: +50.00 USD (first quote 500.00 USD, now 550.00 USD)");
    expect(html).toContain("Confirm with AA");
    expect(html).not.toMatch(/Accept AA|Decline/);
    expect(render(LOWER)).toContain("-30.00 USD (first quote 500.00 USD, now 470.00 USD)");
    expect(render(HIGHER, "agent", "vi")).toContain("AA cập nhật giá sau khi nhà cung cấp xác nhận: +50.00 USD");
    expect(render(null)).not.toContain('data-testid="aa-final"');
  });

  it("tells a sent builder version the change, formatted", () => {
    const p = { status: "sent", hold_final_status: "applied" } as Parameters<typeof repriced>[0];
    expect(repriced(p)).toBe(true);
    expect(repriced({ ...p, status: "accepted" })).toBe(false);
    expect(repriced({ ...p, hold_final_status: null })).toBe(false);
    const view = { status: "applied" as const, direction: "higher" as const, b2b_total: "550.00", b2b_provisional_total: "500.00", b2b_change: "50.00", currency: "USD" };
    const shown = amounts(view, "USD", "en-AU");
    expect(shown?.change.startsWith("+")).toBe(true);
    expect(shown?.price).toContain("550");
    expect(amounts({ ...view, b2b_change: "-30.00" }, "USD", "en-AU")?.change.startsWith("+")).toBe(false);
    expect(amounts({ ...view, b2b_total: null }, "USD", "en-AU")).toBeNull(); // the assistant: the sentence alone
  });

  it("tells the agency it may cancel at no charge after a rise above the policy", () => {
    expect(aaFreeCancel(aa(HIGHER))).toBeNull();
    expect(aaFreeCancel(aa({ ...FREE, free_cancel: false }))).toBeNull();
    expect(aaFreeCancel(aa(FREE))).toEqual({ key: "aa.final.freeCancel", vars: { increase: "10%", limit: "8%" } });
    expect(aaFreeCancel(aa({ ...FREE, b2b_increase_pct: undefined }))?.key).toBe("aa.final.freeCancelPlain"); // the assistant
    const html = render(FREE);
    expect(html).toContain('data-testid="aa-free-cancel"');
    expect(html).toContain("price rose 10% after your hold, above 8%: you may cancel this AA booking at no charge");
    expect(render(FREE, "agent", "vi")).toContain("bạn được huỷ booking AA này miễn phí");
    expect(render(HIGHER)).not.toContain('data-testid="aa-free-cancel"');
    const tr = (key: string) => MESSAGES.en[key as MessageKey] ?? key;
    const view = { status: "applied" as const, currency: "USD", free_cancel: true, free_cancel_above_pct: "8" };
    expect(freeCancelText(view, tr)).toBe("The rise after the hold is above 8%: you may cancel the AA booking at no charge.");
    expect(freeCancelText({ ...view, free_cancel: false }, tr)).toBeNull();
    expect(freeCancelText(null, tr)).toBeNull();
  });

  it("never calls the price binding", () => {
    for (const lang of ["en", "vi"] as const) {
      expect(MESSAGES[lang]["tariff.indicative" as MessageKey]).not.toMatch(/binding|ràng buộc/i);
    }
  });

  it("marks a quoted or held AA price provisional until the final price applied", () => {
    expect(aaProvisional(aa(null))).toBe(true);
    expect(aaProvisional({ ...aa(null), sub_status: "quoted" })).toBe(true);
    expect(aaProvisional(aa(HIGHER))).toBe(false);
    expect(aaProvisional(aa(LOWER))).toBe(false);
    expect(aaProvisional({ ...aa(null), sub_status: null })).toBe(false); // AA confirmed: the sync clears the sub-status
    expect(aaProvisional({ ...aa(null), sub_status: "released" })).toBe(false);
    expect(aaProvisional({ ...aa(null), sub_status: "pending" })).toBe(false);
    expect(render(null)).toContain("Provisional until AA confirms");
    expect(render(null, "agent", "vi")).toContain("Giá tạm tính cho đến khi AA xác nhận");
    expect(render(HIGHER)).not.toContain('data-testid="aa-provisional"');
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
