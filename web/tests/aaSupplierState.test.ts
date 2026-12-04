// AA-1357 (Jira PR-33 pipeline steps 1 to 3): an AA line says what AA's suppliers answered before the agency quotes —
// "Waiting for supplier · due <time>" in the agency timezone, then confirmed / new price / declined; nothing when no
// supplier was asked or every request was withdrawn; EN and VI for every state; never an issue id.
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AA_SUPPLIER_STATES, aaSupplierKey, type AaBlock, type AaSupplier } from "@/lib/aa";
import { MESSAGES, type MessageKey } from "@/lib/i18n";
import type { Line, TripLines } from "@/lib/ledger";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
const { LinesPanel } = await import("@/components/ledger/LinesPanel");

const ID = "00000000-0000-4000-8000-0000000013a7";
const DUE = "2026-12-05T07:00:00+00:00";

function aa(supplier: AaSupplier | null | undefined): AaBlock {
  return {
    sub_status: "quoted",
    tour_source_id: "T-100",
    component_kind: "trip_plan",
    currency: "USD",
    pax: { adult: 2, child: 0 },
    quote_valid_until: "2026-12-04T00:00:00+00:00",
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
    supplier,
  };
}

function render(supplier: AaSupplier | null, lang: "en" | "vi" = "en", timeZone = "Asia/Ho_Chi_Minh"): string {
  const line: Line = {
    booking_line_id: ID,
    trip_id: ID,
    supplier_kind: "aa",
    agency_supplier_id: ID,
    supplier_name: "Adventure Asia",
    status: "planning",
    aa_sub_status: "quoted",
    title: "Mekong Delta 3 days",
    confirmation_no: null,
    service_from: "2026-12-20",
    service_to: "2026-12-22",
    collect: "agency",
    confirm_class: null,
    visible_to_travelers: false,
    confirmed_at: null,
    read_only: true,
    aa: aa(supplier),
    money: { cost: { amount: "1000.00", currency: "USD" }, sell: { amount: "1500.00", currency: "USD" } },
  };
  const view: TripLines = { trip_id: ID, lines: [line], base_currency: "USD", booking_validation_level: "basic", lost_reason_hint: null };
  return renderToString(
    createElement(LinesPanel, { tripId: ID, view, suppliers: [], role: "agent", lang, locale: "en-AU", timeZone }),
  );
}

describe("AA line supplier state", () => {
  it("names a key per state and nothing when no supplier was asked", () => {
    expect(aaSupplierKey(aa({ state: "waiting", due_at: DUE }))).toBe("aa.supplier.waitingDue");
    expect(aaSupplierKey(aa({ state: "waiting", due_at: null }))).toBe("aa.supplier.waiting");
    expect(aaSupplierKey(aa({ state: "confirmed", due_at: null }))).toBe("aa.supplier.confirmed");
    expect(aaSupplierKey(aa({ state: "price_changed", due_at: null }))).toBe("aa.supplier.price_changed");
    expect(aaSupplierKey(aa({ state: "declined", due_at: null }))).toBe("aa.supplier.declined");
    expect(aaSupplierKey(aa({ state: "not_requested", due_at: null }))).toBeNull();
    expect(aaSupplierKey(aa(null))).toBeNull();
    expect(aaSupplierKey(aa(undefined))).toBeNull();
    expect(aaSupplierKey(aa({ state: "later_state" as AaSupplier["state"], due_at: null }))).toBeNull();
  });

  it("has EN and VI wording for every state, without issue ids", () => {
    const keys = ["aa.supplier.waiting", "aa.supplier.waitingDue", ...AA_SUPPLIER_STATES.filter((s) => s !== "waiting" && s !== "not_requested").map((s) => `aa.supplier.${s}`)];
    for (const key of keys) {
      for (const lang of ["en", "vi"] as const) {
        const text = MESSAGES[lang][key as MessageKey];
        expect(text, `${lang} ${key}`).toBeTruthy();
        expect(text).not.toMatch(/AA-\d+/);
      }
    }
    expect(MESSAGES.en["aa.supplier.waitingDue" as MessageKey]).toContain("{due}");
    expect(MESSAGES.vi["aa.supplier.waitingDue" as MessageKey]).toContain("{due}");
  });

  it("shows 'Waiting for supplier' with the due time in the agency timezone on the Bookings tab", () => {
    const html = render({ state: "waiting", due_at: DUE });
    expect(html).toContain('data-testid="aa-supplier"');
    expect(html).toContain('data-state="waiting"');
    expect(html).toContain("Waiting for supplier · due 5 Dec 2026, 2:00");  // 07:00 UTC = 14:00 in Vietnam
    expect(render({ state: "waiting", due_at: DUE }, "vi")).toContain("Đang chờ nhà cung cấp · hạn");
  });

  it("shows the answer once the supplier answered, and nothing without a request", () => {
    expect(render({ state: "declined", due_at: null })).toContain("Supplier declined");
    const priceChanged = render({ state: "price_changed", due_at: null });
    expect(priceChanged).toContain("Supplier confirmed at a new price");
    expect(priceChanged).toContain("AA prices the final quote"); // AA-1359; not "ask for a new quote": a requote reuses the request
    expect(priceChanged).not.toContain("new quote");
    expect(render({ state: "not_requested", due_at: null })).not.toContain('data-testid="aa-supplier"');
    expect(render(null)).not.toContain('data-testid="aa-supplier"');
  });
});
