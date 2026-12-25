// @vitest-environment jsdom
// AA-957 S262 live acceptance follow-up, A-12 Commissions: the list is the kit DataTable (a card per commission on a
// phone, with its status and its follow-up); a trip shows its dates; a receipt in another currency reads as its pair
// with the base amount and the bank reference (never "Your claim" on a received row); a written-off row shows its
// note; the filter is the kit underline tabs with the active one marked; a recorded commission says so in a page
// toast (the row may leave the filter); the forms wrap.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/app/_kit";
import { type Commission, rateText, tripWhen } from "@/lib/commissions";
import { MESSAGES } from "@/lib/i18n";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const push = vi.fn();
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push }) }));
const { COMMISSIONS_TABLE_MIN_WIDTH, CommissionsTable } = await import("@/components/commissions/CommissionsTable");
const { CommissionFilters, filterHref } = await import("@/components/commissions/CommissionFilters");
const { CommissionActions } = await import("@/components/commissions/CommissionActions");

const roots: Root[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  push.mockReset();
  refresh.mockReset();
});

async function mount(element: ReturnType<typeof createElement>): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    const root = createRoot(container);
    roots.push(root);
    root.render(element);
  });
  return container;
}

function commission(over: Partial<Commission> = {}): Commission {
  return {
    commission_id: "00000000-0000-4000-8000-00000000c001",
    trip_id: "00000000-0000-4000-8000-0000000007e1",
    trip_title: "Mekong, 3 nights",
    trip_stage: "booked",
    trip_start_date: "2026-11-12",
    trip_end_date: "2026-11-15",
    trip_month: null,
    booking_line_id: "00000000-0000-4000-8000-0000000001a1",
    line_title: "River cruise 2D1N",
    line_status: "confirmed",
    service_from: "2026-11-12",
    service_to: "2026-11-13",
    agency_supplier_id: "00000000-0000-4000-8000-000000000005",
    supplier_name: "Lotus River Cruises",
    status: "expected",
    due_on: "2026-11-25",
    overdue: false,
    days_overdue: 0,
    claimed_at: null,
    claim_ref: null,
    close_reason: null,
    note: null,
    keep_on_cancel: false,
    commission_expected: { amount: "50.00", currency: "USD", amount_base: "50.00", base_currency: "USD" },
    commission_received: null,
    ...over,
  };
}

const RECEIVED = commission({
  status: "received",
  claim_ref: "LT-INV-001",
  commission_received: {
    amount: "46.00",
    currency: "EUR",
    received_on: "2026-10-28",
    reference: "BANK-REF-77",
    amount_base: "50.00",
    base_currency: "USD",
    fx: { rate: "1.0869565217", rate_date: "2026-10-28", source: "platform_daily", basis: "receipt_date", stale_days: 0 },
    short_amount: null,
    fx_difference_base: null,
  },
});

describe("helpers", () => {
  it("reads a rate as its pair, rounded", () => {
    expect(rateText("1.0869565217", "EUR", "USD")).toBe("1 EUR = 1.0870 USD");
    // In the page locale, as the amounts beside it (formatAmount).
    expect(rateText("1.0869565217", "EUR", "USD", "en-AU")).toBe("1 EUR = 1.0870 USD");
    expect(rateText("1.0869565217", "EUR", "USD", "vi-VN")).toBe("1 EUR = 1,0870 USD");
    expect(rateText("25400", "USD", "VND", "vi-VN")).toBe(`1 USD = ${(25400).toLocaleString("vi-VN", { minimumFractionDigits: 4 })} VND`);
  });
  it("tells a trip by its dates, else its month", () => {
    expect(tripWhen(commission(), "en-AU")).toBe("12 Nov – 15 Nov 2026");
    expect(tripWhen(commission({ trip_start_date: null, trip_end_date: null, trip_month: "2026-12-01" }), "en-AU")).toBe("Dec 2026");
    expect(tripWhen(commission({ trip_start_date: null, trip_end_date: null }), "en-AU")).toBe("");
  });
  it("keeps each filter on its own URL", () => {
    expect(filterHref("open")).toBe("/commissions");
    expect(filterHref("received")).toBe("/commissions?status=received");
  });
});

describe("the list", () => {
  const html = renderToString(
    createElement(ToastProvider, null, createElement(CommissionsTable, {
      commissions: [RECEIVED, commission({ commission_id: "c2", status: "written_off", close_reason: "too_small", note: "Not worth chasing the boat school" })],
      base: "USD",
      lang: "en",
      locale: "en-AU",
    })),
  );
  it("shows the receipt's pair, base amount and bank reference, and no claim line on a received row", () => {
    expect(html).toContain("1 EUR = 1.0870 USD on 28 Oct 2026 (the day it arrived)");
    expect(html).toContain("Counts as 50.00 USD");
    expect(html).toContain("Bank reference: BANK-REF-77");
    expect(html).not.toContain("Your claim");
    expect(html).not.toContain("1.0869565217");
  });
  it("shows the write-off's note and the trip's dates", () => {
    expect(html).toContain("Note: Not worth chasing the boat school");
    expect(html).toContain("Too small to chase");
    expect(html).toContain("12 Nov – 15 Nov 2026");
  });
  it("is the kit table, with a follow-up column and a row per commission", () => {
    expect(html).toContain('data-testid="kit-datatable-body"');
    expect((html.match(/data-testid="commission-row"/g) ?? []).length).toBe(2);
    expect(html).toContain(MESSAGES.en["commission.col.actions"]);
  });
  it("fits five columns in the content width of every desktop window, so the follow-up stays in view", () => {
    // globals.css: sidebar 240 px from 900 px up, main padding 24 px each side; a scrollbar takes up to ~17 px.
    // Below 900 px the sidebar is a drawer (padding 16 px), below 768 px the kit shows cards.
    const content = (viewport: number) => viewport - (viewport >= 900 ? 240 + 48 : 32) - 17;
    for (const viewport of [768, 899, 900, 1024, 1280]) {
      expect(COMMISSIONS_TABLE_MIN_WIDTH, `${viewport} px`).toBeLessThanOrEqual(content(viewport));
    }
    const headers = [...html.matchAll(/<th\b/g)].length;
    expect(headers).toBe(5);
    for (const key of ["commissions.col.supplier", "commissions.col.trip", "commissions.col.amount", "commissions.col.status", "commission.col.actions"] as const) {
      expect(html).toContain(MESSAGES.en[key]);
    }
    expect(html).toContain('data-testid="commission-due"');
    expect(html).toContain(`min-width:${COMMISSIONS_TABLE_MIN_WIDTH}px`);
  });
  it("keeps the claim on a claimed row", () => {
    const claimed = renderToString(
      createElement(ToastProvider, null, createElement(CommissionsTable, { commissions: [commission({ status: "claimed", claim_ref: "LT-INV-002" })], base: "USD", lang: "vi", locale: "vi-VN" })),
    );
    expect(claimed).toContain(`${MESSAGES.vi["commission.claimRefShown"].replace("{ref}", "LT-INV-002")}`);
  });
});

describe("filter tabs", () => {
  // AA-1237: the kit link tabs (Tabs variant="links"): each filter is a link to its own URL, the active one current.
  it("marks the active filter and links each one to its URL", async () => {
    const c = await mount(createElement(CommissionFilters, { active: "received", lang: "en" }));
    const current = c.querySelector('nav[data-testid=commissions-filters] a[aria-current="page"]')!;
    expect(current.textContent).toBe("Received");
    const links = [...c.querySelectorAll<HTMLAnchorElement>("nav[data-testid=commissions-filters] a")];
    expect(links.length).toBe(6);
    expect(links.find((a) => a.textContent === "Overdue")!.getAttribute("href")).toBe("/commissions?status=overdue");
  });
});

describe("follow-up", () => {
  it("says 'Commission recorded' in a page toast that outlives the row; a refusal stays by the form", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: "received" }), { status: 200, headers: { "Content-Type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ detail: "fx_rate_missing" }), { status: 409, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const c = await mount(createElement(ToastProvider, null, createElement(CommissionActions, { commission: commission({ status: "claimed" }), lang: "en", locale: "en-AU" })));
    // AA-1334: a claimed commission's one button is "Record received"; the form is in a drawer, the confirm names it all.
    const receive = async () => {
      await act(async () => [...c.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Record received")!.click());
      const form = document.querySelector<HTMLFormElement>("[data-testid=commission-drawer] [data-testid=commission-receive-form]")!;
      // Wraps at phone width: the amount / currency row wraps and every field may shrink.
      expect(form.querySelector<HTMLElement>("div[style*='flex-wrap']")).not.toBeNull();
      const sentBefore = fetchMock.mock.calls.length;
      await act(async () => form.requestSubmit());
      expect(fetchMock.mock.calls.length).toBe(sentBefore);
      const dialog = document.querySelector("[data-testid=commission-receive-confirm]")!;
      expect(dialog.textContent).toContain("50.00 USD");
      expect(dialog.textContent).toContain("Lotus River Cruises");
      await act(async () => [...dialog.querySelectorAll("button")].at(-1)!.click());
    };
    await receive();
    expect(refresh).toHaveBeenCalled();
    expect(document.body.textContent).toContain("Commission recorded");
    expect(document.querySelector("[data-testid=commission-drawer]")).toBeNull();
    await receive();
    expect(document.querySelector("[data-testid=commission-drawer] [data-testid=commission-error]")!.textContent).toBe(MESSAGES.en["commission.error.fx_rate_missing"]);
  });
});
