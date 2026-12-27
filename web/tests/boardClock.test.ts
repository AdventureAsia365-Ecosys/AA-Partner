// @vitest-environment jsdom
// The board words a reply time from the clock ("Reply in 2 h"). The server and the browser read their own clocks, so
// a time that crossed a step between the two gave different words and React threw the server page away (error 418).
import { act, createElement } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dictionary } from "@/lib/i18n";
import type { Board, Card } from "@/lib/pipeline";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
const { BoardView } = await import("@/components/pipeline/BoardView");

const SERVER = Date.parse("2026-12-27T12:00:00Z");
const CARD: Card = {
  trip_id: "bf33d09a-3f81-41e4-b261-ebaf18438a5e", title: "Vietnam, 9 nights", stage: "inquiry", waiting_on: "agency",
  owner_member_id: null, is_mine: true, lead_name: null, companions: 0, party_adults: 2, children: 0, month: null,
  start_date: null, nights: 9, budget_band: null, lead_source: null, next_due_at: "2026-12-27T14:30:00Z",
  submissions: 0, last_inquiry_at: "2026-12-27T10:00:00Z", stage_entered_at: "2026-12-27T10:00:00Z",
};
const BOARD: Board = {
  stages: [{ stage: "inquiry", count: 1, cards: [CARD], truncated: false }],
  waiting_on_counts: { agency: 1 } as Board["waiting_on_counts"], total: 1, filter: { waiting_on: null, owner: "anyone" },
};
const board = () => createElement(BoardView, { board: BOARD, lang: "en", locale: "en-AU", dict: dictionary("en"), builtAt: SERVER });

let root: Root | null = null;
beforeEach(() => vi.useFakeTimers({ now: SERVER }));
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("pipeline board clock", () => {
  it("the browser starts from the server's time, then follows its own clock", async () => {
    const container = document.createElement("div");
    container.innerHTML = renderToString(board());
    document.body.appendChild(container);
    const card = () => container.querySelector("[data-testid=trip-card]")!.textContent;
    const served = card();
    expect(served).toContain("3 h");

    vi.setSystemTime(SERVER + 90 * 60_000); // a slow load, or a clock that is not the server's
    const recovered = vi.fn();
    await act(async () => {
      root = hydrateRoot(container, board(), { onRecoverableError: recovered });
    });
    expect(recovered).not.toHaveBeenCalled();
    expect(card()).toBe(served);

    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(card()).toContain("59 min");
  });
});
