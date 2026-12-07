// AA-1355 (contract booking.b2b.v1 1.20, root ADR 0024 decisions 7c, 7d and 12): AA keeps the agency's hold at its
// final price until a time (the Pricing > Policy hours, never past the DMC's stated price hold). A held AA line says
// "AA holds this price until <time>; releasing the hold before then is free" in the agency timezone, and "Held until"
// shows the time of day. A confirm Booking refused with final_quote_changed reads as a clear sentence (never the raw
// code) and leaves "Confirm with AA" offered. EN and VI wording, never an issue id.
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AA_RESULT_CODES, aaResultKey, type AaBlock, type AaFinal } from "@/lib/aa";
import { MESSAGES, type MessageKey } from "@/lib/i18n";
import type { Line, TripLines } from "@/lib/ledger";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
const { LinesPanel } = await import("@/components/ledger/LinesPanel");
const { keptText } = await import("@/components/proposals/BuilderAaFinal");

const ID = "00000000-0000-4000-8000-0000000013c1";
const KEPT = "2026-12-09T03:00:00+00:00";
const FINAL: AaFinal = {
  status: "applied",
  direction: "higher",
  b2b_price: "550.00",
  b2b_provisional_price: "500.00",
  b2b_change: "50.00",
  currency: "USD",
  hold_kept_until: KEPT,
};

function render(over: Partial<AaBlock>, lang: "en" | "vi" = "en", timeZone = "Asia/Ho_Chi_Minh"): string {
  const aa: AaBlock = {
    sub_status: "held",
    tour_source_id: "T-100",
    component_kind: "trip_plan",
    currency: "USD",
    pax: { adult: 2, child: 0 },
    quote_valid_until: null,
    hold_expires_at: KEPT,
    hold_id: "h-1355",
    booking_id: null,
    from_price: null,
    below_from_price: null,
    decline_code: null,
    result_code: null,
    no_longer_offered: false,
    pending: null,
    actions: ["confirm", "release"],
    supplier: { state: "price_changed", due_at: null },
    final: FINAL,
    ...over,
  };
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
    aa,
    money: { cost: { amount: "550.00", currency: "USD" }, sell: { amount: "700.00", currency: "USD" } },
  };
  const view: TripLines = { trip_id: ID, lines: [line], base_currency: "USD", booking_validation_level: "basic", lost_reason_hint: null };
  return renderToString(createElement(LinesPanel, { tripId: ID, view, suppliers: [], role: "agent", lang, locale: "en-AU", timeZone }));
}

describe("AA hold kept after a price change", () => {
  it("says until when AA holds the price, in the agency timezone, with the time", () => {
    const html = render({});
    expect(html).toContain('data-testid="aa-final-kept"');
    expect(html).toMatch(/AA holds this price until 9 Dec 2026, 10:00/); // 03:00 UTC = 10:00 in Ho Chi Minh City
    expect(html).toContain("releasing the hold before then is free");
    expect(html).toMatch(/Held until 9 Dec 2026, 10:00/);
    expect(render({}, "vi")).toContain("AA giữ giá này đến");
  });

  it("shows the hold's own end once an extension ran it past the kept time, never two times", () => {
    const html = render({ hold_expires_at: "2026-12-12T03:00:00+00:00" });
    expect(html).toMatch(/AA holds this price until 12 Dec 2026, 10:00/);
    expect(html).not.toMatch(/AA holds this price until 9 Dec 2026/);
    expect(html).toMatch(/Held until 12 Dec 2026, 10:00/);
  });

  it("says nothing about a kept price before 1.20 or once the line is not held", () => {
    expect(render({ final: { ...FINAL, hold_kept_until: null } })).not.toContain('data-testid="aa-final-kept"');
    expect(render({ sub_status: "confirmed" as AaBlock["sub_status"] })).not.toContain('data-testid="aa-final-kept"');
  });

  it("explains a confirm refused after an unseen rise and keeps Confirm offered", () => {
    expect(AA_RESULT_CODES).toContain("final_quote_changed");
    expect(aaResultKey("final_quote_changed")).toBe("aa.result.final_quote_changed");
    const html = render({ result_code: "final_quote_changed" });
    expect(html).toContain('data-code="final_quote_changed"');
    expect(html).toContain("check it with your client, then confirm again");
    expect(html).not.toContain(">final_quote_changed<");
  });

  it("has EN and VI wording, without issue ids", () => {
    for (const key of ["aa.final.keptUntil", "aa.result.final_quote_changed", "builder.aaFinal.keptUntil"]) {
      for (const lang of ["en", "vi"] as const) {
        const text = MESSAGES[lang][key as MessageKey];
        expect(text, `${lang} ${key}`).toBeTruthy();
        expect(text).not.toMatch(/AA-\d+/);
      }
    }
  });
});

describe("AA hold kept on the builder row", () => {
  const tr = (key: string) => MESSAGES.en[key as MessageKey];
  it("adds the kept time in the agency timezone, or nothing", () => {
    const view = { status: "applied" as const, currency: "USD", hold_kept_until: KEPT };
    expect(keptText(view, tr, "en-AU", "Asia/Ho_Chi_Minh")).toMatch(/^ AA holds this price until 9 Dec 2026, 10:00/);
    expect(keptText({ ...view, hold_kept_until: null }, tr, "en-AU", "UTC")).toBe("");
    const extended = { ...view, hold_expires_at: "2026-12-12T03:00:00+00:00" };
    expect(keptText(extended, tr, "en-AU", "Asia/Ho_Chi_Minh")).toMatch(/^ AA holds this price until 12 Dec 2026, 10:00/);
    expect(keptText({ ...view, hold_expires_at: "2026-12-08T03:00:00+00:00" }, tr, "en-AU", "UTC")).toMatch(/9 Dec 2026/);
    expect(keptText(null, tr, "en-AU", "UTC")).toBe("");
  });
});
