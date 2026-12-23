// web/lib/bell.ts
// AA-950 (card CRM-21b) — the agency bell's shapes (GET /crm/v1/bell, api/app/proposals/events.py) and the wording of
// one bundled line: "bell.event.<event>" with the trip, the version and how many events it bundles.
// S320: a line opens the trip page on the tab that shows its notice (bellHref), not always Overview.
import { tripHref, type TripTab } from "./tripTabs";

export interface BellItem {
  trip_id: string;
  trip_title: string;
  proposal_id: string | null;
  version: number | null;
  /** "proposal.viewed", "proposal.option_chosen", "proposal.rehold" ... */
  name: string;
  count: number;
  last_at: string;
  detail: Record<string, unknown>;
}

export interface BellView {
  items: BellItem[];
  unseen: number;
}

/** Events no longer written whose older unseen rows still show, under the wording of the event that replaced them.
 * S305: "booking.aa_free_cancel" (AA-1359 free-cancel right, removed: the agency is told and decides) reads as an AA
 * price update. */
export const RETIRED_EVENTS: Record<string, string> = { aa_free_cancel: "aa_final_price" };

export function bellLine(item: BellItem): { key: string; vars: Record<string, string | number> } {
  const raw = item.name.includes(".") ? item.name.slice(item.name.indexOf(".") + 1) : item.name;
  const event = RETIRED_EVENTS[raw] ?? raw;
  return { key: `bell.event.${event}`, vars: { trip: item.trip_title, version: item.version ?? "", count: item.count } };
}

/** The trip tab a bell line opens (AA-1329 five tabs): where the notice of that event is shown. "proposal.*" → the
 * Quote tab (the builder row with its notices), "booking.*" → Bookings (the AA lines, the re-pick note), "invoice.*" →
 * Money; anything else opens Overview. */
export function bellTab(name: string): TripTab {
  const family = name.includes(".") ? name.slice(0, name.indexOf(".")) : "";
  if (family === "proposal") return "quote";
  if (family === "booking") return "bookings";
  if (family === "invoice") return "money";
  return "overview";
}

/** The address a bell line leads to: the trip page on the tab of its event. */
export function bellHref(item: Pick<BellItem, "trip_id" | "name">): string {
  return tripHref(item.trip_id, bellTab(item.name));
}

/** The panel's width on a wide screen and its margin from the screen edges. */
export const BELL_PANEL_WIDTH = 340;
export const BELL_PANEL_MARGIN = 16;

/**
 * AA-1386 (phone measurement): where the open bell panel goes. Anchored under the bell, right-aligned with it, while it
 * fits; when the bell is not at the screen's right edge (the theme and sign-out buttons sit right of it) and the
 * screen is narrow, the right-aligned panel ran 35-57 px off the left edge at 390-412 px. Then the panel is fixed to
 * the screen instead: full width minus the margins, just below the bell.
 */
export function bellPanelPlacement(
  anchor: { right: number; bottom: number } | null,
  viewportWidth: number,
): { mode: "anchored" } | { mode: "screen"; top: number; left: number; right: number } {
  if (!anchor) return { mode: "anchored" };
  const width = Math.min(BELL_PANEL_WIDTH, viewportWidth - 2 * BELL_PANEL_MARGIN);
  if (anchor.right - width >= BELL_PANEL_MARGIN) return { mode: "anchored" };
  return { mode: "screen", top: Math.round(anchor.bottom + 8), left: BELL_PANEL_MARGIN, right: BELL_PANEL_MARGIN };
}
