// web/lib/tripText.ts
// AA-1486 item 4 (root ADR 0019 d10): the agency's own text on the hosted tour page. A link that carries an agency's
// inquiry form key (`?f=<key>`) shows that agency's name and text when it has a publishable text of the tour:
//
//   GET <CRM API>/crm/public/v1/forms/<form key>/tour-text?tour=<AA catalogue key>
//   200 {agency_name, text: {...} | null}   null = no publishable text; 404 unknown or disabled key; 429; 503
//
// Only a 200 with a text changes the page. Anything else (no text, an unknown key, a fault, a slow API) is null: the
// page shows Adventure Asia's text under Adventure Asia's name, never one under the other's name.
//
// The API keeps the answer (setting crm.trip_page.agency_text_cache_s), so nothing is cached here. The web asks from
// one address for every visitor, so a visitor is stopped here: after 20 unknown keys a minute (lib/intakeForms.ts) and
// after AGENCY_TOURS_PER_MINUTE different agency tours a minute, so nobody can use up an agency's reads by cycling tours.
import { FORM_KEY, TOUR_KEY } from "./bookNow";
import { countMiss, missesUsedUp, releaseMiss } from "./intakeForms";
import type { TripPageData } from "./tripPage";

const FETCH_TIMEOUT_MS = 5_000; // technical-constant: request timeout, as the CIS read of the page (lib/tripPage.ts)

// technical-constant: security invariant, the different agency tours one viewer opens in a minute (the same tour again
// is not counted).
export const AGENCY_TOURS_PER_MINUTE = 20;
const TOURS_WINDOW_MS = 60_000; // technical-constant: the "minute" of the line above, as lib/intakeForms.ts
const TOURS_MAX_VIEWERS = 10_000; // technical-constant: memory bound
const toursSeen = new Map<string, Set<string>>();
let toursWindowStart = 0;

function tourAllowed(viewer: string, tour: string, now: number): boolean {
  if (now - toursWindowStart >= TOURS_WINDOW_MS) {
    toursWindowStart = now;
    toursSeen.clear();
  }
  const seen = toursSeen.get(viewer) ?? new Set<string>();
  toursSeen.delete(viewer);
  toursSeen.set(viewer, seen); // re-inserted last: the most recently seen viewer
  while (toursSeen.size > TOURS_MAX_VIEWERS) toursSeen.delete(toursSeen.keys().next().value as string);
  if (seen.has(tour)) return true;
  if (seen.size >= AGENCY_TOURS_PER_MINUTE) return false;
  seen.add(tour);
  return true;
}

function viewerAllowed(viewer: string, tour: string, now: number): boolean {
  return !missesUsedUp(viewer, now) && tourAllowed(viewer, tour, now);
}

/** Tests only. */
export function clearToursSeen(): void {
  toursSeen.clear();
  toursWindowStart = 0;
}

/** The machine-readable mark of AI-written text (catalog.http.v1 AiMark). */
export interface TripAiMark {
  ai_generated: boolean;
  generator: string;
  model: string | null;
  generated_at: string | null;
  human_edited: boolean | null;
}

export interface AgencyTrip {
  agencyName: string;
  /** The page's data with the agency's text in place of Adventure Asia's (never a mix of the two). */
  trip: TripPageData;
  ai: TripAiMark;
}

function text(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v : null;
}

function aiMark(v: unknown): TripAiMark | null {
  if (!v || typeof v !== "object") return null;
  const a = v as Record<string, unknown>;
  if (typeof a.ai_generated !== "boolean" || typeof a.generator !== "string") return null;
  return {
    ai_generated: a.ai_generated,
    generator: a.generator,
    model: text(a.model),
    generated_at: text(a.generated_at),
    human_edited: typeof a.human_edited === "boolean" ? a.human_edited : null,
  };
}

/** The agency's page data, or null when the answer holds no complete text. `trip` = Adventure Asia's page data: only
 * its ids are kept, every text field is the agency's (a blank one stays blank). */
export function agencyTrip(body: unknown, trip: TripPageData): AgencyTrip | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const agencyName = text(b.agency_name);
  if (!agencyName || !b.text || typeof b.text !== "object") return null;
  const t = b.text as Record<string, unknown>;
  const name = text(t.title);
  const ai = aiMark(t.ai);
  if (!name || !ai) return null;
  return {
    agencyName,
    ai,
    trip: {
      tour_id: trip.tour_id,
      source_id: trip.source_id,
      country: text(t.country),
      duration: text(t.duration),
      name,
      subtitle: text(t.subtitle),
      summary: text(t.summary),
      itineraries: text(t.itinerary_text),
      highlights: Array.isArray(t.highlights) ? t.highlights.filter((h): h is string => typeof h === "string") : [],
      seo_title: text(t.seo_title),
      seo_meta: text(t.seo_meta),
    },
  };
}

/** Read the agency's text of the page's own tour. The tour is the page's catalogue key (CIS `source_id`), never the
 * link's `p=`: a link cannot put another tour's text on this page. Never throws. */
export async function loadAgencyTrip(
  apiOrigin: string,
  formKey: string,
  trip: TripPageData,
  viewer: string,
  fetchImpl: typeof fetch = fetch,
): Promise<AgencyTrip | null> {
  const tour = trip.source_id;
  if (!apiOrigin || !FORM_KEY.test(formKey) || !tour || !TOUR_KEY.test(tour)) return null;
  const now = Date.now();
  if (!viewerAllowed(viewer, `${formKey} ${tour}`, now)) return null;
  // The slot is taken before the read and given back when the key is known: parallel requests cannot all pass first.
  countMiss(viewer, now);
  let missed = false;
  try {
    const query = new URLSearchParams({ tour });
    const res = await fetchImpl(`${apiOrigin}/crm/public/v1/forms/${encodeURIComponent(formKey)}/tour-text?${query}`, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    missed = res.status === 404;
    return res.ok ? agencyTrip(await res.json(), trip) : null;
  } catch {
    return null;
  } finally {
    if (!missed) releaseMiss(viewer, now);
  }
}
