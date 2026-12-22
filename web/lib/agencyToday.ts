// web/lib/agencyToday.ts
// AA-1395 (root ADR 0025 decision 8, Note S308 decision 6; Jira PR-38) — the agency Today on Home: every member lands
// on the work of their role (the strip, GET /crm/v1/today) above "What you sell" (AA tours with AA's prices to the
// agency, read only), with the KPI tiles below. Pure helpers (tests/aa1395AgencyToday.test.ts).
//
// - The strip: the API's rows (counts, times and links only) as kit NeedsYouNow queues, worded here. The strip by
//   role: owner (approvals, AA events, money at risk, new Trip planner leads), consultant (= the CRM agent: my trips by
//   next step, clients who replied, new leads), reader (the assistant: their tasks and replies; AA tours and prices
//   are read only for them, the rest of their CRM work they do).
// - Studio rows (a member with a Content studio seat): the pieces ready to review and publish, and those being written,
//   counted from the studio's own review list (lib/agencyTodayStudio.ts), never from the CRM. Only the studio owner and
//   editors review and publish (lib/studio/roleGate.ts "content"): for a viewer the ready pieces are a watch row
//   ("waiting for review") that never counts toward the total.
// - "What you sell": the tariff's rows grouped by tour, with the lowest price per person ("from"), or (no AA prices
//   for this member: the owner's switch is off) the catalogue's tours without a price. The agency's margin and
//   commission are never here: the API strips them for a role without view_margin and the tariff has none.

import type { NeedsBand, NeedsQueue } from "@/app/_kit/core/needsYouNow";
import type { CatalogTour } from "./aa";
import type { TariffItem, TariffMoney } from "./aaTariff";
import { t, type Lang, type MessageKey } from "./i18n";
import { studioGateAllowed } from "./studio/roleGate";

/** The CRM API paths (lib/bff.ts). */
export const TODAY_PATH = "today";
export const AA_PRICES_SETTING_PATH = "settings/aa-prices";
/** Tours shown on Home; the full list is the AA prices page. */
export const SELL_LIMIT = 8;
/** The studio's content list (the Content studio's My content page). */
export const STUDIO_CONTENT_HREF = "/portal/content";

export type Strip = "owner" | "consultant" | "reader";

/** One row of GET /crm/v1/today (api/app/today.py queue()). */
export interface TodayRow {
  id: string;
  kind: "queue";
  band: string;
  count: number;
  href: string;
  oldest_at: string | null;
  due_at: string | null;
}

export interface TodayView {
  contract: "crm.today.v1";
  generated_at: string;
  /** AA-1459: the agency's IANA zone the source chips print their time in; absent on an older API. */
  timezone?: string;
  role: string;
  strip: Strip;
  rows: TodayRow[];
}

const BANDS: ReadonlySet<string> = new Set(["late", "due_today", "decide", "do", "waiting", "watch"]);

/** The strip a role draws when the API answer is missing (owner, consultant = agent, reader = anyone else). */
export function stripOf(role: string | null | undefined): Strip {
  if (role === "owner") return "owner";
  if (role === "agent") return "consultant";
  return "reader";
}

/** The strip's heading. */
export function stripTitle(strip: Strip, lang: Lang): string {
  return t(lang, `today.title.${strip}` as MessageKey);
}

function rowLabel(id: string, lang: Lang): string {
  const key = `today.row.${id}` as MessageKey;
  const text = t(lang, key);
  return text === undefined ? t(lang, "today.row.unknown") : text;
}

/** The API's rows as kit NeedsYouNow queues (label worded here; a watch row never counts toward the total). */
export function crmQueues(view: TodayView | null, lang: Lang): NeedsQueue[] {
  if (!view) return [];
  return view.rows.map((r) => ({
    kind: "queue",
    id: `crm:${r.id}`,
    source: "crm",
    band: (BANDS.has(r.band) ? r.band : "waiting") as NeedsBand,
    label: rowLabel(r.id, lang),
    count: r.count,
    oldestAt: r.oldest_at,
    dueAt: r.due_at,
    countsTowardTotal: r.band !== "watch",
    href: r.href,
  }));
}

/** The fields of a studio review item these rows read (lib/studio/myContent.ts ContentRow). */
export interface StudioPieceLike {
  ready_state: string;
  published_at?: string | null;
  created_at?: string | null;
}

function oldest(pieces: readonly StudioPieceLike[]): string | null {
  const times = pieces.map((p) => p.created_at).filter((v): v is string => typeof v === "string").sort();
  return times[0] ?? null;
}

/** The studio rows from the person's own review list: pieces ready to review and publish (do), pieces being written
 *  (watch). null = the list could not be read (no rows; the source chip says so). `role` is the person's Content
 *  studio role: a viewer cannot review or publish, so the ready pieces are a watch row for them, outside the total
 *  (an unknown role is a viewer, as CIS fails closed; null = a token with no role, the owner). */
export function studioQueues(pieces: readonly StudioPieceLike[] | null, lang: Lang, role: string | null = null): NeedsQueue[] {
  if (pieces === null) return [];
  const live = pieces.filter((p) => !p.published_at);
  const ready = live.filter((p) => p.ready_state === "ready");
  const writing = live.filter((p) => p.ready_state === "in_progress");
  const decides = studioGateAllowed("content", role, "success") === true;
  return [
    {
      kind: "queue", id: "studio:ready", source: "studio", band: decides ? "do" : "watch",
      label: rowLabel(decides ? "studio.ready" : "studio.readyView", lang), count: ready.length, oldestAt: oldest(ready),
      ...(decides ? {} : { countsTowardTotal: false }), href: STUDIO_CONTENT_HREF,
    },
    {
      kind: "queue", id: "studio:writing", source: "studio", band: "watch", label: rowLabel("studio.writing", lang),
      count: writing.length, oldestAt: oldest(writing), countsTowardTotal: false, href: STUDIO_CONTENT_HREF,
    },
  ];
}

/** One tour of "What you sell". `from` is null when the member reads no AA price (the catalogue only). */
export interface SellTour {
  sourceId: string;
  title: string;
  country: string | null;
  days: number | null;
  from: TariffMoney | null;
  rrp: TariffMoney | null;
  onRequest: boolean;
  /** AA-1471: AA's label when one of the tour's prices is simulated. */
  simulatedLabel?: string | null;
}

function lower(a: TariffMoney | null | undefined, b: TariffMoney | null | undefined): TariffMoney | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return Number(b.amount) < Number(a.amount) ? b : a;
}

/** The tariff's rows grouped by tour: the lowest AA price per person (twin share) and RRP of the tour, in the
 *  tariff's order of first appearance, at most `limit` tours. A tour is "on request" only when every row is. */
export function sellTours(items: readonly TariffItem[], limit: number = SELL_LIMIT): SellTour[] {
  const byTour = new Map<string, SellTour & { rows: number; requested: number }>();
  for (const item of items) {
    const known = byTour.get(item.source_id);
    const row = known ?? {
      sourceId: item.source_id, title: item.title ?? item.source_id, country: item.country, days: item.duration_days,
      from: null, rrp: null, onRequest: false, rows: 0, requested: 0,
    };
    row.from = lower(row.from, item.b2b_price_per_person);
    row.rrp = lower(row.rrp, item.rrp_per_person);
    row.simulatedLabel ??= item.simulated_label;
    row.rows += 1;
    if (item.availability === "on_request") row.requested += 1;
    if (!known) byTour.set(item.source_id, row);
  }
  return [...byTour.values()].slice(0, Math.max(0, limit)).map(({ rows, requested, ...tour }) => ({
    ...tour,
    onRequest: rows > 0 && rows === requested,
  }));
}

/** The catalogue's tours (no price: the member reads none), at most `limit`. */
export function catalogTours(tours: readonly CatalogTour[], limit: number = SELL_LIMIT): SellTour[] {
  return tours.slice(0, Math.max(0, limit)).map((c) => ({
    sourceId: c.source_id, title: c.title, country: c.country_code, days: c.duration_days, from: null, rrp: null,
    onRequest: false,
  }));
}

/** What "What you sell" shows: the tours with prices, the tours without (prices off, or the tariff failed), or an
 *  error when neither list could be read. */
export type SellState =
  | { kind: "prices"; tours: SellTour[] }
  | { kind: "tours"; tours: SellTour[]; why: "prices_off" | "prices_unavailable" }
  | { kind: "error" };

export function sellState(input: {
  seesPrices: boolean;
  tariff: readonly TariffItem[] | null;
  catalog: readonly CatalogTour[] | null;
  limit?: number;
}): SellState {
  const limit = input.limit ?? SELL_LIMIT;
  if (input.seesPrices && input.tariff) return { kind: "prices", tours: sellTours(input.tariff, limit) };
  if (input.catalog) {
    return { kind: "tours", tours: catalogTours(input.catalog, limit), why: input.seesPrices ? "prices_unavailable" : "prices_off" };
  }
  return { kind: "error" };
}
