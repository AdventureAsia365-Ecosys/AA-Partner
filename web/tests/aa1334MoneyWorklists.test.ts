// @vitest-environment jsdom
// AA-1334: the money worklists. Aging tabs and per-currency totals, the ledger's addresses and trip totals, the words of
// a cancelled AA booking, one header for the two commission lists by role, and the confirm step of every money decision:
// it names the amount, the currency and the client or partner, nothing is sent before it, and a refusal shows beside
// the button.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
Element.prototype.scrollIntoView = () => {}; // jsdom has none (the kit row menu calls it)
const nav = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav, usePathname: () => "/payments", useSearchParams: () => new URLSearchParams() }));
const sent: { method: string; path: string; body: unknown }[] = [];
let answer: unknown = { ok: true, data: {} };
vi.mock("@/lib/bffClient", () => ({
  bffSend: vi.fn(async (method: string, path: string, body: unknown) => {
    sent.push({ method, path, body });
    return answer;
  }),
  bffDownload: vi.fn(),
}));

const { ToastProvider } = await import("@/app/_kit");
const { bucketLabel, ReceivableFilters } = await import("@/components/invoices/ReceivablesTable");
const { RefundsPanel } = await import("@/components/invoices/RefundsPanel");
const { InvoicesPanel } = await import("@/components/invoices/InvoicesPanel");
const { PartnerCommissionsTable } = await import("@/components/partners/PartnerCommissionsTable");
const { AaBookingsTable } = await import("@/components/finance/AaAccountTables");
const { CommissionActions } = await import("@/components/commissions/CommissionActions");
const { CommissionsHeader } = await import("@/components/commissions/CommissionsHeader");
const { aaCheck, filterAaBookings, owedToAa } = await import("@/lib/finance");
const { owedTotals } = await import("@/lib/invoices");
const { ledgerHref, sellTotals } = await import("@/lib/ledger");
const { totalsOf } = await import("@/lib/partners");
import type { AaBookingRow, AaInvoiceRow } from "@/lib/finance";
import type { Invoice, RefundRequest } from "@/lib/invoices";
import type { Line } from "@/lib/ledger";
import type { PartnerCommission } from "@/lib/partners";
import type { Commission } from "@/lib/commissions";

const ID = "00000000-0000-4000-8000-000000000001";
const TRIP = "00000000-0000-4000-8000-000000000002";
const REFUSED = { ok: false, status: 409, detail: "something_new" };

let root: Root | null = null;
beforeEach(() => {
  sent.length = 0;
  answer = { ok: true, data: {} };
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

async function mount(element: ReturnType<typeof createElement>): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(ToastProvider, null, element)));
  return host;
}
const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid=${testId}]`);
const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click());
const press = (label: string, inside: ParentNode = document) => click([...inside.querySelectorAll("button")].find((b) => b.textContent === label));
/** Reads the open confirm, then confirms it with its last button. */
async function confirmed(testId: string, ...words: string[]) {
  expect(sent).toHaveLength(0);
  const dialog = q(testId)!;
  for (const w of words) expect(dialog.textContent).toContain(w);
  await click([...dialog.querySelectorAll("button")].at(-1));
}
async function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const AGING = [
  { key: "not_due", from_day: 0, to_day: 0, count: 2, totals: [{ currency: "USD", amount: "100.10" }] },
  { key: "d1", from_day: 1, to_day: 30, count: 1, totals: [{ currency: "EUR", amount: "40.00" }] },
  { key: "d31", from_day: 31, to_day: null, count: 3, totals: [{ currency: "USD", amount: "0.20" }] },
];

describe("receivables aging", () => {
  it("names a bucket by its own days", () => {
    expect(AGING.map((b) => bucketLabel(b, "en"))).toEqual(["Not due yet", "1–30 days late", "Over 30 days late"]);
  });
  it("adds up what is owed per currency, for all buckets or one", () => {
    expect(owedTotals(AGING, null)).toEqual([{ currency: "EUR", amount: "40.00" }, { currency: "USD", amount: "100.30" }]);
    expect(owedTotals(AGING, "d1")).toEqual([{ currency: "EUR", amount: "40.00" }]);
  });
  it("draws counted tabs, and only the statuses for an API without aging", () => {
    const html = renderToString(createElement(ReceivableFilters, { status: null, bucket: "d1", aging: AGING, counts: { unpaid: 6, draft: 1 }, lang: "en" }));
    expect(html).toContain('href="/payments?bucket=d31"');
    expect(html).toMatch(/href="\/payments\?bucket=d1"[^>]*aria-current="page"|aria-current="page"[^>]*href="\/payments\?bucket=d1"/);
    const old = renderToString(createElement(ReceivableFilters, { status: "paid", lang: "en" }));
    expect(old).not.toContain("bucket=");
    expect(old.match(/<a /g)).toHaveLength(4);
  });
});

const REFUND: RefundRequest = {
  refund_id: ID, invoice_id: ID, payment_id: ID, amount: "540.00", currency: "USD", reason: "Storm", status: "approved", requested_by: "m-1",
  decided_by: "m-2", decided_at: null, decision_note: null, executed_at: null, trip_id: TRIP, trip_title: "Reef week", invoice_number: "INV-7", client_name: "Nora Vale",
};

describe("the decisions strip", () => {
  it("is one quiet line when nothing waits", async () => {
    await mount(createElement(RefundsPanel, { refunds: [], role: "owner", lang: "en", locale: "en-AU" }));
    expect(q("refund-requests")!.textContent).toBe("No refund is waiting for a decision.");
  });
  it("confirms a returned refund with amount and client, and keeps a refusal beside the button", async () => {
    await mount(createElement(RefundsPanel, { refunds: [REFUND], role: "owner", lang: "en", locale: "en-AU" }));
    expect(q("refund-client")!.textContent).toContain("Nora Vale");
    await press("Mark refunded");
    answer = REFUSED;
    await act(async () => (q("refund-execute-form") as HTMLFormElement).requestSubmit());
    await confirmed("refund-execute-confirm", "540.00 USD", "Nora Vale");
    expect(sent[0].path).toBe(`refund-requests/${ID}/execute`);
    expect(q("refund-request")!.contains(q("refund-error"))).toBe(true);
  });
});

const INVOICE = {
  invoice_id: ID, trip_id: TRIP, kind: "balance", status: "open", number: "INV-7", schedule_id: null, proposal_id: null, currency: "USD", subtotal_amount: "900.00",
  tax_amount: "0.00", total_amount: "900.00", tax_rate: "0", tax_label: "Tax", tax_inclusive: false, memo: null, due_on: "2031-03-01", issue_date: "2031-02-01", issued_at: null,
  paid_at: null, voided_at: null, void_reason: null, created_at: "2031-02-01T00:00:00Z", actions: ["void", "record_payment"], balance_amount: "900.00", paid_amount: "0.00",
  refunded_amount: "0.00", payments: [], refund_requests: [],
} as Invoice;
const panel = (inv: Invoice) =>
  createElement(InvoicesPanel, { tripId: TRIP, invoices: [inv], schedule: [], role: "owner", lang: "en", locale: "en-AU", timeZone: "UTC", client: "Nora Vale" });

describe("the trip's invoices", () => {
  it("voids only with a reason, after a confirm that names invoice, amount and client", async () => {
    await mount(panel(INVOICE));
    await press("Void");
    const dialog = q("invoice-void-confirm")!;
    expect([...dialog.querySelectorAll("button")].at(-1)!.disabled).toBe(true);
    await type(dialog.querySelector("textarea")!, "Raised twice");
    answer = REFUSED;
    await confirmed("invoice-void-confirm", "INV-7", "900.00 USD", "Nora Vale");
    expect(sent).toEqual([{ method: "POST", path: `invoices/${ID}/void`, body: { reason: "Raised twice" } }]);
    expect(q("invoice-row")!.contains(q("invoice-error"))).toBe(true);
    expect(q("invoice-message")).toBeNull();
  });
  it("records a payment after a confirm", async () => {
    await mount(panel(INVOICE));
    await press("Record payment");
    await act(async () => (q("payment-form") as HTMLFormElement).requestSubmit());
    await confirmed("payment-confirm", "900.00 USD", "Nora Vale", "INV-7");
    expect(sent[0]).toMatchObject({ path: `invoices/${ID}/payments`, body: { amount: "900.00" } });
  });
  it("refuses a client's claim only after a confirm", async () => {
    await mount(panel({ ...INVOICE, status: "payment_claimed", actions: ["reject_claim"] }));
    await press("Not received");
    await confirmed("invoice-reject-claim-confirm", "900.00 USD", "Nora Vale");
    expect(sent[0].path).toBe(`invoices/${ID}/reject-claim`);
  });
});

describe("the ledger by trip", () => {
  it("keeps the defaults out of the address", () => {
    expect(ledgerHref({ status: "active", q: "", page: 1 })).toBe("/bookings");
    expect(ledgerHref({ status: "all", q: "reef lodge", page: 3 })).toBe("/bookings?status=all&q=reef+lodge&page=3");
  });
  it("totals a trip per currency without its cancelled lines", () => {
    const line = (status: string, amount: string, currency: string) => ({ status, money: { sell: { amount, currency } } }) as Line;
    expect(sellTotals([line("confirmed", "10.10", "USD"), line("planning", "0.20", "USD"), line("cancelled", "99.00", "USD"), line("requested", "5.00", "EUR")])).toEqual([
      { currency: "USD", amount: "10.30" },
      { currency: "EUR", amount: "5.00" },
    ]);
  });
});

const AA: AaBookingRow = {
  booking_line_id: ID, trip_id: TRIP, trip_title: "Reef week", trip_start_date: "2031-03-01", title: "Ridge walk 3 days", status: "confirmed", aa_sub_status: null,
  booking_id: "11111111-2222", hold_id: null, service_from: null, quoted_b2b: { amount: "300.00", currency: "USD" }, booking_quoted_b2b: null, booking_lines: 1, invoiced_b2b: null, mismatch: false,
};

describe("My account with AA", () => {
  it("never says Not invoiced yet about a cancelled booking", () => {
    const billed = { amount: "300.00", currency: "USD", complete: true, invoices: ["X"] };
    expect(aaCheck(AA).key).toBe("aaBookings.notInvoiced");
    expect(aaCheck({ ...AA, status: "cancelled" }).key).toBe("money.aa.cancelledNoInvoice");
    expect(aaCheck({ ...AA, status: "cancelled", invoiced_b2b: billed })).toEqual({ key: "money.aa.cancelledInvoiced", warn: true });
    expect(aaCheck({ ...AA, invoiced_b2b: billed, mismatch: true }).key).toBe("aaBookings.mismatch");
    const html = renderToString(createElement(AaBookingsTable, { bookings: [{ ...AA, status: "cancelled" }], lang: "en", locale: "en-AU" }));
    expect(html).toContain("Cancelled, nothing invoiced");
    expect(html).not.toContain("Not invoiced yet");
  });
  it("splits live from cancelled bookings and adds up open invoices only", () => {
    const rows = [AA, { ...AA, status: "cancelled" }];
    expect((["active", "cancelled", "all"] as const).map((f) => filterAaBookings(rows, f).length)).toEqual([1, 1, 2]);
    const inv = (status: string, b2b_balance: string, currency: string) => ({ status, b2b_balance, currency }) as AaInvoiceRow;
    expect(owedToAa([inv("issued", "10.50", "USD"), inv("issued", "0.50", "USD"), inv("void", "70.00", "USD"), inv("paid", "0.00", "EUR")])).toEqual({
      open: 2,
      amounts: [{ currency: "USD", amount: "11.00" }],
    });
  });
});

describe("commissions and partners", () => {
  const header = (role: "owner" | "assistant") => renderToString(createElement(CommissionsHeader, { active: "partners", ctx: { role, me: {} }, lang: "en" }));
  it("share one header with two tabs; an assistant sees Partners alone", () => {
    expect(header("owner")).toContain('href="/commissions"');
    expect(header("owner")).toContain("Commissions and partners");
    expect(header("assistant")).not.toContain("commissions-sections");
  });
  it("shows only the totals the filter covers", () => {
    expect(totalsOf("open")).toEqual(["accrued", "approved"]);
    expect(totalsOf("paid")).toEqual(["paid"]);
    expect(totalsOf("cancelled")).toEqual([]);
  });
  it("pays a partner after a confirm with amount, partner and trip", async () => {
    const item = {
      partner_commission_id: ID, trip_id: TRIP, trip_ref: "7e1", trip_title: "Reef week", trip_stage: "booked", start_date: null, sales_partner_id: "p1", commission_type: "percent",
      rate: "10", basis: "sell", basis_amount: "900.00", pax: null, amount: "90.00", currency: "USD", amount_base: null, base_currency: null, due_on: null, overdue: false,
      approved_at: null, paid_on: null, payout_ref: null, cancel_reason: null, status: "approved",
    } as unknown as PartnerCommission;
    await mount(createElement(PartnerCommissionsTable, { items: [item], names: { p1: "Harbour Desk" }, owner: true, lang: "en", locale: "en-AU" }));
    expect(q("partner-commission-row")!.textContent).toContain("Reef week");
    await click(q("partner-commission-pay"));
    await press("Mark paid", q("partner-pay-drawer")!);
    answer = REFUSED;
    await confirmed("partner-commission-pay-confirm", "90.00 USD", "Harbour Desk", "Reef week");
    expect(sent[0].path).toBe(`partner-commissions/${ID}/pay`);
    expect(q("partner-pay-drawer")!.contains(q("partner-commission-error"))).toBe(true);
  });
  it("writes a supplier commission off from the row menu, after a confirm", async () => {
    const c = {
      commission_id: ID, trip_id: TRIP, trip_title: "Reef week", supplier_name: "Pine Lodge", status: "expected", due_on: "2031-03-01",
      commission_expected: { amount: "25.00", currency: "EUR" },
    } as Commission;
    const host = await mount(createElement(CommissionActions, { commission: c, lang: "en", locale: "en-AU" }));
    expect(host.querySelectorAll("button")).toHaveLength(2); // the next step (claim) and the menu
    await click(host.querySelectorAll("button")[1]);
    await press("Write off");
    await act(async () => (q("commission-write-off-form") as HTMLFormElement).requestSubmit());
    await confirmed("commission-write-off-confirm", "25.00 EUR", "Pine Lodge", "Reef week");
    expect(sent[0].path).toBe(`commissions/${ID}/write-off`);
  });
  it("says that a written-off commission has no known amount", async () => {
    const c = { commission_id: ID, trip_id: TRIP, trip_title: "Reef week", supplier_name: "Pine Lodge", status: "expected", due_on: "2031-03-01", commission_expected: null } as unknown as Commission;
    const host = await mount(createElement(CommissionActions, { commission: c, lang: "en", locale: "en-AU" }));
    await click(host.querySelectorAll("button")[1]);
    await press("Write off");
    await act(async () => (q("commission-write-off-form") as HTMLFormElement).requestSubmit());
    await confirmed("commission-write-off-confirm", "Pine Lodge (amount not known)");
  });
});
