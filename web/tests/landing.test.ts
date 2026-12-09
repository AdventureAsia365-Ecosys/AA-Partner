// AA-1261 (S309 decision D1, option A "one entry for agencies"): the landing rule (lib/landing.ts), the remembered
// place (lib/lastPlace.ts), the one entry /start, the shared chooser's POST /auth/agency, the proxy writing the
// remembered place, and the studio's "Switch agency" answer. Invented agencies and people only.
import { readdirSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as appsGet } from "@/app/api/studio/apps/route";
import { GET as agencyGet, POST as agencyPost } from "@/app/auth/agency/route";
import { GET as startGet } from "@/app/start/route";
import {
  areaOfPath, areasOf, canSwitch, choices, CRM_SEGMENTS, decideLanding, mergeAgencies, targetIn, workPage, WORK_PAGE,
  type AgencyEntry,
} from "@/lib/landing";
import { lastPlaceCookie, lastPlaceCookieName, readLastPlace, rememberPlace } from "@/lib/lastPlace";
import { readSession, sessionCookie } from "@/lib/session";
import { STUDIO_COOKIES } from "@/lib/studioCookies";
import { agencyCount, resetStudioAccessMemo } from "@/lib/studioAccess";
import { gate, proxy, rememberCrm } from "@/proxy";
import { cookieHeader, fakeAccessToken, testConfig } from "./helpers";

const ORIGIN = "https://partner.example.test";
const CIS = "https://cis.example.test";
const PEONY = "1a2b3c4d-0000-4000-8000-000000000001"; // CRM + studio
const QUILL = "1a2b3c4d-0000-4000-8000-000000000002"; // studio only
const ROWAN = "1a2b3c4d-0000-4000-8000-000000000003"; // CRM only
const SLATE = "1a2b3c4d-0000-4000-8000-000000000004"; // CRM, locked
const PERSON = { iss: "i", sub: "sub-1" };

let cfg = testConfig({ CIS_API_URL: CIS });
beforeEach(() => {
  cfg = testConfig({ CIS_API_URL: CIS });
  resetStudioAccessMemo();
});
afterEach(() => vi.unstubAllGlobals());

const crm = (tenant_id: string, display_name: string, member_role = "owner", tenant_status = "active") => ({
  tenant_id, display_name, member_role, tenant_status, member_id: `m-${display_name}`, default_locale: "en-AU",
});
const studio = (tenant_id: string, tenant_name: string, content_studio_role = "owner") => ({
  tenant_id, tenant_name, content_studio_role, membership_id: `s-${tenant_name}`,
});
const entry = (e: Partial<AgencyEntry> & { tenantId: string }): AgencyEntry => ({
  name: e.tenantId, crmRole: null, crmStatus: null, studioRole: null, ...e,
});

describe("the agency list (mergeAgencies)", () => {
  it("lists each agency once with what the person holds there, sorted by name", () => {
    const list = mergeAgencies(
      [crm(ROWAN, "Rowan Trails", "agent"), crm(PEONY, "Peony Journeys")],
      [studio(PEONY, "Peony Journeys", "editor"), studio(QUILL, "Quill Coast Travel", "viewer")],
    );
    expect(list.map((a) => [a.name, a.crmRole, a.studioRole])).toEqual([
      ["Peony Journeys", "owner", "editor"],
      ["Quill Coast Travel", null, "viewer"],
      ["Rowan Trails", "agent", null],
    ]);
    expect(mergeAgencies([crm(ROWAN, "Rowan Trails")], null).map((a) => a.tenantId)).toEqual([ROWAN]); // CIS unknown
  });

  it("a locked CRM agency is not open; its studio still is", () => {
    expect(areasOf(entry({ tenantId: SLATE, crmRole: "owner", crmStatus: "locked" }))).toEqual([]);
    expect(areasOf(entry({ tenantId: SLATE, crmRole: "owner", crmStatus: "locked", studioRole: "owner" }))).toEqual(["studio"]);
  });
});

describe("the landing rule (decideLanding)", () => {
  const peony = entry({ tenantId: PEONY, crmRole: "owner", crmStatus: "active", studioRole: "owner" });
  const quill = entry({ tenantId: QUILL, studioRole: "editor" });
  const rowan = entry({ tenantId: ROWAN, crmRole: "agent", crmStatus: "active" });
  const rowan2 = entry({ tenantId: SLATE, crmRole: "assistant", crmStatus: "active" });

  it("a CRM member without studio rights lands on the CRM home, never a studio page", () => {
    expect(decideLanding({ agencies: [rowan], last: null })).toMatchObject({ kind: "open", area: "crm", path: "/home" });
    // even a remembered studio place or a studio deep link: there is no studio for them
    expect(decideLanding({ agencies: [rowan], last: { tenantId: ROWAN, area: "studio" } })).toMatchObject({ area: "crm", path: "/home" });
    expect(decideLanding({ agencies: [rowan], last: null, next: "/portal/brand" })).toMatchObject({ area: "crm", path: "/home" });
  });

  it("a studio-only person lands on the studio dashboard", () => {
    expect(decideLanding({ agencies: [quill], last: null })).toMatchObject({ kind: "open", area: "studio", path: "/portal/dashboard" });
  });

  it("the owner of an agency with both lands on the CRM home, or where they last worked", () => {
    expect(decideLanding({ agencies: [peony], last: null })).toMatchObject({ area: "crm", path: "/home" });
    expect(decideLanding({ agencies: [peony], last: { tenantId: PEONY, area: "studio" } })).toMatchObject({ area: "studio", path: "/portal/dashboard" });
  });

  it("an owner with their CRM agency and another agency's studio lands on their CRM with no chooser (T1)", () => {
    expect(decideLanding({ agencies: [peony, quill], last: null })).toMatchObject({ kind: "open", entry: peony, path: "/home" });
    // the remembered place wins: the other agency's studio
    expect(decideLanding({ agencies: [peony, quill], last: { tenantId: QUILL, area: "studio" } })).toMatchObject({ entry: quill, path: "/portal/dashboard" });
  });

  it("two CRM agencies: the chooser once, then the remembered one", () => {
    expect(decideLanding({ agencies: [rowan, rowan2], last: null })).toEqual({ kind: "choose" });
    expect(decideLanding({ agencies: [rowan, rowan2], last: { tenantId: SLATE, area: "crm" } })).toMatchObject({ entry: rowan2 });
    // a remembered agency the person left is ignored
    expect(decideLanding({ agencies: [rowan, rowan2], last: { tenantId: QUILL, area: "studio" } })).toEqual({ kind: "choose" });
  });

  it("deep links keep working: a studio page asks for the agency once when several have a studio", () => {
    const quill2 = entry({ tenantId: SLATE, studioRole: "owner" });
    expect(decideLanding({ agencies: [peony, quill, quill2], last: null, next: "/portal/content?piece=x" })).toEqual({ kind: "choose" });
    expect(decideLanding({ agencies: [peony, rowan], last: null, next: "/portal/content?piece=x" })).toMatchObject({
      entry: peony, area: "studio", path: "/portal/content?piece=x",
    });
    expect(decideLanding({ agencies: [peony], last: null, next: "/pipeline" })).toMatchObject({ area: "crm", path: "/pipeline" });
  });

  it("no agency: the no-agency state, or the studio's unavailable page when CIS could not answer", () => {
    expect(decideLanding({ agencies: [], last: null })).toEqual({ kind: "none", studioUnknown: false });
    expect(decideLanding({ agencies: [], last: null, studioUnknown: true })).toEqual({ kind: "none", studioUnknown: true });
    const locked = entry({ tenantId: SLATE, crmRole: "owner", crmStatus: "locked" });
    expect(decideLanding({ agencies: [locked], last: null })).toEqual({ kind: "none", studioUnknown: false });
  });

  it("the work page per role is one table, with the area home for an unknown role", () => {
    for (const role of ["owner", "agent", "assistant"]) expect(WORK_PAGE.crm[role]).toBe("/home");
    for (const role of ["owner", "editor", "viewer"]) expect(WORK_PAGE.studio[role]).toBe("/portal/dashboard");
    expect(workPage(entry({ tenantId: QUILL, studioRole: "future_role" }), "studio")).toBe("/portal/dashboard");
    expect(targetIn(rowan, "/join/accept", null)).toEqual({ area: "crm", path: "/join/accept" });
  });

  it("the chooser narrows to the asked page's area; the switcher shows from two openable agencies", () => {
    expect(choices([peony, quill, rowan], "/portal/brand").map((a) => a.tenantId)).toEqual([PEONY, QUILL]);
    expect(choices([peony, quill, rowan], "/clients").map((a) => a.tenantId)).toEqual([PEONY, ROWAN]);
    expect(canSwitch([peony])).toBe(false);
    expect(canSwitch([peony, quill])).toBe(true);
    expect(agencyCount([PEONY], [PEONY])).toBe(1);
    expect(agencyCount([PEONY], [QUILL])).toBe(2);
    expect(agencyCount([PEONY], null)).toBe(1);
  });

  it("areas of paths: studio pages, CRM pages (in step with the app/(crm) folders), neither", () => {
    expect(areaOfPath("/portal/dashboard")).toBe("studio");
    expect(areaOfPath("/home")).toBe("crm");
    expect(areaOfPath("/clients/abc")).toBe("crm");
    for (const p of ["/", "/start", "/select-agency", "/portal-access/none", "/legal/partner-terms", "/join/accept", "/staff/x"]) {
      expect(areaOfPath(p), p).toBeNull();
    }
    const folders = readdirSync(path.resolve(__dirname, "..", "app", "(crm)"), { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith("[") && d.name !== "legal")
      .map((d) => d.name)
      .sort();
    expect([...CRM_SEGMENTS].sort()).toEqual(folders);
  });
});

describe("the remembered place (lib/lastPlace.ts)", () => {
  const jar = (spec?: { name: string; value: string }) => ({ get: (n: string) => (spec && n === spec.name ? { value: spec.value } : undefined) });

  it("round-trips for the same person only, and survives nothing tampered", () => {
    const c = lastPlaceCookie(cfg, PERSON, { tenantId: PEONY, area: "studio" });
    expect(c).toMatchObject({ name: "__Host-aa_last_place", httpOnly: true, secure: true, sameSite: "lax", path: "/" });
    expect(readLastPlace(cfg, jar(c), PERSON)).toEqual({ tenantId: PEONY, area: "studio" });
    expect(readLastPlace(cfg, jar(c), { iss: "i", sub: "someone-else" })).toBeNull();
    expect(readLastPlace(cfg, jar({ name: c.name, value: `${c.value.slice(0, -2)}xx` }), PERSON)).toBeNull();
    expect(readLastPlace(cfg, jar(), PERSON)).toBeNull();
    expect(lastPlaceCookieName({ secureCookies: false })).toBe("aa_last_place");
  });

  it("is written again only when the place changes", () => {
    const c = lastPlaceCookie(cfg, PERSON, { tenantId: PEONY, area: "crm" });
    expect(rememberPlace(cfg, jar(c), PERSON, { tenantId: PEONY, area: "crm" })).toBeNull();
    expect(rememberPlace(cfg, jar(c), PERSON, { tenantId: PEONY, area: "studio" })).not.toBeNull();
    expect(rememberPlace(cfg, jar(c), { iss: "i", sub: "sub-2" }, { tenantId: PEONY, area: "crm" })).not.toBeNull();
  });
});

// ── the route handlers, with a fake CRM API and a fake CIS ─────────────────────────────────────────────────────────

function signedIn(tid: string | null = null, si?: 1, extra = ""): string {
  const now = Math.floor(Date.now() / 1000);
  const s = sessionCookie(cfg, { at: fakeAccessToken(), atExp: now + 1200, iss: "i", sub: "sub-1", cid: "c", tid, si });
  return `${s.name}=${s.value}${extra ? `; ${extra}` : ""}`;
}

function request(p: string, init: { method?: string; cookie?: string; origin?: string; body?: BodyInit } = {}) {
  const headers = new Headers({ host: "partner.example.test" });
  if (init.cookie) headers.set("cookie", init.cookie);
  if (init.origin) headers.set("origin", init.origin);
  return new NextRequest(`${ORIGIN}${p}`, { method: init.method ?? "GET", headers, body: init.body });
}

function jarOf(cookie: string) {
  const map = new Map(cookie.split("; ").map((p) => [p.slice(0, p.indexOf("=")), { value: p.slice(p.indexOf("=") + 1) }]));
  return { get: (n: string) => map.get(n) };
}

/** The CRM API (memberships, the sign-in audit) and CIS (studio memberships) of one person. */
function backends(crmList: unknown[], studios: unknown[] | null) {
  return vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.endsWith("/crm/v1/memberships")) return Response.json({ memberships: crmList });
    if (url.endsWith("/crm/v1/audit/sign-in")) return Response.json({ recorded: true });
    if (url.endsWith("/auth/tenant-memberships")) {
      return studios === null ? Response.json({ detail: "unavailable" }, { status: 503 }) : Response.json({ memberships: studios });
    }
    return Response.json({ detail: "not_found" }, { status: 404 });
  });
}

const signIns = (f: ReturnType<typeof backends>) => f.mock.calls.filter(([u]) => String(u).endsWith("/crm/v1/audit/sign-in"));

describe("GET /start (the one entry)", () => {
  it("a CRM member without studio rights goes straight to the CRM home, the agency picked, the sign-in recorded once", async () => {
    const api = backends([crm(ROWAN, "Rowan Trails", "agent")], []);
    vi.stubGlobal("fetch", api);
    const res = await startGet(request("/start", { cookie: signedIn(null, 1) }));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/home`);
    const jar = jarOf(cookieHeader(res));
    expect(readSession(cfg, jar)?.tid).toBe(ROWAN);
    expect(readLastPlace(cfg, jar, PERSON)).toEqual({ tenantId: ROWAN, area: "crm" });
    expect(signIns(api).length).toBe(1);
    // a later GET without the one-shot flag records nothing
    await startGet(request("/start", { cookie: signedIn(ROWAN) }));
    expect(signIns(api).length).toBe(1);
  });

  it("the owner of one CRM agency and a second studio lands on the CRM home (no chooser)", async () => {
    vi.stubGlobal("fetch", backends([crm(PEONY, "Peony Journeys")], [studio(PEONY, "Peony Journeys"), studio(QUILL, "Quill Coast Travel")]));
    const res = await startGet(request("/start", { cookie: signedIn(null, 1) }));
    expect(res.headers.get("location")).toBe(`${ORIGIN}/home`);
    expect(readSession(cfg, jarOf(cookieHeader(res)))?.tid).toBe(PEONY);
  });

  it("a studio-only person lands on the studio, the CRM session left without an agency", async () => {
    vi.stubGlobal("fetch", backends([], [studio(QUILL, "Quill Coast Travel", "editor")]));
    const res = await startGet(request("/start", { cookie: signedIn(null, 1) }));
    expect(res.headers.get("location")).toBe(`${ORIGIN}/portal/dashboard`);
    const jar = jarOf(cookieHeader(res));
    expect(readSession(cfg, jar)).toBeNull(); // no new session cookie
    expect(readLastPlace(cfg, jar, PERSON)).toEqual({ tenantId: QUILL, area: "studio" });
  });

  it("stale studio cookies of another agency are cleared so the studio follows the agency opened", async () => {
    vi.stubGlobal("fetch", backends([crm(PEONY, "Peony Journeys")], [studio(PEONY, "Peony Journeys")]));
    const res = await startGet(request("/start", { cookie: signedIn(null, 1, `cis_tenant_token=t; cis_tenant_id=${QUILL}`) }));
    const cleared = res.headers.getSetCookie().filter((c) => /Max-Age=0/i.test(c)).map((c) => c.split("=")[0]);
    expect(cleared.sort()).toEqual([...STUDIO_COOKIES].sort());
  });

  it("several CRM agencies: the shared chooser once; a deep link is kept", async () => {
    vi.stubGlobal("fetch", backends([crm(ROWAN, "Rowan Trails", "agent"), crm(PEONY, "Peony Journeys")], []));
    expect((await startGet(request("/start", { cookie: signedIn() }))).headers.get("location")).toBe(`${ORIGIN}/select-agency?manual=1`);
    const deep = await startGet(request("/start?next=%2Fpipeline", { cookie: signedIn() }));
    expect(deep.headers.get("location")).toBe(`${ORIGIN}/select-agency?manual=1&next=%2Fpipeline`);
    // remembered: no chooser
    const known = lastPlaceCookie(cfg, PERSON, { tenantId: PEONY, area: "crm" });
    const back = await startGet(request("/start", { cookie: signedIn(null, undefined, `${known.name}=${known.value}`) }));
    expect(back.headers.get("location")).toBe(`${ORIGIN}/home`);
    expect(readSession(cfg, jarOf(cookieHeader(back)))?.tid).toBe(PEONY);
  });

  it("no agency at all: the no-agency state; CIS down and nothing in the CRM: the studio's unavailable page", async () => {
    vi.stubGlobal("fetch", backends([], []));
    expect((await startGet(request("/start", { cookie: signedIn() }))).headers.get("location")).toBe(`${ORIGIN}/select-agency?manual=1`);
    vi.stubGlobal("fetch", backends([], null));
    expect((await startGet(request("/start", { cookie: signedIn() }))).headers.get("location")).toBe(
      `${ORIGIN}/portal-access/none?reason=unavailable`,
    );
  });

  it("CIS down: a CRM member still lands on the CRM", async () => {
    vi.stubGlobal("fetch", backends([crm(ROWAN, "Rowan Trails", "agent")], null));
    expect((await startGet(request("/start", { cookie: signedIn() }))).headers.get("location")).toBe(`${ORIGIN}/home`);
  });

  it("no valid session: the refresh, back to /start", async () => {
    const res = await startGet(request("/start"));
    expect(res.headers.get("location")).toBe(`${ORIGIN}/auth/refresh?next=%2Fstart`);
  });
});

describe("the shared chooser's POST /auth/agency", () => {
  const form = (tenant: string, next = "") => {
    const f = new FormData();
    f.set("tenant_id", tenant);
    f.set("next", next);
    return f;
  };

  it("a studio-only agency opens the studio (the CRM agency left as it was), remembered", async () => {
    vi.stubGlobal("fetch", backends([crm(PEONY, "Peony Journeys")], [studio(PEONY, "Peony Journeys"), studio(QUILL, "Quill Coast Travel")]));
    const res = await agencyPost(request("/auth/agency", { method: "POST", cookie: signedIn(PEONY), origin: ORIGIN, body: form(QUILL) }));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/portal/dashboard`);
    const jar = jarOf(cookieHeader(res));
    expect(readSession(cfg, jar)).toBeNull();
    expect(readLastPlace(cfg, jar, PERSON)).toEqual({ tenantId: QUILL, area: "studio" });
  });

  it("a CRM agency with a studio deep link opens the studio page asked for and sets the CRM agency too", async () => {
    const api = backends([crm(PEONY, "Peony Journeys")], [studio(PEONY, "Peony Journeys")]);
    vi.stubGlobal("fetch", api);
    const res = await agencyPost(request("/auth/agency", { method: "POST", cookie: signedIn(null), origin: ORIGIN, body: form(PEONY, "/portal/brand") }));
    expect(res.headers.get("location")).toBe(`${ORIGIN}/portal/brand`);
    expect(readSession(cfg, jarOf(cookieHeader(res)))?.tid).toBe(PEONY);
    expect(signIns(api).length).toBe(1); // a chooser pick always records
  });

  it("an agency the person cannot open, and a cross-site post, are refused", async () => {
    vi.stubGlobal("fetch", backends([crm(SLATE, "Slate Isles", "owner", "locked")], []));
    for (const tenant of [SLATE, ROWAN]) {
      const no = await agencyPost(request("/auth/agency", { method: "POST", cookie: signedIn(null), origin: ORIGIN, body: form(tenant) }));
      expect(no.headers.get("location")).toContain("/select-agency");
      expect(no.headers.getSetCookie().length).toBe(0);
    }
    const cross = await agencyPost(request("/auth/agency", { method: "POST", cookie: signedIn(null), origin: "https://evil.example.test", body: form(SLATE) }));
    expect(cross.status).toBe(403);
  });

  it("GET (the CRM's own pick) takes the remembered agency among several instead of the chooser", async () => {
    vi.stubGlobal("fetch", backends([crm(ROWAN, "Rowan Trails", "agent"), crm(PEONY, "Peony Journeys")], []));
    const ask = await agencyGet(request("/auth/agency?next=/clients", { cookie: signedIn(null) }));
    expect(ask.headers.get("location")).toBe(`${ORIGIN}/select-agency?next=%2Fclients&manual=1`);
    const known = lastPlaceCookie(cfg, PERSON, { tenantId: ROWAN, area: "studio" });
    const pick = await agencyGet(request("/auth/agency?next=/clients", { cookie: signedIn(null, undefined, `${known.name}=${known.value}`) }));
    expect(pick.headers.get("location")).toBe(`${ORIGIN}/clients`);
    expect(readSession(cfg, jarOf(cookieHeader(pick)))?.tid).toBe(ROWAN);
    // or the agency the studio has open
    const fromStudio = await agencyGet(request("/auth/agency?next=/clients", { cookie: signedIn(null, undefined, `cis_tenant_id=${PEONY}`) }));
    expect(readSession(cfg, jarOf(cookieHeader(fromStudio)))?.tid).toBe(PEONY);
  });
});

describe("the proxy remembers the place a page is served for", () => {
  it("a CRM page with the session's agency writes it once; other pages and other hosts write nothing", () => {
    const res = gate(request("/clients", { cookie: signedIn(PEONY) }));
    rememberCrm(request("/clients", { cookie: signedIn(PEONY) }), res);
    expect(res.headers.getSetCookie().map((c) => c.split("=")[0])).toEqual(["__Host-aa_last_place"]);
    const known = lastPlaceCookie(cfg, PERSON, { tenantId: PEONY, area: "crm" });
    const again = gate(request("/clients", { cookie: signedIn(PEONY, undefined, `${known.name}=${known.value}`) }));
    rememberCrm(request("/clients", { cookie: signedIn(PEONY, undefined, `${known.name}=${known.value}`) }), again);
    expect(again.headers.getSetCookie()).toEqual([]);
    for (const p of ["/select-agency", "/join/accept", "/settings"]) {
      const r = gate(request(p, { cookie: signedIn(null) }));
      rememberCrm(request(p, { cookie: signedIn(null) }), r);
      expect(r.headers.getSetCookie(), p).toEqual([]);
    }
  });

  it("proxy() wires it for a served CRM page", async () => {
    const res = await proxy(request("/pipeline", { cookie: signedIn(PEONY) }));
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.headers.getSetCookie().some((c) => c.startsWith("__Host-aa_last_place="))).toBe(true);
  });
});

describe("GET /api/studio/apps switch_agency", () => {
  it("true when the CRM agencies and the studios together are more than one", async () => {
    const answer = async (crmList: unknown[], studios: unknown[]) => {
      resetStudioAccessMemo();
      vi.stubGlobal("fetch", backends(crmList, studios));
      return (await (await appsGet(request("/api/studio/apps", { cookie: signedIn(PEONY, undefined, `cis_tenant_id=${PEONY}`) }))).json()) as {
        switch_agency: boolean;
      };
    };
    expect((await answer([crm(PEONY, "Peony Journeys")], [studio(PEONY, "Peony Journeys")])).switch_agency).toBe(false);
    expect((await answer([crm(PEONY, "Peony Journeys")], [studio(PEONY, "Peony Journeys"), studio(QUILL, "Quill Coast Travel")])).switch_agency).toBe(true);
    const out = await appsGet(request("/api/studio/apps"));
    expect(await out.json()).toMatchObject({ switch_agency: false });
  });
});
