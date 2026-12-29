// AA-1486 item 4 — the agency's own text on the hosted tour page: the CRM read, the page and its metadata with and
// without a text, and the redirects that keep the agency of the link.
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bookingLink, tripPath } from "@/lib/bookNow";
import { clearFormMemo, MISS_LIMIT_PER_MINUTE } from "@/lib/intakeForms";
import type { TripPageData } from "@/lib/tripPage";
import { AGENCY_TOURS_PER_MINUTE, agencyTrip, clearToursSeen, loadAgencyTrip } from "@/lib/tripText";
import { testConfig } from "./helpers";

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "cloudfront-viewer-address": "203.0.113.9:4000", host: "go.example.test" }),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("@/components/booking/BookNowWidget", () => ({
  BookNowWidget: (p: { formKey: string; tour: string | null }) => `widget:${p.formKey}:${p.tour}`,
}));

const CIS = "https://cis-api.example.test";
const API = "https://api.example.test";
const ID = "0b6f1d2e-3c4a-4b5c-8d9e-0f1a2b3c4d5e";
const NEW_ID = "1c7a2e3f-4d5b-4c6d-9e0f-1a2b3c4d5e6f";
const KEY = "k".repeat(22);
const VIEWER = "203.0.113.9";

const AA: TripPageData = {
  tour_id: ID,
  source_id: "INV-7/a b",
  country: "Vietnam",
  duration: "8 days",
  name: "Platform highlands",
  subtitle: "Platform subtitle",
  summary: "Platform summary.",
  itineraries: "Day 1. Platform day.",
  highlights: ["Platform highlight"],
  seo_title: "Platform search title",
  seo_meta: "Platform search text.",
};
const TEXT = {
  title: "Lantern highlands",
  subtitle: null,
  summary: "Lantern summary.",
  highlights: ["Lantern highlight", 4],
  itinerary_text: "Day 1 — Lantern day\nWalk.",
  seo_title: "Lantern search title",
  seo_meta: null,
  country: "Vietnam",
  duration: "8 days",
  ai: { ai_generated: true, generator: "Example generator", model: null, generated_at: null, human_edited: true },
};
const ANSWER = { agency_name: "Lantern Travel", text: TEXT };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

beforeEach(() => {
  clearFormMemo();
  clearToursSeen();
});

describe("tripPath", () => {
  it("keeps only a valid f and p", () => {
    const link = bookingLink({ f: KEY, p: "INV 7&x=1", utm_source: "mail" } as never);
    expect(tripPath(ID, link)).toBe(`/trip/${ID}?f=${KEY}&p=INV+7%26x%3D1`);
    expect(tripPath(ID, bookingLink({ f: KEY }))).toBe(`/trip/${ID}?f=${KEY}`);
    expect(tripPath(ID, bookingLink({ f: "short", p: "INV-7" }))).toBe(`/trip/${ID}`);
  });
});

describe("loadAgencyTrip", () => {
  it("asks for the page's own tour, uncached, and answers the agency's fields only", async () => {
    const fetchImpl = vi.fn(async () => json(ANSWER));
    const found = await loadAgencyTrip(API, KEY, AA, VIEWER, fetchImpl as never);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${API}/crm/public/v1/forms/${KEY}/tour-text?tour=INV-7%2Fa+b`);
    expect(init.cache).toBe("no-store");
    expect(found?.agencyName).toBe("Lantern Travel");
    expect(found?.trip).toMatchObject({ tour_id: ID, source_id: AA.source_id, subtitle: null, seo_meta: null });
    expect(found?.trip.highlights).toEqual(["Lantern highlight"]);
    expect(JSON.stringify(found)).not.toContain("Platform");
  });

  it("is null without a text, on any fault, and without a key or a catalogue key", async () => {
    const answers = [
      async () => json({ agency_name: "Lantern Travel", text: null }),
      async () => json({ agency_name: "", text: TEXT }),
      async () => json({ agency_name: "Lantern Travel", text: { ...TEXT, title: " " } }),
      async () => json({ agency_name: "Lantern Travel", text: { ...TEXT, ai: null } }),
      async () => json({ detail: "agency_text_unavailable" }, 503),
      async () => json({ detail: "rate_limited" }, 429),
      async () => new Response("<html>", { status: 200 }),
      async () => {
        throw new TypeError("fetch failed");
      },
    ];
    for (const fetchImpl of answers) expect(await loadAgencyTrip(API, KEY, AA, VIEWER, fetchImpl as never)).toBeNull();
    const never = vi.fn();
    expect(await loadAgencyTrip(API, KEY, { ...AA, source_id: null }, VIEWER, never)).toBeNull();
    expect(await loadAgencyTrip(API, "short", AA, VIEWER, never)).toBeNull();
    expect(await loadAgencyTrip("", KEY, AA, VIEWER, never)).toBeNull();
    expect(never).not.toHaveBeenCalled();
    expect(agencyTrip(null, AA)).toBeNull();
  });

  it("stops a visitor who tries many unknown keys, and nobody else", async () => {
    const unknown = vi.fn(async () => json({ detail: "form_not_found" }, 404));
    for (let i = 0; i < MISS_LIMIT_PER_MINUTE + 5; i++) await loadAgencyTrip(API, KEY, AA, VIEWER, unknown as never);
    expect(unknown).toHaveBeenCalledTimes(MISS_LIMIT_PER_MINUTE);
    const good = vi.fn(async () => json(ANSWER));
    expect(await loadAgencyTrip(API, KEY, AA, "198.51.100.4", good as never)).not.toBeNull();
    // Views that find their agency are never counted.
    for (let i = 0; i < MISS_LIMIT_PER_MINUTE + 5; i++) await loadAgencyTrip(API, KEY, AA, "198.51.100.4", good as never);
    expect(good).toHaveBeenCalledTimes(MISS_LIMIT_PER_MINUTE + 6);
  });

  it("stops parallel unknown keys at the same number, and gives the slots of good views back", async () => {
    const unknown = vi.fn(async () => json({ detail: "form_not_found" }, 404));
    const keys = Array.from({ length: 200 }, (_, i) => String(i).padStart(22, "0"));
    await Promise.all(keys.map((key) => loadAgencyTrip(API, key, AA, VIEWER, unknown as never)));
    expect(unknown).toHaveBeenCalledTimes(MISS_LIMIT_PER_MINUTE);
    clearFormMemo();
    const good = vi.fn(async () => json(ANSWER));
    for (let round = 0; round < 3; round++) {
      await Promise.all(Array.from({ length: 15 }, () => loadAgencyTrip(API, KEY, AA, "198.51.100.4", good as never)));
    }
    expect(good).toHaveBeenCalledTimes(45);
  });

  it("asks for a bounded number of different tours a minute per visitor", async () => {
    const good = vi.fn(async () => json(ANSWER));
    const view = (i: number, viewer = VIEWER) => loadAgencyTrip(API, KEY, { ...AA, source_id: `INV-${i}` }, viewer, good as never);
    for (let i = 0; i < AGENCY_TOURS_PER_MINUTE; i++) expect(await view(i)).not.toBeNull();
    expect(await view(AGENCY_TOURS_PER_MINUTE)).toBeNull();
    expect(await view(0)).not.toBeNull(); // a tour already opened
    expect(await view(AGENCY_TOURS_PER_MINUTE, "198.51.100.4")).not.toBeNull(); // another visitor
    expect(good).toHaveBeenCalledTimes(AGENCY_TOURS_PER_MINUTE + 2);
  });
});

describe("the page", () => {
  beforeEach(() => {
    testConfig({ CIS_API_URL: CIS, CRM_API_ORIGIN: API });
  });
  afterEach(() => vi.unstubAllGlobals());

  function stub(tourText: () => Response, trip: () => Response = () => json(AA)) {
    const mock = vi.fn(async (url: string) => (new URL(String(url)).origin === CIS ? trip() : tourText()));
    vi.stubGlobal("fetch", mock);
    return mock;
  }
  const page = () => import("@/app/trip/[tourId]/page");
  const props = (id: string, search: Record<string, string> = { f: KEY }) => ({
    params: Promise.resolve({ tourId: id }),
    searchParams: Promise.resolve(search),
  });

  it("shows the agency's name, text and widget, noindex", async () => {
    stub(() => json(ANSWER));
    const { default: TripPage, generateMetadata } = await page();
    const html = renderToStaticMarkup(await TripPage(props(ID)));
    for (const shown of ["Lantern Travel", "Lantern highlands", "Lantern highlight", "Lantern day", `widget:${KEY}:${AA.source_id}`]) {
      expect(html).toContain(shown);
    }
    for (const gone of ["Platform", "Discreet Executive Adventure", "Adventure Asia"]) expect(html).not.toContain(gone);
    expect(html).toContain('data-testid="trip-ai-notice"');
    expect(html).toContain('data-ai-generated="true"');
    expect(html).toContain('data-ai-human-edited="true"');
    expect(await generateMetadata(props(ID))).toEqual({
      title: "Lantern search title",
      description: "Lantern summary.",
      robots: { index: false, follow: true },
    });
  });

  it("shows Adventure Asia's page with the widget without a text, for an unknown key and on a fault", async () => {
    for (const answer of [json({ agency_name: "Lantern Travel", text: null }), json({}, 404), json({}, 503)]) {
      stub(() => answer.clone());
      const { default: TripPage, generateMetadata } = await page();
      const html = renderToStaticMarkup(await TripPage(props(ID)));
      expect(html).toContain("Adventure Asia");
      expect(html).toContain("Discreet Executive Adventure");
      expect(html).toContain("Platform highlands");
      expect(html).toContain(`widget:${KEY}`);
      expect(html).not.toContain("Lantern");
      expect(html).not.toContain("data-ai-generated");
      expect((await generateMetadata(props(ID))).robots).toEqual({ index: true, follow: true });
    }
  });

  it("asks the CRM nothing for a link without a form key", async () => {
    const mock = stub(() => json(ANSWER));
    const { default: TripPage } = await page();
    expect(renderToStaticMarkup(await TripPage(props(ID, { p: "INV-7" })))).toContain("Platform highlands");
    expect(mock.mock.calls.every(([url]) => new URL(String(url)).origin === CIS)).toBe(true);
  });

  it("keeps f and p, and nothing else, in both redirects", async () => {
    stub(() => json(ANSWER), () => new Response(null, { status: 301, headers: { location: `/v1/trip/${NEW_ID}` } }));
    const { default: TripPage, generateMetadata } = await page();
    const search = { f: KEY, p: "INV-7", utm_source: "mail" };
    const digest = async (run: Promise<unknown>) => String(((await run.catch((e: unknown) => e)) as { digest?: string }).digest);
    expect(await digest(TripPage(props(ID, search)))).toContain(`/trip/${NEW_ID}?f=${KEY}&p=INV-7;308`);
    for (const run of [TripPage(props(ID.toUpperCase(), search)), generateMetadata(props(ID.toUpperCase(), search))]) {
      expect(await digest(run)).toContain(`/trip/${ID}?f=${KEY}&p=INV-7;308`);
    }
    expect(await digest(TripPage(props(ID, { utm_source: "mail" })))).toContain(`/trip/${NEW_ID};308`);
  });
});
