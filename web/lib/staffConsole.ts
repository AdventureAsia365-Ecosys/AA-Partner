// web/lib/staffConsole.ts
// AA-1019 — the types /crm/staff/v1 answers (AA-956 S-02, AA-971 S-04) and the pure helpers of the staff console's
// pages: board rows, the deletion countdown, the manifest columns and file, ticket and break-glass input checks, the
// session banner, refusal codes. Edge-safe (no Node API), unit-tested (tests/staffConsole.test.ts).

import { plural, type Lang } from "./i18n";

// ── S-02 ops releases ────────────────────────────────────────────────────────────────────────────────────────────
export const MISSING_ITEMS = ["stage3", "waiver", "arrival_flight", "departure_flight"] as const;
export type MissingItem = (typeof MISSING_ITEMS)[number];

export interface Completeness {
  travellers: number;
  complete: number;
  missing: Partial<Record<MissingItem, number>>;
}

export interface BoardItem {
  tenant_id: string;
  agency_name: string | null;
  agency_status: "active" | "locked";
  trip_id: string;
  trip_ref: string;
  /** AA-1220: the AA tour the trip books (a catalogue title, no personal data); null on an older API or no line. */
  tour_title?: string | null;
  status: "live" | "withdrawn";
  withdrawn_at: string | null;
  withdraw_reason: "trip_cancelled" | "aa_lines_cancelled" | "agency_withdrawn" | null;
  start_date: string | null;
  end_date: string | null;
  traveller_count: number;
  complete: boolean;
  completeness: Completeness;
  departure_ids: string[];
  payload_version: number;
  refreshed_at: string | null;
  t21_alerted: boolean;
  purge_at: string | null;
  days_to_purge: number | null;
  view_count: number;
  last_viewed_at: string | null;
}

export interface Board {
  items: BoardItem[];
  horizon_days: number;
  incident_admin_url: string | null;
  /** AA-1220: the Booking staff admin's departure board (see departureHref); null when not configured or older API. */
  departures_admin_url?: string | null;
  /** AA-1341 (platform settings, absent from an API before it): the window choices and the default, the days back
   *  the board still lists started trips and withdrawals, the "deleted soon" warning, and the two fixed rules the
   *  copy names (deletion after the return date, the T-21 check). */
  window_choices?: number[];
  window_default?: number;
  past_days?: number;
  purge_warning_days?: number;
  retention_days?: number;
  t21_days?: number;
  /** AA-1340: the view the answer holds; absent when none was asked (or an older API, which then sent every row). */
  view?: string;
}

/** AA-1340: the views of the board, one per row of the staff Today page that opens it (API staff_ops.py). */
export const BOARD_VIEWS = ["missing", "withdrawn"] as const;
export type BoardView = (typeof BOARD_VIEWS)[number];

/** The view of the URL or of an answer, or null for none or one this page does not know. */
export function boardView(raw: string | string[] | undefined): BoardView | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return BOARD_VIEWS.find((v) => v === value) ?? null;
}

/** The query of the board read: the view alone (it has its own window), else the days asked for. */
export function boardQuery(view: BoardView | null, days: number | null): URLSearchParams {
  if (view) return new URLSearchParams({ view });
  return new URLSearchParams(days === null ? {} : { days: String(days) });
}

/** The view an ANSWER holds and the days its sentence names (the board's own numbers), or null for the whole board. */
export function boardFilter(board: Pick<Board, "view" | "t21_days" | "past_days">): { view: BoardView; days: number | "" } | null {
  const view = boardView(board.view);
  return view && { view, days: (view === "missing" ? board.t21_days : board.past_days) ?? "" };
}

export interface Flight {
  flight_no: string | null;
  airport: string | null;
  sched_local: string | null;
  tz: string | null;
}

export interface ReleaseTraveller {
  traveler_id: string;
  role: string;
  name: string | null;
  given_name: string | null;
  family_name: string | null;
  age_band: string | null;
  dietary: string[];
  mobility: string[];
  arrival: Flight | null;
  departure: Flight | null;
  insurance: string | null;
  /** AA-1070 (document v2): the rooming list's room (number and codes); absent on a v1 document. */
  room?: { room_no: number; room_type: string; bed_pref: string | null } | null;
}

export interface ReleaseDocument {
  v: number;
  trip: {
    trip_ref: string;
    start_date: string | null;
    end_date: string | null;
    adults: number;
    children: number;
    agency_name: string | null;
    agency_timezone: string;
  };
  lines: {
    booking_line_id: string;
    title: string | null;
    tour_id: string | null;
    departure_id: string | null;
    bk_booking_id: string | null;
    service_from: string | null;
    service_to: string | null;
  }[];
  travellers: ReleaseTraveller[];
}

export interface Release {
  tenant_id: string;
  trip_id: string;
  ops_release_id: string;
  payload_version: number;
  fields_released: string[];
  completeness: Completeness;
  complete: boolean;
  departure_ids: string[];
  bk_booking_ids: string[];
  released_at: string | null;
  refreshed_at: string | null;
  purge_at: string | null;
  days_to_purge: number | null;
  view_count: number;
  incident_admin_url: string | null;
  /** AA-1220: the Booking staff admin's departure board (see departureHref); null when not configured or older API. */
  departures_admin_url?: string | null;
  document: ReleaseDocument;
}

export interface Manifest {
  filename: string;
  watermark: string;
  row_count: number;
  fields: string[];
  csv: string;
}

/** The manifest columns a supplier may receive (API MANIFEST_FIELDS, same order) and the API's default pick. */
export const MANIFEST_FIELDS = ["name", "age_band", "dietary", "mobility", "arrival_flight", "departure_flight", "room"] as const;
export type ManifestField = (typeof MANIFEST_FIELDS)[number];
export const MANIFEST_DEFAULT: readonly ManifestField[] = ["name", "age_band", "dietary", "mobility"];

/** AA-1341: the ``days`` query to send: a whole number of days from the URL, else none (the API opens the platform
 *  setting's default window; the choices come back with the board). */
export function boardDays(raw: string | string[] | undefined): number | null {
  const value = Number(Array.isArray(raw) ? raw[0] : raw);
  return Number.isInteger(value) && value >= 1 ? value : null;
}

/** The board's window choices (the setting), always holding the window shown. */
export function boardWindows(board: Pick<Board, "window_choices" | "horizon_days">): number[] {
  return [...new Set([...(board.window_choices ?? []), board.horizon_days])].sort((a, b) => a - b);
}

/** The missing items with a count above zero, in a fixed order. */
export function missingItems(c: Completeness | null | undefined): { item: MissingItem; n: number }[] {
  if (!c) return [];
  return MISSING_ITEMS.map((item) => ({ item, n: c.missing?.[item] ?? 0 })).filter((m) => m.n > 0);
}

/** What the "Deleted in" cell says: in n days, today, or no return date yet. */
export function purgeLabel(days: number | null | undefined): { key: "staff.ops.purgeIn" | "staff.ops.purgeToday" | "staff.ops.purgeUnknown"; n: number } {
  if (days === null || days === undefined) return { key: "staff.ops.purgeUnknown", n: 0 };
  if (days <= 0) return { key: "staff.ops.purgeToday", n: 0 };
  return { key: "staff.ops.purgeIn", n: days };
}

/** The tone of the countdown: within the warning days (AA-1341: the platform setting the board sends) is a warning,
 *  so the ground team finishes with the details in time. An unknown setting warns on the deletion day only. */
export function purgeTone(days: number | null | undefined, warnDays: number | null | undefined): "warning" | "neutral" {
  return days !== null && days !== undefined && days <= (warnDays ?? 0) ? "warning" : "neutral";
}

/** AA-1220: how the console names a trip for a person: what it is (the AA tour, else its destinations) and when it
 *  starts, e.g. "Tropical Jewels · 20 Nov 2026". Never the trip id: the short reference stays a secondary detail. An
 *  empty result means the caller shows its own fallback ("Trip"). `day` formats an ISO date in the page's locale. */
export function tripName(
  parts: { tour?: string | null; destinations?: readonly string[] | null; start?: string | null; month?: string | null },
  day: (iso: string) => string,
): string {
  const what = (parts.tour ?? "").trim() || (parts.destinations ?? []).filter(Boolean).join(", ");
  const when = parts.start ? day(parts.start) : (parts.month ?? "");
  return [what, when].filter(Boolean).join(" · ");
}

/** "2 adults, 1 child": both counts with their own singular (AA-1340). */
export function partyText(lang: Lang, adults: number, children: number): string {
  return `${plural(lang, "travel.pax.adults", adults)}, ${plural(lang, "travel.pax.children", children)}`;
}

/** AA-1220: a short reference people can say or paste (the first 8 characters of an id), shown as secondary text. */
export const shortRef = (id: string | null | undefined): string => (id ? id.slice(0, 8) : "");

/** AA-1220: the Booking staff admin page of one departure (its drawer on the departure board, `?departure=<id>`), or
 *  null without a configured admin or an id. Ops open the departure instead of pasting its id. */
export function departureHref(base: string | null | undefined, departureId: string | null | undefined): string | null {
  if (!base || !departureId) return null;
  return `${base}?departure=${encodeURIComponent(departureId)}`;
}

/** The console path of one release (agency and trip ids are UUIDs from the API). */
export function releaseHref(tenantId: string, tripId: string): string {
  return `/staff/ops/${encodeURIComponent(tenantId)}/${encodeURIComponent(tripId)}`;
}

/** Only known columns, in the API's order (unknown ones dropped, never sent). */
export function pickFields(picked: readonly string[]): ManifestField[] {
  return MANIFEST_FIELDS.filter((f) => picked.includes(f));
}

export function manifestQuery(fields: readonly ManifestField[]): URLSearchParams {
  const q = new URLSearchParams();
  for (const f of fields) q.append("fields", f);
  return q;
}

/** A safe download file name (the API's, else a plain fallback): letters, digits, dot, dash, underscore only. */
export function manifestFilename(m: Pick<Manifest, "filename" | "watermark">): string {
  const clean = (m.filename || "").replace(/[^A-Za-z0-9._-]/g, "");
  return clean.endsWith(".csv") && clean.length > 4 ? clean : `manifest-${(m.watermark || "export").replace(/[^A-Za-z0-9-]/g, "")}.csv`;
}

/** "VN123 SGN 2026-04-03T10:20 (Asia/Ho_Chi_Minh)" or "". */
export function flightText(f: Flight | null | undefined): string {
  if (!f) return "";
  const head = [f.flight_no, f.airport, f.sched_local?.replace("T", " ")].filter(Boolean).join(" ");
  return f.tz ? `${head} (${f.tz})` : head;
}

export function travellerName(p: Pick<ReleaseTraveller, "name" | "given_name" | "family_name">): string {
  const full = [p.given_name, p.family_name].filter(Boolean).join(" ");
  return full || p.name || "";
}

// ── S-04 support and break-glass ─────────────────────────────────────────────────────────────────────────────────
/** The ticket pattern of the API and crm-033 ("SUP-1042", "INC-7"). */
export const TICKET_PATTERN = /^[A-Za-z][A-Za-z0-9]{0,15}-[0-9]{1,10}$/;

export function ticketValid(value: string): boolean {
  return TICKET_PATTERN.test(value.trim());
}

/** The break-glass reason codes (API BreakglassReason, crm-033 CHECK). */
export const BREAKGLASS_REASONS = [
  "security_incident",
  "data_corruption",
  "legal_request",
  "owner_unreachable",
  "service_outage",
] as const;
export type BreakglassReason = (typeof BREAKGLASS_REASONS)[number];
/** AA-1341: the shortest break-glass length (the database's CHECK), the longest and the one the form fills in (platform
 *  settings), as GET breakglass/agencies sends them. */
export interface BreakglassAgencies {
  items: BreakglassAgency[];
  minutes_min?: number;
  minutes_max?: number;
  minutes_default?: number;
}

export interface BreakglassMinutes {
  min: number;
  max: number;
  default: number;
}

/** The minutes range of the answer, or null from an API before AA-1341 (the form then sends none: the API's default). */
export function breakglassMinutes(view: Omit<BreakglassAgencies, "items">): BreakglassMinutes | null {
  const { minutes_min: min, minutes_max: max, minutes_default: def } = view;
  if (typeof min !== "number" || typeof max !== "number" || typeof def !== "number") return null;
  return { min, max, default: def };
}

export function minutesValid(value: number, range: BreakglassMinutes): boolean {
  return Number.isInteger(value) && value >= range.min && value <= range.max;
}

export interface GrantedAgency {
  tenant_id: string;
  agency_name: string;
  expires_at: string;
  show_identity: boolean;
  in_use: boolean;
  mine: boolean;
  /** AA-1340: a session was opened under this grant; absent on an older API (then nothing is said). */
  started?: boolean;
}

/** AA-1340: the agencies nobody has started on first (the row "Agencies waiting for support" of Today), the API's order
 *  inside each part. */
export function waitingFirst(agencies: readonly GrantedAgency[]): GrantedAgency[] {
  return [...agencies].sort((a, b) => Number(a.started !== false) - Number(b.started !== false));
}

export interface BreakglassAgency {
  tenant_id: string;
  agency_name: string | null;
  agency_status: "active" | "locked";
  my_session_expires_at: string | null;
}

export type SessionKind = "support" | "breakglass";

/** Why a session of the caller's is over (API sessions.END_REASONS, AA-1019 D1); null while it is live. */
export const END_REASONS = ["staff_ended", "owner_ended", "session_expired", "grant_expired"] as const;
export type EndReason = (typeof END_REASONS)[number];

export interface SessionView {
  tenant_id: string;
  session_id: string;
  kind: SessionKind;
  status: "active" | "ended" | "revoked" | "expired";
  ticket_ref: string;
  reason_code: string | null;
  show_identity: boolean;
  started_at: string;
  expires_at: string;
  /** When it ended (null while live, and for one still marked open whose window passed). */
  ended_at?: string | null;
  end_reason?: EndReason | null;
  owners_notified?: number | null;
}

export interface MySessions {
  tenant_id: string;
  agency_name: string | null;
  agency_status: string | null;
  sessions: SessionView[];
}

export interface SessionRef {
  kind: SessionKind;
  session_id: string;
  show_identity: boolean;
  expires_at: string;
}

export interface Overview {
  tenant_id: string;
  agency_name: string;
  status: string;
  default_locale: string;
  settings: Record<string, unknown> | null;
  pipeline: Record<string, number>;
  session: SessionRef;
}

export interface StaffTrip {
  trip_id: string;
  stage: string;
  stage_entered_at: string | null;
  waiting_on: string;
  start_date: string | null;
  end_date: string | null;
  month: string | null;
  nights: number | null;
  destinations: string[];
  party_adults: number;
  party_children: number;
  party_type: string | null;
  last_activity_at: string | null;
}

/** The trips page size of the agency view (API max 200, default 50). */
export const TRIPS_PAGE = 25;

export interface TripsPage {
  items: StaffTrip[];
  next_cursor: string | null;
  session: SessionRef;
}

export interface TripDetail extends StaffTrip {
  stage_history: {
    history_id: string;
    from_stage: string | null;
    to_stage: string;
    reason_code: string;
    at: string | null;
    by: string;
  }[];
  party: { traveler_id: string; role: string; display_name: string }[] | null;
  identity_hidden: boolean;
  session: SessionRef;
}

/** The live session among the caller's own (newest first from the API), or null. */
export function liveSession(sessions: readonly SessionView[]): SessionView | null {
  return sessions.find((s) => s.status === "active") ?? null;
}

/** How long after a session ended its agency page still names the reason instead of "no open session". */
export const ENDED_NOTICE_MS = 24 * 60 * 60 * 1000;

/** The reason of a session that is over: the API's end_reason, else read from its status (an older API). */
export function endReason(s: Pick<SessionView, "status" | "end_reason">): EndReason | null {
  if (s.end_reason && (END_REASONS as readonly string[]).includes(s.end_reason)) return s.end_reason;
  if (s.status === "revoked") return "owner_ended";
  if (s.status === "ended") return "staff_ended";
  if (s.status === "expired") return "session_expired";
  return null;
}

/** The agency page with no live session (AA-1019 D1): the message key saying why the caller's latest session is over
 * when it ended within ENDED_NOTICE_MS (no further API call), else null (the page says "no open session"). */
export function endedNoticeKey(sessions: readonly SessionView[], now: Date = new Date()): `staff.ended.${EndReason}` | null {
  if (liveSession(sessions)) return null;
  const latest = sessions[0];
  if (!latest) return null;
  const reason = endReason(latest);
  if (!reason) return null;
  const at = Date.parse(latest.ended_at || latest.expires_at);
  if (!Number.isFinite(at) || now.getTime() - at > ENDED_NOTICE_MS) return null;
  return `staff.ended.${reason}`;
}

/** The refusal codes the console words itself (each has an EN and a VI line in lib/i18nStaff.ts); anything else is the
 * generic error. */
export const REFUSALS = [
  "no_support_session",
  "support_session_ended",
  "support_access_expired",
  "tenant_locked",
  "no_support_grant",
  "support_session_in_use",
  "breakglass_in_use",
  "breakglass_minutes_over_max",
  "e2e_synthetic_only",
  "missing_group",
  "release_not_found",
  "tenant_status",
  "tenant_not_found",
  "manifest_field_unknown",
  "invalid_cursor",
] as const;

export function refusalKey(detail: string | null | undefined): `staff.refused.${(typeof REFUSALS)[number]}` | "staff.error" {
  return (REFUSALS as readonly string[]).includes(detail ?? "")
    ? (`staff.refused.${detail}` as `staff.refused.${(typeof REFUSALS)[number]}`)
    : "staff.error";
}

/** The environment badge of the console's top bar: the i18n key of a non-prod environment, null on prod. */
export function envBadgeKey(environment: string): "staff.env.dev" | "staff.env.stg" | "staff.env.test" | "staff.env.local" | null {
  return environment === "dev" || environment === "stg" || environment === "test" || environment === "local"
    ? (`staff.env.${environment}` as const)
    : null;
}

/** An agency id from a URL segment: a lower-case UUID, else null (the page answers not found). */
export function uuidParam(raw: string): string | null {
  const v = (raw || "").toLowerCase();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v) ? v : null;
}
