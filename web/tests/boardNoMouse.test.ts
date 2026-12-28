// @vitest-environment jsdom
// AA-1331 (WCAG 2.5.7): the pipeline board without a mouse. The Move menu of a card, its optimistic move with counts
// and USD totals, the reasons and the gate, the focus after a move, the rails, and the List view over the same cards.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boardState, placeCard } from "@/lib/boardMoves";
import { dictionary } from "@/lib/i18n";
import { BOARD_STAGES, boardHref, MOVES, parseFilter, stageLabel, type Board, type BoardStage, type Card } from "@/lib/pipeline";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
const bffSend = vi.fn();
vi.mock("@/lib/bffClient", () => ({ bffSend: (...args: unknown[]) => bffSend(...args) }));
const { BoardView } = await import("@/components/pipeline/BoardView");

const NOW = Date.parse("2026-12-27T12:00:00Z");
function card(id: string, stage: BoardStage, over: Partial<Card> = {}): Card {
  return {
    trip_id: id, title: `Trip ${id}`, stage, waiting_on: "agency", owner_member_id: null, is_mine: true, lead_name: "Mai Lotus",
    companions: 0, party_adults: 2, children: 0, month: null, start_date: null, nights: 9, budget_band: null, lead_source: null,
    next_due_at: null, submissions: 0, last_inquiry_at: "2026-12-27T10:00:00Z", stage_entered_at: "2026-12-27T10:00:00Z",
    value_usd: null, ...over,
  };
}
function boardOf(cards: Card[], over: Partial<Board> = {}): Board {
  return {
    stages: BOARD_STAGES.map((stage) => {
      const mine = cards.filter((c) => c.stage === stage);
      const priced = mine.filter((c) => c.value_usd);
      return {
        stage, count: mine.length, cards: mine, truncated: false,
        value_usd: priced.reduce((n, c) => n + Number(c.value_usd), 0).toFixed(2), value_missing: mine.length - priced.length,
      };
    }),
    closed: { count: 2, counts: { completed: 2, lost: 0, cancelled: 0 }, cards: [] },
    waiting_on_counts: { agency: cards.length } as Board["waiting_on_counts"], total: cards.length,
    filter: { waiting_on: null, owner: "anyone", issue: null }, ...over,
  };
}

let root: Root;
let host: HTMLDivElement;
const q = (sel: string) => document.querySelector<HTMLElement>(sel);
const id = (testId: string) => q(`[data-testid="${testId}"]`);
const all = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)];
const trigger = (trip: string) => q(`[data-trip-menu="${trip}"] button`)!;
const click = (el: HTMLElement) => act(async () => el.click());
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

async function draw(board: Board, props: { money?: boolean; view?: "board" | "list" } = {}) {
  await act(async () => root.render(createElement(BoardView, { board, lang: "en", locale: "en-AU", dict: dictionary("en"), builtAt: NOW, money: true, ...props })));
}
async function pick(trip: string, label: string) {
  trigger(trip).focus();
  await click(trigger(trip));
  await click(all('[role="menuitem"]').find((b) => b.textContent === label)!);
}

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {};
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  refresh.mockReset();
  bffSend.mockReset();
  bffSend.mockResolvedValue({ ok: true, data: { trip_id: "a", stage: "qualifying", waiting_on: "agency", allowed_moves: [], undo: { history_id: "h1", undo_until: "" } } });
  window.history.replaceState(null, "", "/pipeline");
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

describe("the Move menu of a card", () => {
  it("offers exactly the moves of the stage, beside the link, named after the trip", async () => {
    await draw(boardOf(BOARD_STAGES.map((s) => card(s, s))));
    for (const stage of BOARD_STAGES) {
      const button = trigger(stage);
      expect(button.closest("a"), stage).toBeNull();
      expect(button.getAttribute("aria-label")).toBe(`Move Trip ${stage}`);
      await click(button);
      const wanted = MOVES[stage].filter((s) => s !== "cancelled").map((s) => `Move to ${stageLabel("en", s)}`);
      expect(all('[data-testid="trip-move"] [role="menuitem"]').map((b) => b.textContent)).toEqual(wanted);
      await click(button);
    }
  });

  it("posts the move, updates both counts and totals at once and keeps the focus on the trip", async () => {
    let answer: (v: unknown) => void = () => {};
    bffSend.mockReturnValue(new Promise((r) => (answer = r)));
    await draw(boardOf([card("a", "inquiry", { value_usd: "1200.50" }), card("b", "inquiry"), card("c", "qualifying", { value_usd: "10.10" })]));
    await pick("a", "Move to Qualifying");
    expect(bffSend).toHaveBeenCalledWith("POST", "trips/a/stage", { to: "qualifying" });
    expect(id("count-inquiry")!.textContent).toBe("1");
    expect(id("total-inquiry")!.textContent).toBe("1 without a USD price");
    expect(id("count-qualifying")!.textContent).toBe("2");
    expect(q('[data-testid="total-qualifying"] span')!.title).toBe("1,210.60 USD");
    expect(document.activeElement).toBe(trigger("a"));
    expect(trigger("a").closest("section")!.dataset.testid).toBe("column-qualifying");
    await act(async () => answer({ ok: true, data: { stage: "qualifying", undo: { history_id: "h1" } } }));
    expect(id("board-toast")!.dataset.hasUndo).toBe("true");
    expect(refresh).toHaveBeenCalled();
  });

  it("forgets the moved trip once the pointer is used elsewhere: a later change does not take the focus back", async () => {
    await draw(boardOf([card("a", "inquiry"), card("b", "inquiry")]));
    await pick("a", "Move to Qualifying");
    expect(document.activeElement).toBe(trigger("a"));
    await act(async () => {
      trigger("a").blur();
      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    await draw(boardOf([card("a", "qualifying"), card("b", "qualifying")]));
    expect(document.activeElement).toBe(document.body);
  });

  it("puts a refused card back in its place with its count and total", async () => {
    bffSend.mockResolvedValue({ ok: false, status: 409, detail: "transition_not_allowed", body: { detail: "transition_not_allowed" } });
    await draw(boardOf([card("z", "inquiry"), card("a", "inquiry", { value_usd: "300.00" })]));
    await pick("a", "Move to Qualifying");
    await flush();
    expect(id("count-inquiry")!.textContent).toBe("2");
    expect(id("total-inquiry")!.textContent).toBe("300 USD1 without a USD price");
    expect(all('[data-testid="column-inquiry"] [data-trip-menu]').map((m) => m.dataset.tripMenu)).toEqual(["z", "a"]);
    expect(id("column-qualifying")!.dataset.collapsed).toBe("true");
    expect(document.activeElement).toBe(trigger("a"));
  });

  it("opens the gate dialog on a refused gate, and cancelling it returns to the trip", async () => {
    const body = { detail: "stage2_incomplete", gate: "stage2", s2: 40, needed: 80, missing: [], override_reasons: ["repeat_client"] };
    bffSend.mockResolvedValue({ ok: false, status: 409, detail: "stage2_incomplete", body });
    await draw(boardOf([card("a", "qualifying")]));
    await pick("a", "Move to Proposal");
    await flush();
    expect(id("gate-dialog-body")!.dataset.gate).toBe("stage2");
    await click(all('[data-testid="gate-dialog"] button, dialog button').find((b) => b.textContent === dictionary("en")["trip.cancel"])!);
    expect(id("gate-dialog-body")).toBeNull();
    expect(document.activeElement).toBe(trigger("a"));
  });

  it("asks the reason of a lost trip, for that trip only", async () => {
    await draw(boardOf([card("a", "inquiry"), card("b", "inquiry")]));
    await pick("a", "Move to Lost");
    expect(bffSend).not.toHaveBeenCalled();
    const select = id("bulk-lost-reason") as HTMLSelectElement;
    bffSend.mockResolvedValue({ ok: true, data: { to: "lost", eligible: ["a"], blocked: [], preview_hash: "p" } });
    await act(async () => {
      select.value = "price";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(bffSend).toHaveBeenCalledWith("POST", "pipeline/bulk-stage", expect.objectContaining({ trip_ids: ["a"], to: "lost", lost_reason: "price", dry_run: true }));
    expect(document.body.textContent).not.toContain(dictionary("en")["pipeline.bulkFiltered"]);
  });

  it("completes a travelling trip: the card leaves the columns and the rail counts it", async () => {
    await draw(boardOf([card("a", "travelling")]));
    await pick("a", "Move to Completed");
    expect(bffSend).toHaveBeenCalledWith("POST", "trips/a/stage", { to: "completed" });
    expect(id("trip-card")).toBeNull();
    expect(id("column-completed")!.textContent).toContain("3");
    expect(document.activeElement).toBe(id("board"));
  });
});

describe("the columns", () => {
  it("folds an empty stage to a named rail and opens the Closed group from Completed", async () => {
    await draw(boardOf([card("a", "inquiry")]));
    const rail = id("column-booked")!;
    expect([rail.tagName, rail.getAttribute("aria-label"), rail.textContent]).toEqual(["SECTION", "Booked", "0Booked"]);
    expect(id("board")!.style.getPropertyValue("--crm-board-cols")).toBe("minmax(160px, 1fr) 44px 44px 44px 44px 44px 44px");
    await click(id("column-completed")!.querySelector("button")!);
    expect((id("board-closed") as HTMLDetailsElement).open).toBe(true);
    expect(document.activeElement?.tagName).toBe("SUMMARY");
  });

  it("shows no money to the assistant and still draws a board from an older API", async () => {
    const plain = boardOf([card("a", "inquiry", { value_usd: undefined })]);
    plain.stages.forEach((s) => { delete s.value_usd; delete s.value_missing; });
    delete plain.closed;
    for (const view of ["board", "list"] as const) {
      await act(async () => root.render(null));
      await draw(plain, { money: false, view });
      expect(host.textContent).toContain("Trip a");
      expect(host.textContent).not.toMatch(/USD|without a USD price|Value/);
    }
    await act(async () => root.render(null));
    await draw(plain, { money: true });
    expect(host.textContent).not.toMatch(/USD|without a USD price/);
    expect(id("column-completed")).toBeNull();
  });
});

describe("the List view", () => {
  const rows = () => all('[data-testid="list-trip"]').map((a) => a.textContent);
  const header = (name: string) => all("th").find((h) => h.textContent?.startsWith(name))!;
  const sort = (name: string) => click(header(name).querySelector<HTMLElement>("button") ?? header(name));

  it("switches in the page, keeps the view in every chip and asks the server nothing", async () => {
    await draw(boardOf([card("a", "inquiry")], { filter: { waiting_on: "client", owner: "me", issue: "passport" } }));
    await click(all('[data-testid="board-view"] button').find((b) => b.textContent === "List")!);
    expect(id("board")).toBeNull();
    expect(id("board-list")).not.toBeNull();
    expect(window.location.search).toBe("?waiting_on=client&owner=me&issue=passport&view=list");
    for (const chip of all("nav a")) expect(chip.getAttribute("href"), chip.dataset.testid).toContain("view=list");
    expect([bffSend.mock.calls.length, refresh.mock.calls.length]).toEqual([0, 0]);
    expect(parseFilter({ view: "list" }).view).toBe("list");
    expect(parseFilter({ view: "grid" }).view).toBe("board");
    expect(boardHref({ view: "board" })).toBe("/pipeline");
  });

  it("sorts by number with the blanks last, says what is cut, and has the same Move menu", async () => {
    const board = boardOf([
      card("none", "inquiry"),
      card("small", "qualifying", { value_usd: "900.00", start_date: "2027-05-01" }),
      card("big", "booked", { value_usd: "10000.00", start_date: "2027-03-01" }),
    ]);
    board.stages[0] = { ...board.stages[0], count: 63, truncated: true };
    await draw(board, { view: "list" });
    expect(id("list-cut-inquiry")!.textContent).toBe("Inquiry: Showing 1 of 63");
    await sort("Value");
    const first = rows();
    await sort("Value");
    expect([first, rows()].sort()).toEqual([["Trip big", "Trip small", "Trip none"], ["Trip small", "Trip big", "Trip none"]]);
    await sort("Departure");
    expect(rows()[2]).toBe("Trip none");
    await pick("small", "Move to Proposal");
    expect(bffSend).toHaveBeenCalledWith("POST", "trips/small/stage", { to: "proposal" });
    expect(document.activeElement).toBe(trigger("small"));
    // An open menu outlives a render of the page (the clock, a toast): the cells are not built again.
    await click(trigger("big"));
    await draw(board, { view: "list" });
    expect(trigger("big").getAttribute("aria-expanded")).toBe("true");
  });
});

describe("placeCard", () => {
  it("changes nothing when a newer board already moved the card", () => {
    const state = boardState(boardOf([card("a", "qualifying")]));
    expect(placeCard(state, card("a", "inquiry"), "inquiry", "qualifying")).toBe(state);
    expect(placeCard(state, card("a", "qualifying"), "completed", "qualifying")).toBe(state);
  });
});
