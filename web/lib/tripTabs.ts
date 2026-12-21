// web/lib/tripTabs.ts
// AA-1329 (S300 UI audit 7.4, journey 4.4) — the pure rules of the trip page in five tabs: which tab a URL opens, the
// link to a tab, the stage stepper's steps and the ONE primary action of a stage (the nearest forward move the API
// allows); every other move goes under the header's More menu. No React, no window.
//
//   tripTabFrom("money")                    → "money"
//   tripTabFrom("nope") / tripTabFrom(null) → "overview" (an unknown key opens the first tab)
//   tripHref("t-1", "quote")                → "/pipeline/t-1?tab=quote"
//   primaryMove("qualifying", ["inquiry", "proposal", "lost"]) → "proposal" (inquiry goes under More)
//   primaryMove("lost", ["inquiry"])        → "inquiry" (the Reopen button)
import { BOARD_STAGES, type Stage } from "./pipeline";

/** The five tabs, in strip order. */
export const TRIP_TABS = ["overview", "quote", "bookings", "money", "travellers"] as const;
export type TripTab = (typeof TRIP_TABS)[number];

/** The query param that holds the open tab (kit Tabs `urlParam`). */
export const TRIP_TAB_PARAM = "tab";

/** The tab a query value asks for; anything else (none, unknown, a repeated param's later values) opens Overview. */
export function tripTabFrom(value: string | string[] | null | undefined): TripTab {
  const v = Array.isArray(value) ? value[0] : value;
  return (TRIP_TABS as readonly string[]).includes(v ?? "") ? (v as TripTab) : "overview";
}

/** The trip page's address, on a tab (Overview keeps the bare address). */
export function tripHref(tripId: string, tab: TripTab = "overview"): string {
  const base = `/pipeline/${encodeURIComponent(tripId)}`;
  return tab === "overview" ? base : `${base}?${TRIP_TAB_PARAM}=${tab}`;
}

/** The stepper's steps: the board stages, then Completed. Lost and Cancelled are off the path (a badge says so). */
export const STAGE_STEPS = [...BOARD_STAGES, "completed"] as const;
export type StageStep = (typeof STAGE_STEPS)[number];

/** The stage's place on the stepper (-1: lost or cancelled, off the path). */
export function stageStep(stage: Stage): number {
  return (STAGE_STEPS as readonly string[]).indexOf(stage);
}

/** Each step's state against the current stage: done, current or todo (all todo when the trip is off the path). */
export function stepStates(stage: Stage): { step: StageStep; state: "done" | "current" | "todo" }[] {
  const at = stageStep(stage);
  return STAGE_STEPS.map((step, i) => ({ step, state: at < 0 ? "todo" : i < at ? "done" : i === at ? "current" : "todo" }));
}

/**
 * The ONE primary action of the stage: the nearest forward move the API allows (a lost trip: its reopen move). Null
 * when the stage has no forward move (completed, cancelled, a frozen trip), so the header shows no primary at all.
 * Lost is never the primary (it is "Mark as lost" under More).
 */
export function primaryMove(stage: Stage, allowed: readonly Stage[]): Stage | null {
  const moves = allowed.filter((s) => s !== "lost" && s !== "cancelled");
  if (stage === "lost") return moves[0] ?? null;
  const at = stageStep(stage);
  if (at < 0) return null;
  let best: Stage | null = null;
  for (const s of moves) {
    const i = stageStep(s);
    if (i > at && (best === null || i < stageStep(best))) best = s;
  }
  return best;
}

/** The other allowed moves (back, or a skip ahead), shown under More; never lost and never the primary. */
export function otherMoves(stage: Stage, allowed: readonly Stage[]): Stage[] {
  const primary = primaryMove(stage, allowed);
  return allowed.filter((s) => s !== "lost" && s !== "cancelled" && s !== primary);
}

/** A move under More reads "Move back to X" when it goes back on the stepper, else "Move to X". */
export function isBackMove(stage: Stage, to: Stage): boolean {
  const at = stageStep(stage);
  const i = stageStep(to);
  return at >= 0 && i >= 0 && i < at;
}
