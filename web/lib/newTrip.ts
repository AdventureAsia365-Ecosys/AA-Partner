// web/lib/newTrip.ts
// AA-1262 (S300 audit journey T4 "a client phoned") — the "New trip" drawer's model: the codes the API accepts on
// POST /crm/v1/trips (api/app/intake/member_trip.py, api/app/routers/pipeline.py NewTripIn), the body built from the
// drawer's state, whether it can be saved, and the message for each refusal. Pure functions, unit-tested in
// tests/newTrip.test.ts; the drawer is components/pipeline/NewTripDrawer.tsx.
// How the client reached the agency is not a list here: it is the agency's choices, the admin-editable setting
// crm.intake.member_trip_sources (api/app/intake/trip_sources.py), read from GET /crm/v1/trip-sources.
import { leadSourceLabel } from "@/lib/clients";
import type { Lang, MessageKey } from "@/lib/i18n";

/** One of the agency's "how the client reached you" choices (GET trip-sources), in the drawer's order. */
export interface TripSourceOption {
  code: string;
  channel: string | null;
  label: { en?: string; vi?: string } | null;
}

/** The words of a choice: its stored label (the language's, else English), else the lead-source wording of the code. */
export function tripSourceLabel(lang: Lang, option: TripSourceOption): string {
  const stored = option.label?.[lang] || option.label?.en;
  return stored ? stored : leadSourceLabel(lang, option.code);
}

/** The choices from the API's answer (malformed entries dropped). */
export function tripSourceOptions(data: unknown): TripSourceOption[] {
  const list = (data as { sources?: unknown } | undefined)?.sources;
  if (!Array.isArray(list)) return [];
  return list.flatMap((raw) => {
    const o = raw as Partial<TripSourceOption> | null;
    if (!o || typeof o.code !== "string" || !/^[a-z][a-z0-9_]{0,39}$/.test(o.code)) return [];
    const label = o.label && typeof o.label === "object" ? o.label : null;
    return [{ code: o.code, channel: typeof o.channel === "string" ? o.channel : null, label }];
  });
}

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
  /** A code of the agency's choices; "" = none picked, the API takes the first of the agency's list. */
  source: string;
  destinations: string[];
  month: string; // "2027-03" or ""
  nights: string; // typed digits or ""
  adults: string;
  budget: string; // a TRIP_BUDGETS code or ""
  note: string;
  consent: boolean;
}

/** AA-1333: what is known of a new client before the drawer opens: the contact detail they wrote from, and how they
 *  reached the agency (a source code or its channel). Not something the member filled in. */
export interface NewTripPrefill {
  email?: string;
  phone?: string;
  source?: string;
}

/** The choice the drawer starts on: the one that fits the prefill (its code, else its channel), else the agency's first. */
export function startSource(sources: TripSourceOption[], prefill?: NewTripPrefill): string {
  const fits = prefill?.source ? (sources.find((s) => s.code === prefill.source) ?? sources.find((s) => s.channel === prefill.source)) : undefined;
  return (fits ?? sources[0])?.code ?? "";
}

export function emptyNewTrip(client?: { travelerId: string; name: string }, prefill?: NewTripPrefill): NewTripState {
  return {
    client: client ? { kind: "existing", ...client } : { kind: "new", name: "", email: prefill?.email ?? "", phone: prefill?.phone ?? "" },
    source: "",
    destinations: [],
    month: "",
    nights: "",
    adults: "1",
    budget: "",
    note: "",
    // The member records the client's consent: never pre-ticked (the agency is the data controller; a pre-ticked
    // consent box is not consent). The member ticks it after asking, and the drawer refuses to save without it.
    consent: false,
  };
}

/** AA-1238: something was filled in since the drawer opened. The source it starts on and a prefill are no change. */
export function newTripChanged(state: NewTripState, sources: TripSourceOption[], client?: { travelerId: string; name: string }, prefill?: NewTripPrefill): boolean {
  const source = state.source === startSource(sources, prefill) ? "" : state.source;
  return JSON.stringify({ ...state, source }) !== JSON.stringify(emptyNewTrip(client, prefill));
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

/** The client part of the body: the existing client's id, or a new client's name and the contact details typed. */
function clientPart(c: ClientChoice): Record<string, unknown> {
  if (c.kind === "existing") return { traveler_id: c.travelerId };
  const email = c.email.trim();
  const phone = c.phone.trim();
  return { client: { display_name: c.name.trim().slice(0, MAX_NAME), ...(email ? { email } : {}), ...(phone ? { phone } : {}) } };
}

/** The POST /trips body (blank optional fields are left out; contact details only for a new client). */
export function newTripBody(s: NewTripState): Record<string, unknown> {
  const body: Record<string, unknown> = {
    ...(s.source ? { source: s.source } : {}),
    contact_consent: s.consent,
    adults: whole(s.adults, 1, MAX_ADULTS) ?? 1,
    destinations: TRIP_DESTINATIONS.filter((d) => s.destinations.includes(d)),
  };
  Object.assign(body, clientPart(s.client));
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
  invalid_source: "newTrip.error.source",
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
