// @vitest-environment jsdom
// AA-1262 (S300 audit journey T4 "a client phoned"): the "New trip" drawer's model (lib/newTrip.ts) and the drawer in
// the browser: two clicks for a caller (open, type the name, Create) post the trip and open it; a known phone offers
// the existing client; unticking the consent refuses to save; started from a profile it is for that client only.
// Invented names only.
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
  TRIP_SOURCES,
  duplicateClientId,
  emptyNewTrip,
  newTripBody,
  newTripErrorKey,
  newTripProblem,
} from "@/lib/newTrip";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push }) }));
const send = vi.fn();
vi.mock("@/lib/bffClient", () => ({ bffSend: (...args: unknown[]) => send(...args) }));
const { NewTripDrawer } = await import("@/components/pipeline/NewTripDrawer");

const TRIP = "0b3c6a52-7f4e-4d7b-9a51-2c8e6f1d4a90";
const CLIENT = "5d1e8f20-3a4b-4c6d-8e9f-0a1b2c3d4e5f";
const API = path.resolve(__dirname, "../../api/app");

function pythonKeys(file: string, name: string): string[] {
  const source = readFileSync(path.join(API, file), "utf8");
  const start = source.search(new RegExp(`^${name}\\b[^=\\n]*=`, "m"));
  expect(start).toBeGreaterThanOrEqual(0);
  const body = source.slice(start, source.indexOf("\n}", start));
  return [...body.matchAll(/^\s+"([a-z_]+)":/gm)].map((m) => m[1]);
}

describe("the New trip model", () => {
  it("offers exactly the sources the API accepts", () => {
    expect([...TRIP_SOURCES].sort()).toEqual(pythonKeys("intake/member_trip.py", "SOURCES").sort());
  });

  it("needs a client, a party size and the consent", () => {
    const s = emptyNewTrip();
    expect(newTripProblem(s)).toBe("newTrip.problem.client");
    expect(newTripProblem({ ...s, client: { kind: "new", name: "Mira Holt", email: "", phone: "" } })).toBeNull();
    const named = { ...s, client: { kind: "new" as const, name: "Mira Holt", email: "", phone: "" } };
    expect(newTripProblem({ ...named, adults: "0" })).toBe("newTrip.problem.adults");
    expect(newTripProblem({ ...named, nights: "91" })).toBe("newTrip.problem.nights");
    expect(newTripProblem({ ...named, consent: false })).toBe("newTrip.problem.consent");
    expect(newTripProblem(emptyNewTrip({ travelerId: CLIENT, name: "Mira Holt" }))).toBeNull();
  });

  it("builds the body without blank fields and with contact details for a new client only", () => {
    const body = newTripBody({
      ...emptyNewTrip(),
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
    const existing = newTripBody(emptyNewTrip({ travelerId: CLIENT, name: "Mira Holt" }));
    expect(existing).toEqual({ source: "phone", contact_consent: true, adults: 1, destinations: [], traveler_id: CLIENT });
    expect(TRIP_DESTINATIONS).not.toContain("not_sure");
  });

  it("words each refusal and reads the duplicate's id", () => {
    expect(newTripErrorKey(409, "duplicate_traveler")).toBe("newTrip.error.duplicate");
    expect(newTripErrorKey(422, "consent_required")).toBe("newTrip.problem.consent");
    expect(newTripErrorKey(422, "invalid_dates")).toBe("newTrip.error.dates");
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

describe("the New trip drawer", () => {
  it("creates a caller's trip in two clicks and opens it", async () => {
    send.mockResolvedValue({ ok: true, data: { trip_id: TRIP, traveler_id: CLIENT, title: "Asia trip" } });
    await mount();
    await click(q("new-trip-open").querySelector("button")!);
    await type(q<HTMLInputElement>("new-trip-name"), "Mira Holt");
    await type(q<HTMLInputElement>("new-trip-phone"), "+61 400 111 222");
    await click(q("new-trip-save"));
    expect(send).toHaveBeenCalledTimes(1);
    const [method, pathArg, body] = send.mock.calls[0];
    expect([method, pathArg]).toEqual(["POST", "trips"]);
    expect(body).toMatchObject({ source: "phone", contact_consent: true, client: { display_name: "Mira Holt", phone: "+61 400 111 222" } });
    expect(push).toHaveBeenCalledWith(`/pipeline/${TRIP}`);
  });

  it("offers the existing client when the phone is already on file", async () => {
    send
      .mockResolvedValueOnce({ ok: false, status: 409, detail: "duplicate_traveler", body: { detail: "duplicate_traveler", traveler_id: CLIENT } })
      .mockResolvedValueOnce({ ok: true, data: { trip_id: TRIP, traveler_id: CLIENT, title: "Nepal trip" } });
    await mount();
    await click(q("new-trip-open").querySelector("button")!);
    await type(q<HTMLInputElement>("new-trip-name"), "Mira Holt");
    await type(q<HTMLInputElement>("new-trip-phone"), "+61 400 111 222");
    await submit();
    expect(q("new-trip-error").textContent).toContain(MESSAGES.en["newTrip.error.duplicate"]);
    await click(q("new-trip-use-existing"));
    expect(q("new-trip-client").textContent).toContain("Mira Holt");
    await submit();
    expect(send.mock.calls[1][2]).toMatchObject({ traveler_id: CLIENT });
    expect(send.mock.calls[1][2]).not.toHaveProperty("client");
  });

  it("refuses to save without the recorded consent", async () => {
    await mount();
    await click(q("new-trip-open").querySelector("button")!);
    await type(q<HTMLInputElement>("new-trip-name"), "Mira Holt");
    await click(q("new-trip-consent"));
    await submit();
    expect(send).not.toHaveBeenCalled();
    expect(q("new-trip-error").textContent).toContain(MESSAGES.en["newTrip.problem.consent"]);
  });

  it("is for the profile's client when started from a client profile", async () => {
    send.mockResolvedValue({ ok: true, data: { trip_id: TRIP, traveler_id: CLIENT, title: "Asia trip" } });
    await mount({ client: { travelerId: CLIENT, name: "Mira Holt" } });
    await click(q("new-trip-open").querySelector("button")!);
    expect(document.querySelector('[data-testid="new-trip-name"]')).toBeNull();
    expect(q("new-trip-client").textContent).toContain("Mira Holt");
    await submit();
    expect(send.mock.calls[0][2]).toMatchObject({ traveler_id: CLIENT });
  });

  it("finds an existing client by search", async () => {
    send
      .mockResolvedValueOnce({ ok: true, data: { items: [{ traveler_id: CLIENT, display_name: "Mira Holt" }] } })
      .mockResolvedValueOnce({ ok: true, data: { trip_id: TRIP, traveler_id: CLIENT, title: "Asia trip" } });
    await mount();
    await click(q("new-trip-open").querySelector("button")!);
    const existing = [...q("new-trip-client-kind").querySelectorAll("button")].find((b) => b.textContent === MESSAGES.en["newTrip.client.existing"]);
    await click(existing!);
    await type(q<HTMLInputElement>("new-trip-search"), "Mira");
    await click(q("new-trip-find"));
    expect(send.mock.calls[0].slice(0, 3)).toEqual(["POST", "travelers/search", { q: "Mira" }]);
    expect(q("new-trip-client").textContent).toContain("Mira Holt");
    await submit();
    expect(send.mock.calls[1][2]).toMatchObject({ traveler_id: CLIENT });
  });
});
