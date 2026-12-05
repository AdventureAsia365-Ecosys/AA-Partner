// web/lib/newTrip.ts
// AA-1262 (S300 audit journey T4 "a client phoned") — the "New trip" drawer's model: the codes the API accepts on
// POST /crm/v1/trips (api/app/intake/member_trip.py, api/app/routers/pipeline.py NewTripIn), the body built from the
// drawer's state, whether it can be saved, and the message for each refusal. Pure functions, unit-tested in
// tests/newTrip.test.ts; the drawer is components/pipeline/NewTripDrawer.tsx.
import type { MessageKey } from "@/lib/i18n";

/** How the client reached the agency (the trip's lead source); phone first: the commonest case. */
export const TRIP_SOURCES = ["phone", "walk_in", "email", "whatsapp", "other"] as const;
export type TripSource = (typeof TRIP_SOURCES)[number];

/** The destinations of the Stage 1 form (api/app/intake/stage1.py DESTINATIONS, without "not sure": none picked is
 *  the same answer). */
export const TRIP_DESTINATIONS = ["vietnam", "laos", "cambodia", "thailand", "myanmar", "bhutan", "nepal", "indonesia"] as const;
export const TRIP_BUDGETS = ["under_1000", "1000_2000", "2000_3500", "3500_5000", "over_5000", "not_sure"] as const;

export const MAX_NAME = 120;
export const MAX_NOTE = 4000;
export const MAX_ADULTS = 50;
export const MAX_NIGHTS = 90;

/** The client the trip is for: one found by search (or the profile it was started from), or a new one by name. */
export type ClientChoice =
  | { kind: "existing"; travelerId: string; name: string }
  | { kind: "new"; name: string; email: string; phone: string };

export interface NewTripState {
  client: ClientChoice;
  source: TripSource;
  destinations: string[];
  month: string; // "2027-03" or ""
  nights: string; // typed digits or ""
  adults: string;
  budget: string; // a TRIP_BUDGETS code or ""
  note: string;
  consent: boolean;
}

export function emptyNewTrip(client?: { travelerId: string; name: string }): NewTripState {
  return {
    client: client ? { kind: "existing", ...client } : { kind: "new", name: "", email: "", phone: "" },
    source: "phone",
    destinations: [],
    month: "",
    nights: "",
    adults: "1",
    budget: "",
    note: "",
    // The member records the client's consent; ticked by default because the client asked for the trip themselves
    // (the member can untick it, and the drawer then refuses to save).
    consent: true,
  };
}

function whole(value: string, lo: number, hi: number): number | null {
  const v = value.trim();
  if (!/^\d+$/.test(v)) return null;
  const n = Number(v);
  return n >= lo && n <= hi ? n : null;
}

/** The first problem that stops a save, as a message key; null when the drawer can save. */
export function newTripProblem(s: NewTripState): MessageKey | null {
  if (s.client.kind === "existing" ? !s.client.travelerId : !s.client.name.trim()) return "newTrip.problem.client";
  if (whole(s.adults, 1, MAX_ADULTS) === null) return "newTrip.problem.adults";
  if (s.nights.trim() && whole(s.nights, 1, MAX_NIGHTS) === null) return "newTrip.problem.nights";
  if (!s.consent) return "newTrip.problem.consent";
  return null;
}

/** The POST /trips body (blank optional fields are left out; contact details only for a new client). */
export function newTripBody(s: NewTripState): Record<string, unknown> {
  const body: Record<string, unknown> = {
    source: s.source,
    contact_consent: s.consent,
    adults: whole(s.adults, 1, MAX_ADULTS) ?? 1,
    destinations: TRIP_DESTINATIONS.filter((d) => s.destinations.includes(d)),
  };
  if (s.client.kind === "existing") {
    body.traveler_id = s.client.travelerId;
  } else {
    const email = s.client.email.trim();
    const phone = s.client.phone.trim();
    body.client = { display_name: s.client.name.trim().slice(0, MAX_NAME), ...(email ? { email } : {}), ...(phone ? { phone } : {}) };
  }
  const nights = s.nights.trim() ? whole(s.nights, 1, MAX_NIGHTS) : null;
  if (nights !== null) body.nights = nights;
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(s.month)) body.month = s.month;
  if ((TRIP_BUDGETS as readonly string[]).includes(s.budget)) body.budget_band = s.budget;
  const note = s.note.trim();
  if (note) body.note = note.slice(0, MAX_NOTE);
  return body;
}

/** The message of each refusal code the drawer can meet (the API's detail). */
const ERROR_KEYS: Record<string, MessageKey> = {
  duplicate_traveler: "newTrip.error.duplicate",
  consent_required: "newTrip.problem.consent",
  invalid_dates: "newTrip.error.dates",
  invalid_client_name: "newTrip.error.contact",
  invalid_email: "newTrip.error.contact",
  invalid_phone: "newTrip.error.contact",
  traveler_not_found: "newTrip.error.clientGone",
  role_forbidden: "newTrip.error.forbidden",
};

/** The message for a refused save (the API's detail code first, then the status). */
export function newTripErrorKey(status: number, detail: string): MessageKey {
  const known = Object.hasOwn(ERROR_KEYS, detail) ? ERROR_KEYS[detail] : undefined;
  if (known) return known;
  if (status === 429) return "newTrip.error.busy";
  if (status === 422) return "newTrip.error.contact";
  return "newTrip.error.save";
}

/** The id of the client a 409 duplicate_traveler names (body.traveler_id), so the drawer can offer that client. */
export function duplicateClientId(body: unknown): string | null {
  const id = (body as { traveler_id?: unknown } | undefined)?.traveler_id;
  return typeof id === "string" && /^[0-9a-f-]{36}$/.test(id) ? id : null;
}
