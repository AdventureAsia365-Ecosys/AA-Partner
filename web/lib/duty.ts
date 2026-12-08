// web/lib/duty.ts
// AA-961 (card CRM-30; design v3 R37, A-02 Travelling now): the shapes of GET /duty/travelling, /duty/reach,
// POST /duty/reveal and GET /trips/{id}/incidents, and the pure helpers the pages use. Travellers come without names;
// a name or phone opens only through POST /duty/reveal (one audit event per traveller; a reason above the agency's
// reason threshold; an hourly limit, 429 reveal_rate_limited). AA-1341: the threshold, the hourly limit and the window
// choices are settings the API sends with the view (`reason_threshold`, `hourly_limit`, `window_choices`). Edge-safe.

import { formatDate, toDate, type DateLocale } from "./dates";
import { fmt, type MessageKey } from "./i18n";

export type IncidentCode = "weather" | "road" | "health" | "political" | "supplier" | "other";
export type BulkField = "display_name" | "phone" | "email" | "emergency_contact";

export interface DutyLine {
  booking_line_id: string;
  title: string;
  supplier_kind: "aa" | "agency";
  departure_id: string | null;
  service_from: string | null;
  service_to: string | null;
}

export interface DutyTrip {
  trip_id: string;
  title: string;
  stage: "booked" | "pre_departure" | "travelling" | "completed";
  start_date: string | null;
  end_date: string | null;
  owner_member_id: string | null;
  is_mine: boolean;
  on_date: string;
  day_no: number | null;
  place: string | null;
  lines: DutyLine[];
  traveler_ids: string[];
  incident_flag_id: string | null;
  /** AA-1070: travellers whose passport ends too soon for the trip (0 when none). */
  passport_issues?: number;
}

export interface DutyTraveller {
  traveler_id: string;
  trip_ids: string[];
  regions: string[];
  has_phone: boolean;
  has_email: boolean;
  has_emergency_contact: boolean;
  has_health_info: boolean;
}

export interface IncidentTrip {
  trip_id: string;
  title: string;
  stage: string;
  start_date: string | null;
  end_date: string | null;
}

/** S262 (AA-957): an AA departure as the agency knows it, its own booking line on it (title, first service day). */
export interface IncidentDeparture {
  title: string | null;
  date: string | null;
}

export interface OpenIncident {
  incident_flag_id: string;
  departure_id: string;
  departure?: IncidentDeparture | null;
  incident_code: IncidentCode;
  raised_at: string;
  trips: IncidentTrip[];
}

export interface TravellingView {
  today: string;
  timezone: string;
  from: string;
  to: string;
  regions: { region: string; trips: DutyTrip[]; traveller_count: number }[];
  travellers: DutyTraveller[];
  incidents: OpenIncident[];
  truncated: boolean;
  /** AA-1341 (settings; absent from an API before it): the window shown, the choices, the reason threshold, the
   *  member's hourly limit and what is left of it. */
  days?: number;
  window_choices?: number[];
  window_default?: number;
  reason_threshold?: number;
  hourly_limit?: number;
  reveals_left?: number;
}

export interface ReachView {
  region: string;
  on_date: string;
  trips: DutyTrip[];
  travellers: DutyTraveller[];
  incidents: OpenIncident[];
}

export interface TripIncident {
  incident_flag_id: string;
  departure_id: string;
  departure?: IncidentDeparture | null;
  incident_code: IncidentCode;
  status: "open" | "cleared";
  raised_at: string;
  cleared_at: string | null;
}

export type RevealedTraveller = { traveler_id: string } & Partial<Record<BulkField, string | null>>;

/** The API's request bound of one bulk open (app/duty/service.py MAX_BULK, a technical constant). */
export const MAX_BULK = 50;
export const BULK_REASONS = ["duty_of_care", "incident_response", "contact_client", "ops_handoff", "client_request"] as const;

/** The window links of Travelling now: the API's choices (the agency's setting) with their label key and count. */
export function windowLinks(view: Pick<TravellingView, "window_choices" | "days">): { days: number; key: MessageKey; n: number; current: boolean }[] {
  return (view.window_choices ?? []).map((d) => ({
    days: d,
    key: (d === 1 ? "duty.window.today" : "duty.window.next") as MessageKey,
    n: d,
    current: d === view.days,
  }));
}

/** The ``days`` query to send: a whole number of days from the URL, else none (the API opens the agency's default). */
export function requestedDays(raw: string | string[] | undefined): number | null {
  const value = Number(Array.isArray(raw) ? raw[0] : raw);
  return Number.isInteger(value) && value >= 1 ? value : null;
}

/** Region codes are ISO countries ("VN"), or "unknown" when the trip says nothing usable. */
export function regionKey(region: string): MessageKey {
  return (/^[A-Z]{2}$/.test(region) ? `duty.region.${region}` : "duty.region.unknown") as MessageKey;
}

export const KNOWN_REGIONS = ["VN", "LA", "KH", "TH", "MM", "BT", "NP", "ID"] as const;

/** The label key of a region, falling back to the raw code for a country the CRM has no name for. */
export function regionLabel(region: string, tr: (key: MessageKey) => string): string {
  if ((KNOWN_REGIONS as readonly string[]).includes(region) || region === "unknown") return tr(regionKey(region));
  return region;
}

/** Whether a bulk reveal of ``count`` travellers needs the member to pick a reason (card R): above the agency's
 *  threshold (AA-1341, from the API). An unknown threshold asks every time (the API decides anyway). */
export function needsReason(count: number, threshold: number | null | undefined): boolean {
  return typeof threshold === "number" ? count > threshold : count > 0;
}

/** The trips of one traveller in the view, in the view's order (card E: one row, every trip). */
export function tripsOf(view: Pick<TravellingView, "regions">, traveller: DutyTraveller): DutyTrip[] {
  const all = view.regions.flatMap((g) => g.trips);
  return traveller.trip_ids.map((id) => all.find((t) => t.trip_id === id)).filter((t): t is DutyTrip => t !== undefined);
}

/** The fields worth asking for: only those the traveller has. */
export function availableFields(traveller: DutyTraveller): BulkField[] {
  const out: BulkField[] = ["display_name"];
  if (traveller.has_phone) out.push("phone");
  if (traveller.has_email) out.push("email");
  if (traveller.has_emergency_contact) out.push("emergency_contact");
  return out;
}

/** The error key of a failed bulk reveal (BFF detail -> message). */
export function revealErrorKey(status: number, detail: string): MessageKey {
  if (status === 429 || detail === "reveal_rate_limited") return "duty.reveal.rateLimited";
  if (detail === "reason_required") return "duty.reveal.reasonRequired";
  if (detail === "too_many_travelers") return "duty.reveal.tooMany";
  return "duty.reveal.failed";
}

/** The departure of an incident in words ("Ha Long cruise, from 12 Nov 2026"), or null to leave it out: the Booking
 * departure id is an opaque code and is never shown (S262 AA-957 evidence). */
export function incidentDeparture(
  departure: IncidentDeparture | null | undefined,
  locale: DateLocale,
  tr: (key: MessageKey) => string,
): string | null {
  const title = departure?.title?.trim();
  if (!title) return null;
  return departure?.date ? fmt(tr("duty.incident.departureOn"), { title, date: formatDate(departure.date, locale) }) : title;
}

/** Whole days from `from` to `to` (ISO calendar dates); null when either is not a date. */
function daysBetween(from: string, to: string): number | null {
  const a = toDate(from);
  const b = toDate(to);
  return a && b ? Math.round((b.getTime() - a.getTime()) / 86_400_000) : null;
}

/**
 * AA-1129 (S283 audit row 6, S285 live check): where a trip is in time, against the view's `today` (the agency's
 * timezone, from the API). Before its start date: "starts" in `n` days (the API's day number is the first day's, not
 * today's); during the trip: "day" `n`; without a day number (past its end, or no start date): "leaves".
 */
export function tripWhen(
  trip: Pick<DutyTrip, "start_date" | "day_no">,
  today: string,
): { kind: "starts"; n: number } | { kind: "day"; n: number } | { kind: "leaves" } {
  const ahead = trip.start_date ? daysBetween(today, trip.start_date) : null;
  if (ahead !== null && ahead > 0) return { kind: "starts", n: ahead };
  if (trip.day_no !== null) return { kind: "day", n: trip.day_no };
  return { kind: "leaves" };
}
