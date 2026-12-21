// @vitest-environment jsdom
// AA-1329 — the trip page in five tabs: the tab a URL opens (?tab=), the link to a tab, the ONE primary action of each
// stage (the nearest forward move; the rest under More), and the panel itself: five tabs on the kit Tabs, each tab's
// cards in its panel, a tab switch that keeps the URL in step, and the More menu (moves back, Mark as lost, Cancel
// trip, Delete trip) that opens and closes. Invented trip data only.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MESSAGES } from "@/lib/i18n";
import type { Member, Stage, TripView } from "@/lib/pipeline";
import { isBackMove, otherMoves, primaryMove, stepStates, TRIP_TABS, tripHref, tripTabFrom } from "@/lib/tripTabs";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
const { TripPanel } = await import("@/components/pipeline/TripPanel");

const EN = MESSAGES.en;
const TRIP = "5d0c6a52-7c4e-4c38-9d55-2f1a8f0e7b11";

function view(stage: Stage, allowed: Stage[], extra: Partial<TripView> = {}): TripView {
  return {
    trip: {
      trip_id: TRIP,
      title: "Lake Miravel, 6 nights",
      stage,
      stage_entered_at: "2026-11-02T03:00:00Z",
      waiting_on: "agency",
      start_date: null,
      end_date: null,
      month: null,
      date_flex_days: 0,
      nights: 6,
      destinations: ["vietnam"],
      party_adults: 2,
      party_child_ages: [],
      party_type: null,
      budget_band: "2000_3500",
      trip_style: null,
      owner_member_id: "m1",
      is_mine: true,
      lead_source: "form",
      lost_reason_code: null,
      last_inquiry_at: "2026-11-02T03:00:00Z",
      created_at: "2026-11-02T03:00:00Z",
      intake_completeness: { s1: 80, s2: 0, s3: 0 },
    },
    party: [],
    tasks: [],
    notes: [],
    history: [],
    submissions: [],
    allowed_moves: allowed,
    can_cancel: false,
    stage2_link: null,
    ...extra,
  } as TripView;
}
const MEMBERS: Member[] = [{ member_id: "m1", role: "owner", status: "active", is_me: true }];

const roots: Root[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
  window.history.replaceState(null, "", "/");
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

async function click(el: Element | null) {
  expect(el).not.toBeNull();
  await act(async () => {
    (el as HTMLElement).click();
  });
}

const panel = (v: TripView, more: Record<string, unknown> = {}) =>
  createElement(TripPanel, { view: v, members: MEMBERS, role: "owner", lang: "en", locale: "en-AU", ...more });

describe("tab routing", () => {
  it("opens the tab the URL names and Overview for anything else", () => {
    for (const k of TRIP_TABS) expect(tripTabFrom(k)).toBe(k);
    expect(tripTabFrom("money")).toBe("money");
    expect(tripTabFrom(["bookings", "money"])).toBe("bookings");
    for (const bad of [undefined, null, "", "Money", "proposal", "travel"]) expect(tripTabFrom(bad)).toBe("overview");
  });

  it("links to a tab; Overview keeps the bare address", () => {
    expect(tripHref(TRIP)).toBe(`/pipeline/${TRIP}`);
    expect(tripHref(TRIP, "overview")).toBe(`/pipeline/${TRIP}`);
    expect(tripHref(TRIP, "quote")).toBe(`/pipeline/${TRIP}?tab=quote`);
    expect(tripHref(TRIP, "travellers")).toBe(`/pipeline/${TRIP}?tab=travellers`);
  });
});

describe("one primary action per stage", () => {
  const cases: [Stage, Stage[], Stage | null, Stage[]][] = [
    ["inquiry", ["qualifying", "lost"], "qualifying", []],
    ["qualifying", ["inquiry", "proposal", "lost"], "proposal", ["inquiry"]],
    ["proposal", ["qualifying", "booked", "lost"], "booked", ["qualifying"]],
    ["booked", ["pre_departure", "travelling"], "pre_departure", ["travelling"]],
    ["travelling", ["completed"], "completed", []],
    ["completed", [], null, []],
    ["lost", ["inquiry"], "inquiry", []],
    ["cancelled", [], null, []],
    ["proposal", ["qualifying", "lost"], null, ["qualifying"]],
  ];
  it.each(cases)("%s with %j: primary %s, More %j", (stage, allowed, primary, others) => {
    expect(primaryMove(stage, allowed)).toBe(primary);
    expect(otherMoves(stage, allowed)).toEqual(others);
    expect(otherMoves(stage, allowed)).not.toContain("lost");
  });

  it("names a move back as a move back", () => {
    expect(isBackMove("qualifying", "inquiry")).toBe(true);
    expect(isBackMove("booked", "travelling")).toBe(false);
    expect(isBackMove("lost", "inquiry")).toBe(false);
  });

  it("marks the steps before the stage done and none on a lost trip", () => {
    const at = stepStates("booked");
    expect(at.filter((s) => s.state === "current").map((s) => s.step)).toEqual(["booked"]);
    expect(at.filter((s) => s.state === "done").map((s) => s.step)).toEqual(["inquiry", "qualifying", "proposal"]);
    expect(stepStates("lost").every((s) => s.state === "todo")).toBe(true);
  });

  it.each(cases)("the header of a %s trip shows at most one primary button", async (stage, allowed, primary) => {
    const c = await mount(panel(view(stage, allowed, { can_cancel: stage === "booked" })));
    const header = c.querySelector("[data-testid=trip-header]")!;
    const primaries = header.querySelectorAll(".aa-kit-btn--primary");
    expect(primaries.length).toBe(primary ? 1 : 0);
    if (primary) expect(header.querySelector(`[data-testid=trip-move-${primary}][data-primary=true]`)).not.toBeNull();
    const stepper = header.querySelector("[data-testid=trip-stepper]")!;
    expect(stepper.querySelectorAll("[aria-current=step]").length).toBe(stage === "lost" || stage === "cancelled" ? 0 : 1);
  });
});

describe("the trip panel in five tabs", () => {
  it("renders the five tabs, each tab's cards in its panel, and opens the asked tab", async () => {
    const slots = Object.fromEntries(TRIP_TABS.map((k) => [k, createElement("p", { "data-testid": `slot-${k}` }, k)]));
    const c = await mount(panel(view("qualifying", ["inquiry", "proposal", "lost"]), { slots, initialTab: "money" }));
    const tabs = [...c.querySelectorAll("[role=tab]")].map((el) => el.textContent);
    expect(tabs).toEqual([EN["tripTabs.overview"], EN["tripTabs.quote"], EN["tripTabs.bookings"], EN["tripTabs.money"], EN["tripTabs.travellers"]]);
    for (const k of TRIP_TABS) {
      const p = c.querySelector(`[data-testid=trip-panel-${k}]`)!;
      expect(p.querySelector(`[data-testid=slot-${k}]`)).not.toBeNull();
      expect((p as HTMLElement).hidden).toBe(k !== "money");
    }
    // The panel's own cards: details, tasks, notes, answers and history on Overview; the party on Travellers.
    const overview = c.querySelector("[data-testid=trip-panel-overview]")!;
    for (const id of ["trip-details", "trip-tasks", "trip-notes", "trip-answers", "trip-history"]) expect(overview.querySelector(`[data-testid=${id}]`)).not.toBeNull();
    expect(c.querySelector("[data-testid=trip-panel-travellers] [data-testid=trip-party]")).not.toBeNull();
  });

  it("lays Overview out in three column stacks with the side cards in them and only the messages full width", async () => {
    // S318 live check: full-width rows for Tags, AI draft and Automations made the tab 1989 px tall at 1440 (target
    // <= 1800). The cards now fill the columns under the short ones; the message panels stay full width below.
    const card = (id: string) => createElement("section", { "data-testid": id }, id);
    const c = await mount(
      panel(view("qualifying", ["inquiry", "proposal", "lost"]), {
        overviewCards: { aiDraft: card("ai-draft"), tags: card("trip-tags"), workflows: card("trip-workflows") },
        slots: { overview: card("trip-messages") },
      }),
    );
    const grid = c.querySelector("[data-testid=trip-overview-grid]") as HTMLElement;
    expect(grid.style.gridTemplateColumns).toContain("auto-fit"); // one column at phone width, as before
    const stacks = [...grid.children] as HTMLElement[];
    expect(stacks.map((s) => s.dataset.testid)).toEqual(["trip-overview-col-trip", "trip-overview-col-tasks", "trip-overview-col-notes"]);
    const ids = (s: HTMLElement) => [...s.children].map((el) => (el as HTMLElement).dataset.testid);
    expect(ids(stacks[0])).toEqual(["trip-details", "ai-draft"]);
    expect(ids(stacks[1])).toEqual(["trip-tasks", "trip-tags", "trip-answers"]);
    expect(ids(stacks[2])).toEqual(["trip-notes", "trip-workflows", "trip-history"]);
    for (const s of stacks) expect(s.style.alignContent).toBe("start");
    // The messages are the only card outside the grid: a sibling after it, full width.
    const messages = c.querySelector("[data-testid=trip-messages]")!;
    expect(grid.contains(messages)).toBe(false);
    expect(messages.parentElement).toBe(grid.parentElement);
    expect(grid.compareDocumentPosition(messages) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("a tab click shows that panel and writes ?tab= into the URL", async () => {
    window.history.replaceState(null, "", `/pipeline/${TRIP}?x=1`);
    const c = await mount(panel(view("inquiry", ["qualifying", "lost"])));
    expect((c.querySelector("[data-testid=trip-panel-overview]") as HTMLElement).hidden).toBe(false);
    await click(c.querySelector("[data-testid=trip-tab-bookings]")!.closest("[role=tab]"));
    expect((c.querySelector("[data-testid=trip-panel-bookings]") as HTMLElement).hidden).toBe(false);
    expect((c.querySelector("[data-testid=trip-panel-overview]") as HTMLElement).hidden).toBe(true);
    expect(window.location.search).toBe("?x=1&tab=bookings");
  });

  it("keeps back moves, Mark as lost, Cancel trip and Delete trip under More, which opens and closes", async () => {
    const c = await mount(panel(view("proposal", ["qualifying", "booked", "lost"], { can_cancel: true })));
    const list = c.querySelector<HTMLElement>("[data-testid=trip-more-list]")!;
    const trigger = c.querySelector<HTMLButtonElement>("[data-testid=trip-more] button")!;
    expect(list.hidden).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(list.querySelector("[data-testid=trip-move-qualifying]")!.textContent).toBe("Move back to Qualifying");
    expect(list.textContent).toContain(EN["trip.markLost"]);
    expect(list.querySelector("[data-testid=trip-cancel]")).not.toBeNull();
    expect(list.textContent).toContain(EN["trip.delete"]);
    expect(list.querySelector("[data-testid=trip-move-booked]")).toBeNull(); // the primary is not repeated
    await click(trigger);
    expect(list.hidden).toBe(false);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(list.hidden).toBe(true);
    // Mark as lost closes the menu and opens the reason row under the header.
    await click(trigger);
    const lose = [...list.querySelectorAll("button")].find((b) => b.textContent === EN["trip.markLost"]);
    await click(lose!);
    expect(list.hidden).toBe(true);
    expect(c.querySelector("[data-testid=trip-lost] [data-testid=trip-lost-reason]")).not.toBeNull();
  });

  it("an assistant gets no Cancel trip and no Delete trip", async () => {
    const c = await mount(panel(view("booked", ["pre_departure"], { can_cancel: true }), { role: "assistant" }));
    expect(c.querySelector("[data-testid=trip-cancel]")).toBeNull();
    expect(c.textContent).not.toContain(EN["trip.delete"]);
    expect(c.querySelector("[data-testid=trip-move-pre_departure][data-primary=true]")).not.toBeNull();
  });
});
