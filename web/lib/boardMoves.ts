// web/lib/boardMoves.ts
// AA-1331 — the board's columns while a move is on its way to the API: the card goes to its new column at once, with
// the counts and the USD totals of both, and comes back to its place when the API refuses. Pure, unit-tested.
// Completed is not a column: a trip moved there leaves the columns and counts on the Completed rail.
import type { Board, Card, Stage } from "./pipeline";

export type BoardColumn = Board["stages"][number];

export interface BoardState {
  stages: BoardColumn[];
  /** Completed trips (the rail's count); null when the API sends no Closed group. */
  completed: number | null;
}

export interface CardPlace {
  card: Card;
  index: number;
}

export function boardState(board: Board): BoardState {
  return { stages: board.stages, completed: board.closed ? (board.closed.counts.completed ?? 0) : null };
}

/** The card and its place in the column of `stage`; null when it is not there (any more). */
export function findCard(state: BoardState, tripId: string, stage: Stage): CardPlace | null {
  const cards = state.stages.find((s) => s.stage === stage)?.cards ?? [];
  const index = cards.findIndex((c) => c.trip_id === tripId);
  return index < 0 ? null : { card: cards[index], index };
}

/** A column's count and money after a card came (`by` 1) or left (-1). Cents, so decimals never drift. */
function counted(column: BoardColumn, card: Card, by: 1 | -1): BoardColumn {
  const next = { ...column, count: column.count + by };
  if (column.value_usd === undefined) return next;
  if (typeof card.value_usd !== "string") return { ...next, value_missing: (column.value_missing ?? 0) + by };
  const cents = Math.round(Number(column.value_usd) * 100) + by * Math.round(Number(card.value_usd) * 100);
  return { ...next, value_usd: (cents / 100).toFixed(2) };
}

/** Moves a card between stages, to `index` of its new column. A card that already left `from` (a newer board came
 *  from the server meanwhile) changes nothing. */
export function placeCard(state: BoardState, card: Card, from: Stage, to: Stage, index = 0): BoardState {
  const leaves = state.stages.some((s) => s.stage === from);
  if (leaves ? !findCard(state, card.trip_id, from) : findCard(state, card.trip_id, to)) return state;
  const stages = state.stages.map((s) => {
    if (s.stage === from) return { ...counted(s, card, -1), cards: s.cards.filter((c) => c.trip_id !== card.trip_id) };
    if (s.stage !== to) return s;
    const cards = [...s.cards];
    cards.splice(index, 0, { ...card, stage: s.stage });
    return { ...counted(s, card, 1), cards };
  });
  const done = Number(to === "completed") - Number(from === "completed");
  return { stages, completed: state.completed === null ? null : state.completed + done };
}
