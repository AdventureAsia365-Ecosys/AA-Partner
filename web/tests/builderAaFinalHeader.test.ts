// @vitest-environment jsdom
// AA-1362 (S306 B2B rehearsal b2b20261206-3, check notice-builder): the bell rang "AA updated the price" and the final
// quote was applied, but the builder page of the sent version showed its first-quote net and margin with no notice: the
// notice lived only on the trip's builder row (BuilderClientRow). The builder header now carries the same notice
// (BuilderAaFinal) for a published or sent version whose hold AA priced again; never on a draft, an accepted version,
// a version AA did not reprice, or a cancelled trip. Hydrated, it reads the amounts live and says the change.
import { act, createElement } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BuilderOption, BuilderView } from "@/lib/builder";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
const { BuilderPage } = await import("@/components/proposals/BuilderPage");

const P = "00000000-0000-4000-8000-000000001362";
const X = "00000000-0000-4000-8000-000000001363";

const OPTION: BuilderOption = {
  option_id: "o-aa",
  source: "aa",
  title: "Invented River Valley tour",
  tier: null,
  agency_supplier_id: null,
  sell_amount: "1250.00",
  sell_delta: "0.00",
  net_amount: "1000.00",
  pay_on_arrival: false,
  choose_later_allowed: false,
  availability: "instant",
  availability_checked_at: null,
  is_default: true,
  picked: false,
  aa: {
    tour_source_id: "t-1362",
    component_id: "c-1362",
    component_kind: "trip_plan",
    departure_id: null,
    nights: null,
    unpriced: false,
    quote_valid_until: null,
    quote_expired: false,
    from_price: null,
    below_from_price: null,
    no_longer_offered: false,
  },
};

function view(over: Partial<BuilderView> = {}): BuilderView {
  return {
    proposal_id: P,
    trip_id: X,
    trip_stage: "proposal",
    version: 1,
    status: "sent",
    kind: "builder",
    edit_seq: 4,
    selection_seq: 0,
    currency: "USD",
    price_visibility: "total_with_deltas",
    room_config: [{ type: "double", adults: 2, children: 0 }],
    deposit_pct: "30.00",
    starts_on: "2027-03-01",
    balance_due_on: "2027-01-30",
    terms_doc_id: null,
    intro: "",
    price_hash: null,
    published_at: "2026-12-06T08:00:00Z",
    hold_final_status: "applied",
    based_on: null,
    days: [
      {
        proposal_day_id: "d1",
        day_no: 1,
        before_you_go: false,
        date: "2027-03-01",
        title: null,
        place: null,
        tz: "Asia/Vientiane",
        utc_offset: "+07:00",
        notes: null,
        blocks: [
          {
            option_block_id: "b1",
            title: "Invented valley day",
            type: "activity",
            sort_order: 0,
            client_may_swap: true,
            default_option_id: "o-aa",
            default_pinned: false,
            options: [OPTION],
          },
        ],
      },
    ],
    rules: [],
    picks: [],
    totals: { currency: "USD", sell_total: "1250.00", net_total: "1000.00", margin_total: "250.00", pay_on_arrival_total: "0.00", deposit: "375.00", balance: "875.00" },
    checks: { publishable: true, blocking: [], warnings: [] },
    stage2: { accommodation_tier: null, group_pref: null, pace: null, party_adults: 2, party_children: 0 },
    ...over,
  };
}

const page = (v: BuilderView) => createElement(BuilderPage, { initial: v, role: "owner", lang: "en", locale: "en-AU", terms: [], suppliers: [] });

function serverHtml(v: BuilderView): HTMLDivElement {
  const container = document.createElement("div");
  container.innerHTML = renderToString(page(v));
  return container;
}

const roots: Root[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("AA's final price notice in the builder header (AA-1362)", () => {
  it("a sent or published version whose hold AA priced again shows the notice in the header", () => {
    for (const status of ["sent", "published"] as const) {
      const notice = serverHtml(view({ status })).querySelector("[data-testid=builder-header] [data-testid=builder-aa-final]");
      expect(notice, `${status}: the notice must reach the header`).not.toBeNull();
      expect(notice!.textContent).toMatch(/AA updated the price/);
    }
  });

  it("no notice on a draft, an accepted version, a version AA did not reprice, or a cancelled trip", () => {
    const cases: Partial<BuilderView>[] = [
      { status: "draft" },
      { status: "accepted" },
      { hold_final_status: null },
      { hold_final_status: undefined },
      { trip_stage: "cancelled" },
    ];
    for (const over of cases) {
      expect(serverHtml(view(over)).querySelector("[data-testid=builder-aa-final]"), JSON.stringify(over)).toBeNull();
    }
  });

  it("hydrated: reads the final quote once and says the change with the first and the final price", async () => {
    const answer = { status: "applied", direction: "higher", b2b_total: "1100.00", b2b_provisional_total: "1000.00", b2b_change: "100.00", currency: "USD" };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(answer), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const container = serverHtml(view());
    document.body.appendChild(container);
    await act(async () => {
      roots.push(hydrateRoot(container, page(view())));
    });
    const calls = fetchMock.mock.calls.map((c) => String((c as unknown as [string])[0]));
    // AA-1471: the price labels of the page's AA tours are read in the background too (their own test file)
    expect(calls.filter((url) => !url.includes("aa/simulated-labels"))).toEqual([`/bff/proposals/${P}/aa-final-quote`]);
    const notice = container.querySelector("[data-testid=builder-aa-final]")!;
    expect(notice.getAttribute("data-state")).toBe("higher");
    expect(notice.textContent).toMatch(/\+.*100\.00/);
    expect(notice.textContent).toMatch(/1,000\.00|1000\.00/);
    expect(notice.textContent).toMatch(/1,100\.00|1100\.00/);
  });
});
