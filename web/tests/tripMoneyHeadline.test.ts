// @vitest-environment jsdom
// AA-1355: the trip's Money card while the agreed price is not fully invoiced (the sample trip: accepted 5,923.00 USD,
// AA 5,205.21, deposit 1,776.90), "Not known yet" when something is missing, today's card when all is invoiced or the API
// is older, and the header of an accepted builder version whose AA price changed. English and Vietnamese.
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { BuilderView } from "@/lib/builder";
import { headlineOf, type TripPnl } from "@/lib/finance";
import type { Lang } from "@/lib/i18n";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
const { TripMoneyCard } = await import("@/components/finance/TripMoneyCard");
const { BuilderPage } = await import("@/components/proposals/BuilderPage");
const { ToastProvider } = await import("@/app/_kit");

const ID = "00000000-0000-4000-8000-000000001355";

const DEPOSIT_ONLY: TripPnl = {
  trip_id: ID, base_currency: "USD", pax: 2,
  revenue: { sales_base: "1776.90", service_fees_base: "0.00", cancellation_fees_base: "0.00", cancellation_charged: false, refunds_base: "0.00", total_base: "1776.90" },
  costs: {
    aa_quoted_base: "5205.21", aa_base: "5205.21", agency_planned_base: "0.00", agency_base: "0.00", variance_base: null,
    cancellation_base: "0.00", departure_base: "0.00", partner_commission_base: "0.00", total_base: "5205.21",
  },
  commission_income_base: "0.00", margin_base: "-3428.31", margin_pct: "-192.94", margin_per_pax_base: "-1714.16",
  counts: { lines_confirmed: 1, lines_planning: 0, lines_billed: 0, lines_other_base: 0, aa_lines_invoiced: 0, aa_lines_mismatch: 0, departure_costs: 0, revenue_unconverted: 0 },
  notes: [],
  headline: { basis: "expected", revenue_base: "5923.00", cost_base: "5205.21", margin_base: "717.79", margin_pct: "12.12", margin_per_pax_base: "358.90" },
  agreed: { currency: "USD", total_amount: "5923.00", open_amount: "4146.10", open_base: "4146.10", planned_cost_base: "0.00" },
  group_code: null, departure_refs: [],
};

function card(pnl: TripPnl, lang: Lang = "en") {
  const host = document.createElement("div");
  host.innerHTML = renderToString(
    createElement(ToastProvider, null,
      createElement(TripMoneyCard, { tripId: ID, pnl, bills: [], lines: [], lang, locale: lang === "vi" ? "vi-VN" : "en-GB", closed: false })),
  );
  return (id: string) => host.querySelector(`[data-testid=${id}]`)?.textContent ?? "";
}

describe("the Money card's headline (AA-1355)", () => {
  it("shows the expected profit, and the invoices so far on their own line", () => {
    const at = card(DEPOSIT_ONLY);
    expect(at("money-profit")).toMatch(/Expected profit.*717\.79.*Margin 12\.12 %/);
    expect(at("money-revenue")).toMatch(/Expected revenue.*5,923\.00/);
    expect(at("money-revenue-rows")).toMatch(/Invoiced so far.*1,776\.90.*Agreed, not invoiced yet.*4,146\.10.*Expected revenue.*5,923\.00/);
    expect(at("money-cost-rows")).not.toContain("Not confirmed yet");
    expect(at("trip-money")).not.toMatch(/3,428\.31|192\.94/);
  });

  it("says the same in Vietnamese", () => {
    const at = card(DEPOSIT_ONLY, "vi");
    expect(at("money-profit")).toMatch(/Lợi nhuận dự kiến.*717,79.*12,12 %/);
    expect(at("money-revenue-rows")).toMatch(/Đã phát hành hoá đơn.*1\.776,90.*Đã chốt, chưa phát hành hoá đơn.*4\.146,10/);
  });

  it("lists the agreed items not confirmed yet in the costs", () => {
    const at = card({
      ...DEPOSIT_ONLY,
      costs: { ...DEPOSIT_ONLY.costs, aa_quoted_base: "0.00", aa_base: "0.00", total_base: "0.00" },
      headline: { ...DEPOSIT_ONLY.headline!, cost_base: "4737.67", margin_base: "1185.33", margin_pct: "20.01" },
      agreed: { ...DEPOSIT_ONLY.agreed!, planned_cost_base: "4737.67" },
    });
    expect(at("money-cost-rows")).toMatch(/Not confirmed yet.*4,737\.67.*Costs.*4,737\.67/);
    expect(at("money-costs")).toContain("4,737.67");
  });

  it("gives no profit when something is missing, and says what", () => {
    for (const [note, words] of [
      ["no_agreed_total", /No accepted proposal/],
      ["no_costs", /has no cost yet/],
      ["agreed_unconverted", /no exchange rate yet/],
      ["schedule_voided", /was voided and not invoiced another way/],
    ] as const) {
      const at = card({
        ...DEPOSIT_ONLY, notes: [note], agreed: null,
        headline: { basis: "incomplete", revenue_base: "1776.90", cost_base: "5205.21", margin_base: null, margin_pct: null, margin_per_pax_base: null },
      });
      expect(at("money-profit")).toContain("Not known yet");
      expect(at("money-profit")).not.toMatch(/3,428\.31|Margin/);
      expect(at("money-notes")).toMatch(words);
      expect(at("money-revenue-rows")).toMatch(/Invoiced so far minus costs.*3,428\.31/);
    }
  });

  it("keeps today's card when all is invoiced, and with an older API", () => {
    const old: TripPnl = { ...DEPOSIT_ONLY, headline: undefined, agreed: undefined };
    expect(headlineOf(old)).toMatchObject({ basis: "invoiced", margin_base: "-3428.31", revenue_base: "1776.90" });
    const full: TripPnl = {
      ...DEPOSIT_ONLY, margin_base: "717.79", margin_pct: "12.12",
      revenue: { ...DEPOSIT_ONLY.revenue, sales_base: "5923.00", total_base: "5923.00" },
      headline: { ...DEPOSIT_ONLY.headline!, basis: "invoiced" },
    };
    const at = card(full);
    expect(at("money-profit")).toMatch(/^Profit.*717\.79/);
    expect(at("trip-money")).not.toMatch(/Expected|Invoiced so far/);
  });
});

const ACCEPTED: BuilderView = {
  proposal_id: ID, trip_id: ID, trip_stage: "booked", version: 1, status: "accepted", kind: "builder", edit_seq: 4,
  selection_seq: 0, currency: "USD", price_visibility: "total_with_deltas", room_config: [{ type: "double", adults: 2, children: 0 }],
  deposit_pct: "30.00", starts_on: "2027-03-01", balance_due_on: "2027-01-30", terms_doc_id: null, intro: "", price_hash: null,
  published_at: "2026-12-06T08:00:00Z", hold_final_status: null, based_on: null, rules: [], picks: [],
  days: [{ proposal_day_id: "d1", day_no: 1, before_you_go: false, date: "2027-03-01", title: null, place: null, tz: "Asia/Vientiane", utc_offset: "+07:00", notes: null, blocks: [] }],
  totals: {
    currency: "USD", sell_total: "5923.00", net_total: "5205.21", margin_total: "717.79", aa_net_sent: "4737.67", aa_net_now: "5205.21",
    pay_on_arrival_total: "0.00", deposit: "1776.90", balance: "4146.10",
  },
  checks: { publishable: true, blocking: [], warnings: [] },
  stage2: { accommodation_tier: null, group_pref: null, pace: null, party_adults: 2, party_children: 0 },
};

function header(view: BuilderView, role: string, lang: Lang = "en") {
  const host = document.createElement("div");
  host.innerHTML = renderToString(createElement(BuilderPage, { initial: view, role, lang, locale: lang === "vi" ? "vi-VN" : "en-GB", terms: [], suppliers: [] }));
  return host.querySelector("[data-testid=builder-header]")!;
}

describe("the header of an accepted version (AA-1355)", () => {
  it("shows AA's price now, the margin left and the change", () => {
    const h = header(ACCEPTED, "owner");
    expect(h.querySelector("[data-testid=builder-totals]")!.textContent).toMatch(/Net .*5,205\.21.*Margin .*717\.79.*\(12\.1%\)/);
    expect(h.querySelector("[data-testid=builder-aa-net-changed]")!.textContent).toMatch(/AA's price changed after this version was sent: .*4,737\.67.* to .*5,205\.21/);
    expect(header(ACCEPTED, "owner", "vi").querySelector("[data-testid=builder-aa-net-changed]")!.textContent).toMatch(/Giá của AA đã đổi.*4\.737,67.*5\.205,21/);
  });

  it("says nothing without a change, and nothing to the assistant", () => {
    const same = { ...ACCEPTED.totals, aa_net_sent: undefined, aa_net_now: undefined };
    expect(header({ ...ACCEPTED, totals: same }, "owner").querySelector("[data-testid=builder-aa-net-changed]")).toBeNull();
    const h = header(ACCEPTED, "assistant");
    expect(h.querySelector("[data-testid=builder-aa-net-changed]")).toBeNull();
    expect(h.textContent).not.toMatch(/5,205\.21|717\.79/);
  });
});
