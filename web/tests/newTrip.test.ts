// @vitest-environment jsdom
// AA-1262 (S300 audit journey T4 "a client phoned"): the "New trip" drawer's model (lib/newTrip.ts) and the drawer in
// the browser: a caller's trip (open, type the name, tick the consent, Create) posts the trip and opens it; a known
// phone offers the existing client; without the consent it refuses to save (the box starts unticked); the choices of
// "how the client reached you" are the agency's own list (GET trip-sources); started from a profile it is for that
// client only. Invented names only.
import { readFileSync } from "node:fs";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/app/_kit";
import { MESSAGES } from "@/lib/i18n";
import { matchBff } from "@/lib/bff";
import {
  TRIP_DESTINATIONS,
  duplicateClientId,
  emptyNewTrip,
  newTripBody,
  newTripErrorKey,
  newTripProblem,
  tripSourceLabel,
  tripSourceOptions,
} from "@/lib/newTrip";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push }) }));
const send = vi.fn();
vi.mock("@/lib/bffClient", () => ({ bffSend: (...args: unknown[]) => send(...args) }));
const { NewTripDrawer } = await import("@/components/pipeline/NewTripDrawer");

const TRIP = "0b3c6a52-7f4e-4d7b-9a51-2c8e6f1d4a90";
const CLIENT = "5d1e8f20-3a4b-4c6d-8e9f-0a1b2c3d4e5f";
const DEFAULTS = path.resolve(__dirname, "../../api/app/platform_settings/compiled_defaults.json");
const SOURCES = {
  sources: [
    { code: "phone", channel: "phone", label: null },
    { code: "walk_in", channel: null, label: null },
    { code: "agent_created", channel: null, label: { en: "Other", vi: "Khác" } },
  ],
};

describe("the New trip model", () => {
  it("words the agency's choices: stored label first, then the lead-source wording of the code", () => {
    const options = tripSourceOptions({
      sources: [...SOURCES.sources, { code: "zalo", channel: "phone", label: { en: "Zalo chat" } }, { code: "Bad!" }, null],
    });
    expect(options.map((o) => o.code)).toEqual(["phone", "walk_in", "agent_created", "zalo"]);
    expect(options.map((o) => tripSourceLabel("en", o))).toEqual(["Phone call", "Walk-in", "Other", "Zalo chat"]);
    expect(options.map((o) => tripSourceLabel("vi", o))).toEqual(["Cuộc gọi", "Khách đến văn phòng", "Khác", "Zalo chat"]);
    expect(tripSourceLabel("en", { code: "trade_fair", channel: null, label: null })).toBe("Trade fair");
    expect(tripSourceOptions(undefined)).toEqual([]);
  });

  it("has a wording for every code of the seeded default (crm.intake.member_trip_sources)", () => {
    const defs = JSON.parse(readFileSync(DEFAULTS, "utf8")).definitions as { key: string; default_value: unknown }[];
    const seeded = defs.find((d) => d.key === "crm.intake.member_trip_sources");
    const options = tripSourceOptions({ sources: seeded?.default_value });
    expect(options.length).toBeGreaterThanOrEqual(5);
    for (const o of options) {
      for (const lang of ["en", "vi"] as const) {
        const words = tripSourceLabel(lang, o);
        expect(MESSAGES[lang][`source.${o.code}` as keyof typeof MESSAGES.en] || o.label?.[lang], `${lang} ${o.code}`).toBeTruthy();
        expect(words).not.toContain("_");
      }
    }
  });

  it("needs a client, a party size and the consent, which starts unticked", () => {
    const s = emptyNewTrip();
    expect(s.consent).toBe(false);
    expect(newTripProblem(s)).toBe("newTrip.problem.client");
    const named = { ...s, consent: true, client: { kind: "new" as const, name: "Mira Holt", email: "", phone: "" } };
    expect(newTripProblem(named)).toBeNull();
    expect(newTripProblem({ ...named, adults: "0" })).toBe("newTrip.problem.adults");
    expect(newTripProblem({ ...named, nights: "91" })).toBe("newTrip.problem.nights");
    expect(newTripProblem({ ...named, consent: false })).toBe("newTrip.problem.consent");
    expect(newTripProblem(emptyNewTrip({ travelerId: CLIENT, name: "Mira Holt" }))).toBe("newTrip.problem.consent");
    expect(newTripProblem({ ...emptyNewTrip({ travelerId: CLIENT, name: "Mira Holt" }), consent: true })).toBeNull();
  });

  it("builds the body without blank fields and with contact details for a new client only", () => {
    const body = newTripBody({
      ...emptyNewTrip(),
      source: "phone",
      consent: true,
      client: { kind: "new", name: "  Mira Holt ", email: "", phone: "+61 400 111 222" },
      destinations: ["nepal", "vietnam"],
      nights: "9",
      month: "2027-04",
      budget: "2000_3500",
      note: "  wants a short trek ",
    });
    expect(body).toEqual({
      source: "phone",
      contact_consent: true,
      adults: 1,
      destinations: ["vietnam", "nepal"],
      client: { display_name: "Mira Holt", phone: "+61 400 111 222" },
      nights: 9,
      month: "2027-04",
      budget_band: "2000_3500",
      note: "wants a short trek",
    });
    // No source picked (the agency's list did not load): left out, the API takes the agency's first.
    const existing = newTripBody(emptyNewTrip({ travelerId: CLIENT, name: "Mira Holt" }));
    expect(existing).toEqual({ contact_consent: false, adults: 1, destinations: [], traveler_id: CLIENT });
    expect(TRIP_DESTINATIONS).not.toContain("not_sure");
  });

  it("words each refusal and reads the duplicate's id", () => {
    expect(newTripErrorKey(409, "duplicate_traveler")).toBe("newTrip.error.duplicate");
    expect(newTripErrorKey(422, "consent_required")).toBe("newTrip.problem.consent");
    expect(newTripErrorKey(422, "invalid_dates")).toBe("newTrip.error.dates");
    expect(newTripErrorKey(422, "invalid_source")).toBe("newTrip.error.source");
    expect(newTripErrorKey(422, "invalid_phone")).toBe("newTrip.error.contact");
    expect(newTripErrorKey(404, "traveler_not_found")).toBe("newTrip.error.clientGone");
    expect(newTripErrorKey(403, "role_forbidden")).toBe("newTrip.error.forbidden");
    expect(newTripErrorKey(429, "rate_limited")).toBe("newTrip.error.busy");
    expect(newTripErrorKey(500, "error")).toBe("newTrip.error.save");
    expect(duplicateClientId({ detail: "duplicate_traveler", traveler_id: CLIENT })).toBe(CLIENT);
    expect(duplicateClientId({ traveler_id: "x" })).toBeNull();
    expect(duplicateClientId(undefined)).toBeNull();
  });

  it("goes through the BFF allow-list", () => {
    expect(matchBff("POST", "trips")).not.toBeNull();
    expect(matchBff("GET", "trip-sources")).not.toBeNull();
  });

  it("has every message in both languages", () => {
    const keys = Object.keys(MESSAGES.en).filter((k) => k.startsWith("newTrip."));
    expect(keys.length).toBeGreaterThan(20);
    for (const k of keys) expect(MESSAGES.vi[k as keyof typeof MESSAGES.vi], k).toBeTruthy();
  });
});

// ── the drawer in the browser ────────────────────────────────────────────────────────────────────────────────────
const roots: Root[] = [];
beforeEach(() => {
  push.mockReset();
  send.mockReset();
});
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
});

async function mount(props: Record<string, unknown> = {}): Promise<HTMLElement> {
  const el = document.createElement("div");
  document.body.appendChild(el);
  await act(async () => {
    const root = createRoot(el);
    roots.push(root);
    root.render(createElement(ToastProvider, null, createElement(NewTripDrawer, { lang: "en", ...props } as never)));
  });
  return el;
}

function q<T extends Element = HTMLElement>(id: string): T {
  const found = document.querySelector<T>(`[data-testid="${id}"]`);
  if (!found) throw new Error(`no ${id}`);
  return found;
}

async function click(target: Element) {
  await act(async () => {
    (target as HTMLElement).click();
  });
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit() {
  await act(async () => {
    q<HTMLFormElement>("new-trip-form").requestSubmit();
  });
}

/** The API behind the BFF: GET trip-sources answers the agency's choices (or `sources`); every other call takes the next
 *  answer in order. Returns the calls other than the choices read. */
function api(answers: unknown[], sources: unknown = { ok: true, data: SOURCES }): () => unknown[][] {
  const queue = [...answers];
  send.mockImplementation(async (method: string, pathArg: string) => (method === "GET" && pathArg === "trip-sources" ? sources : queue.shift()));
  return () => send.mock.calls.filter((c) => !(c[0] === "GET" && c[1] === "trip-sources"));
}

async function openDrawer() {
  await click(q("new-trip-open").querySelector("button")!);
}

describe("the New trip drawer", () => {
  it("keeps the prefilled address when the member looks at existing clients and comes back", async () => {
    api([]);
    await mount({ prefill: { email: "mira@guest.example" } });
    await openDrawer();
    const kind = (label: string) => [...q("new-trip-client-kind").querySelectorAll("button, input, label")].find((e) => e.textContent?.trim() === label)!;
    await click(kind(MESSAGES.en["newTrip.client.existing"]));
    expect(document.querySelector('[data-testid="new-trip-email"]')).toBeNull();
    await click(kind(MESSAGES.en["newTrip.client.new"]));
    expect(q<HTMLInputElement>("new-trip-email").value).toBe("mira@guest.example");
  });
  it("creates a caller's trip from the agency's first source and opens it", async () => {
    const calls = api([{ ok: true, data: { trip_id: TRIP, traveler_id: CLIENT, title: "Asia trip" } }]);
    await mount();
    await openDrawer();
    expect(send).toHaveBeenCalledWith("GET", "trip-sources");
    const chips = [...q("new-trip-source").querySelectorAll("button")].map((b) => b.textContent);
    expect(chips).toEqual(["Phone call", "Walk-in", "Other"]);
    await type(q<HTMLInputElement>("new-trip-name"), "Mira Holt");
    await type(q<HTMLInputElement>("new-trip-phone"), "+61 400 111 222");
    await click(q("new-trip-consent"));
    await click(q("new-trip-save"));
    expect(calls()).toHaveLength(1);
    const [method, pathArg, body] = calls()[0];
    expect([method, pathArg]).toEqual(["POST", "trips"]);
    expect(body).toMatchObject({ source: "phone", contact_consent: true, client: { display_name: "Mira Holt", phone: "+61 400 111 222" } });
    expect(push).toHaveBeenCalledWith(`/pipeline/${TRIP}`);
  });

  it("posts the source the member picked, and none when the agency's list cannot be read", async () => {
    const calls = api([{ ok: true, data: { trip_id: TRIP, traveler_id: CLIENT, title: "Asia trip" } }]);
    await mount({ client: { travelerId: CLIENT, name: "Mira Holt" } });
    await openDrawer();
    const other = [...q("new-trip-source").querySelectorAll("button")].find((b) => b.textContent === "Other");
    await click(other!);
    await click(q("new-trip-consent"));
    await submit();
    expect(calls()[0][2]).toMatchObject({ source: "agent_created", traveler_id: CLIENT });

    for (const r of roots.splice(0)) act(() => r.unmount());
    document.body.innerHTML = "";
    send.mockReset();
    const later = api([{ ok: true, data: { trip_id: TRIP, traveler_id: CLIENT, title: "Asia trip" } }], { ok: false, status: 503, detail: "error" });
    await mount({ client: { travelerId: CLIENT, name: "Mira Holt" } });
    await openDrawer();
    expect(document.querySelector('[data-testid="new-trip-source"]')).toBeNull();
    await click(q("new-trip-consent"));
    await submit();
    expect(later()[0][2]).not.toHaveProperty("source");
  });

  it("offers the existing client when the phone is already on file", async () => {
    const calls = api([
      { ok: false, status: 409, detail: "duplicate_traveler", body: { detail: "duplicate_traveler", traveler_id: CLIENT } },
      { ok: true, data: { trip_id: TRIP, traveler_id: CLIENT, title: "Nepal trip" } },
    ]);
    await mount();
    await openDrawer();
    await type(q<HTMLInputElement>("new-trip-name"), "Mira Holt");
    await type(q<HTMLInputElement>("new-trip-phone"), "+61 400 111 222");
    await click(q("new-trip-consent"));
    await submit();
    expect(q("new-trip-error").textContent).toContain(MESSAGES.en["newTrip.error.duplicate"]);
    await click(q("new-trip-use-existing"));
    expect(q("new-trip-client").textContent).toContain("Mira Holt");
    await submit();
    expect(calls()[1][2]).toMatchObject({ traveler_id: CLIENT });
    expect(calls()[1][2]).not.toHaveProperty("client");
  });

  it("refuses to save until the member records the consent (the box starts unticked)", async () => {
    const calls = api([]);
    await mount();
    await openDrawer();
    expect(q<HTMLInputElement>("new-trip-consent").checked).toBe(false);
    await type(q<HTMLInputElement>("new-trip-name"), "Mira Holt");
    await submit();
    expect(calls()).toHaveLength(0);
    expect(q("new-trip-error").textContent).toContain(MESSAGES.en["newTrip.problem.consent"]);
  });

  it("is for the profile's client when started from a client profile", async () => {
    const calls = api([{ ok: true, data: { trip_id: TRIP, traveler_id: CLIENT, title: "Asia trip" } }]);
    await mount({ client: { travelerId: CLIENT, name: "Mira Holt" } });
    await openDrawer();
    expect(document.querySelector('[data-testid="new-trip-name"]')).toBeNull();
    expect(q("new-trip-client").textContent).toContain("Mira Holt");
    await click(q("new-trip-consent"));
    await submit();
    expect(calls()[0][2]).toMatchObject({ traveler_id: CLIENT });
  });

  it("finds an existing client by search", async () => {
    const calls = api([
      { ok: true, data: { items: [{ traveler_id: CLIENT, display_name: "Mira Holt" }] } },
      { ok: true, data: { trip_id: TRIP, traveler_id: CLIENT, title: "Asia trip" } },
    ]);
    await mount();
    await openDrawer();
    const existing = [...q("new-trip-client-kind").querySelectorAll("button")].find((b) => b.textContent === MESSAGES.en["newTrip.client.existing"]);
    await click(existing!);
    await type(q<HTMLInputElement>("new-trip-search"), "Mira");
    await click(q("new-trip-find"));
    expect(calls()[0].slice(0, 3)).toEqual(["POST", "travelers/search", { q: "Mira" }]);
    expect(q("new-trip-client").textContent).toContain("Mira Holt");
    await click(q("new-trip-consent"));
    await submit();
    expect(calls()[1][2]).toMatchObject({ traveler_id: CLIENT });
  });
});
