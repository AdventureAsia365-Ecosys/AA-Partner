// AA-1453: after a CRM-first sign-in (the studio never opened in this browser) the studio BFF makes the same studio
// session the studio page gate makes: it asks CIS for the agency the person works in (remembered place, else the CRM
// session's agency), not for "no agency" (CIS 409 choose_tenant for a person with several studios -> 401 on
// /api/tenant/me and "Content studio · did not answer" on the CRM Home). A person without a studio seat gets no
// studio session. Fake names, ids and hosts only.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as appsGet } from "@/app/api/studio/apps/route";
import { GET as tenantMeGet } from "@/app/api/tenant/me/route";
import { lastPlaceCookie } from "@/lib/lastPlace";
import { openAgency } from "@/lib/openAgency";
import { readSession, sessionCookie } from "@/lib/session";
import { requireStudio } from "@/lib/studio/auth-server";
import { crmPageRead, exchangeChosen, studioChoice } from "@/lib/studio/studioChoice";
import { partnerRef } from "@/lib/studio/studioSession";
import { studioChoice as proxyStudioChoice, studioGate } from "@/proxy";
import { cookieHeader, fakeAccessToken, testConfig } from "../helpers";

const ORIGIN = "https://partner.example.test";
const CIS = "https://cis.example.test";
const AGENCY = "7d2e9c3a-4f5b-4a8c-9d0e-3f4a5b6c7d8e"; // the CRM session's agency
const SECOND = "8e3f0d4b-5a6c-4b9d-8e1f-4a5b6c7d8e9f"; // another studio of the same person

let cfg = testConfig({ CIS_API_URL: CIS });
beforeEach(() => {
  cfg = testConfig({ CIS_API_URL: CIS });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function studioToken(sub: string): string {
  const b = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b({ alg: "HS256" })}.${b({ sub, amr: "partner", csr: "owner", exp: Math.floor(Date.now() / 1000) + 900 })}.sig`;
}

function session(tid: string | null = AGENCY): string {
  const now = Math.floor(Date.now() / 1000);
  const c = sessionCookie(cfg, { at: fakeAccessToken({ sub: "sub-9" }), atExp: now + 1200, iss: "i", sub: "sub-9", cid: "c", tid });
  return `${c.name}=${c.value}`;
}

function req(path: string, cookie: string, init: { method?: string; referer?: string } = {}) {
  const headers = new Headers({ host: "partner.example.test", cookie });
  if (init.referer) headers.set("referer", init.referer);
  return new NextRequest(`${ORIGIN}${path}`, { method: init.method ?? "GET", headers });
}

/** A studio BFF read made by a CRM page (the Home's Today card, the CRM shell's /api/studio/apps): Referer /home. */
function crmReq(path: string, cookie: string) {
  return req(path, cookie, { referer: `${ORIGIN}/home` });
}

/** A fake CIS for a person whose studios are `studios`: the exchange with no agency answers 409 choose_tenant when
 *  there are several (403 no_membership with none), with an agency 200 for a studio of theirs, else 403
 *  tenant_not_member. Records every exchange's tenant_id. */
function cisFor(studios: string[], addOns: { product: string; state: string }[] = []) {
  const asked: (string | null)[] = [];
  const tokens = new Map<string, string>();
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/auth/tenant-session")) {
      const tid = (JSON.parse(String(init?.body)) as { tenant_id: string | null }).tenant_id;
      asked.push(tid);
      const pick = tid ?? (studios.length === 1 ? studios[0] : null);
      if (tid === null && studios.length === 0) return Response.json({ detail: "no_membership" }, { status: 403 });
      if (tid === null && studios.length > 1) return Response.json({ detail: "choose_tenant" }, { status: 409 });
      if (!pick || !studios.includes(pick)) return Response.json({ detail: "tenant_not_member" }, { status: 403 });
      const token = studioToken(`member-of-${pick}`);
      tokens.set(token, pick);
      return Response.json({ token, tenant_id: pick, tenant_name: "Lantern Bay Travel", plan_tier: "growth", content_studio_role: "owner", expires_in: 900 });
    }
    if (url.endsWith("/auth/verify-tenant")) {
      const token = (JSON.parse(String(init?.body)) as { token: string }).token;
      const tid = tokens.get(token);
      return tid ? Response.json({ tenant_id: tid, name: "Lantern Bay Travel", plan_tier: "growth" }) : Response.json({}, { status: 401 });
    }
    if (url.endsWith("/v1/account/add-ons")) return Response.json({ in_service: true, add_ons: addOns });
    if (url.endsWith("/auth/tenant-memberships")) return Response.json({ memberships: studios.map((tenant_id) => ({ tenant_id })) });
    if (url.includes("/crm/v1/me")) return Response.json({ crm_entitled: true, member_role: "owner", tabs: ["home"] });
    if (url.includes("/crm/v1/memberships")) return Response.json([{ tenant_id: AGENCY, tenant_status: "active" }]);
    return Response.json({});
  });
  return { fn, asked };
}

describe("AA-1453 CRM-first studio session", () => {
  it("a person with several studios: /api/tenant/me on a CRM-first session answers 200 for the CRM agency", async () => {
    // The reported case: before the fix the BFF asked with no agency, CIS said choose_tenant and the BFF said 401.
    const cis = cisFor([AGENCY, SECOND]);
    vi.stubGlobal("fetch", cis.fn);
    const res = await tenantMeGet(crmReq("/api/tenant/me", session()));
    expect(res.status).toBe(200);
    expect((await res.json()).tenant_id).toBe(AGENCY);
    expect(cis.asked).toEqual([AGENCY]);
    // The same studio cookies the page gate sets, bound to this sign-in, so the next read reuses them.
    const set = cookieHeader(res);
    expect(set).toContain("cis_tenant_token=");
    expect(set).toContain(`cis_tenant_id=${AGENCY}`);
    expect(set).toContain(`cis_partner_ref=${await partnerRef("i", "sub-9")}`);
  });

  it("with no remembered place the BFF and the studio page gate ask CIS for the same agency", async () => {
    const viaBff = cisFor([AGENCY, SECOND]);
    await requireStudio(crmReq("/api/tenant/me", session()), viaBff.fn as unknown as typeof fetch);
    const viaGate = cisFor([AGENCY, SECOND]);
    await studioGate(req("/portal/dashboard", session()), viaGate.fn as unknown as typeof fetch);
    expect(viaBff.asked).toEqual(viaGate.asked);
    expect(proxyStudioChoice).toBe(studioChoice);
  });

  // Review S316 (3): the CRM page's agency is session.tid; the remembered place may name another studio of the person.
  it("a CRM read asks for the CRM session's agency, even when the remembered place is another studio", async () => {
    const remembered = lastPlaceCookie(cfg, { iss: "i", sub: "sub-9" }, { tenantId: SECOND, area: "studio" });
    const cis = cisFor([AGENCY, SECOND]);
    const out = await requireStudio(crmReq("/api/tenant/me", `${session()}; ${remembered.name}=${remembered.value}`), cis.fn as unknown as typeof fetch);
    expect(out.ok && out.tenantId).toBe(AGENCY);
    expect(cis.asked).toEqual([AGENCY]);
    // the studio page gate keeps the remembered place first (the last studio the person opened)
    const page = req("/portal/dashboard", `${session()}; ${remembered.name}=${remembered.value}`);
    expect(studioChoice(cfg, page, readSession(cfg, page.cookies)!, false)).toBe(SECOND);
  });

  it("a CRM read of a session with no CRM agency yet asks for the remembered place", async () => {
    const remembered = lastPlaceCookie(cfg, { iss: "i", sub: "sub-9" }, { tenantId: SECOND, area: "crm" });
    const cis = cisFor([AGENCY, SECOND]);
    const out = await requireStudio(crmReq("/api/tenant/me", `${session(null)}; ${remembered.name}=${remembered.value}`), cis.fn as unknown as typeof fetch);
    expect(out.ok && out.tenantId).toBe(SECOND);
    expect(cis.asked).toEqual([SECOND]);
  });

  it("a join or a confirm moves the CRM session to agency C while CRM-made cookies of B are live: C's CRM read gets C", async () => {
    const cis = cisFor([AGENCY, SECOND]);
    vi.stubGlobal("fetch", cis.fn);
    const onB = await tenantMeGet(crmReq("/api/tenant/me", session(SECOND)));
    expect(cookieHeader(onB)).toContain(`cis_tenant_id=${SECOND}`);
    expect(cookieHeader(onB)).toContain("cis_choice_src=crm");
    const res = await tenantMeGet(crmReq("/api/tenant/me", `${session(AGENCY)}; ${cookieHeader(onB)}`));
    expect(res.status).toBe(200);
    expect((await res.json()).tenant_id).toBe(AGENCY);
    expect(cis.asked).toEqual([SECOND, AGENCY]);
    expect(cookieHeader(res)).toContain(`cis_tenant_id=${AGENCY}`);
    expect(cookieHeader(res)).toContain("cis_choice_src=crm");
  });

  it("CRM-made cookies of B and a CRM session moved to C without a studio seat: 401, never B's studio", async () => {
    const cis = cisFor([SECOND]);
    vi.stubGlobal("fetch", cis.fn);
    const onB = await tenantMeGet(crmReq("/api/tenant/me", session(SECOND)));
    const res = await tenantMeGet(crmReq("/api/tenant/me", `${session(AGENCY)}; ${cookieHeader(onB)}`));
    expect(res.status).toBe(401);
    expect(cis.asked).toEqual([SECOND, AGENCY]); // one exchange for C, no fallback to B
    expect(cookieHeader(res)).toBe("");
  });

  it("a choice of this sign-in (bound cookies) still wins over the CRM agency", async () => {
    const ref = await partnerRef("i", "sub-9");
    const cis = cisFor([AGENCY, SECOND]);
    const out = await requireStudio(
      crmReq("/api/tenant/me", `${session()}; cis_tenant_id=${SECOND}; cis_partner_ref=${ref}`),
      cis.fn as unknown as typeof fetch,
    );
    expect(out.ok && out.tenantId).toBe(SECOND);
    expect(cis.asked).toEqual([SECOND]);
  });

  it("another sign-in's agency choice is never sent (unbound cookies)", async () => {
    const cis = cisFor([AGENCY, SECOND]);
    const out = await requireStudio(
      crmReq("/api/tenant/me", `${session()}; cis_tenant_id=${SECOND}; cis_partner_ref=0000000000000000`),
      cis.fn as unknown as typeof fetch,
    );
    expect(out.ok && out.tenantId).toBe(AGENCY);
    expect(cis.asked).toEqual([AGENCY]);
  });

  it("a member without a studio seat gets no studio session: no studio cookie is set", async () => {
    const cis = cisFor([]);
    vi.stubGlobal("fetch", cis.fn);
    const res = await tenantMeGet(crmReq("/api/tenant/me", session()));
    expect(res.status).toBe(401);
    expect(cookieHeader(res)).toBe("");
    expect(cis.asked).toEqual([AGENCY]); // tenant_not_member for the agency; no second exchange on a CRM page
  });

  it("a session with no CRM agency and no place asks with no agency (CIS picks the only studio)", async () => {
    const cis = cisFor([SECOND]);
    const out = await requireStudio(crmReq("/api/tenant/me", session(null)), cis.fn as unknown as typeof fetch);
    expect(out.ok && out.tenantId).toBe(SECOND);
    expect(cis.asked).toEqual([null]);
  });

  it("/api/studio/apps on a CRM-first session shows the real add-on states (Trip planner active)", async () => {
    const cis = cisFor([AGENCY, SECOND], [{ product: "tripplanner", state: "active" }]);
    vi.stubGlobal("fetch", cis.fn);
    const res = await appsGet(crmReq("/api/studio/apps", session()));
    expect(res.status).toBe(200);
    const apps = (await res.json()).apps as { key: string; state: string }[];
    expect(apps.find((a) => a.key === "planner")?.state).toBe("active");
    expect(cookieHeader(res)).toContain(`cis_tenant_id=${AGENCY}`);
  });

  it("exchangeChosen: falls back to no choice only on tenant_not_member, never on other refusals", async () => {
    const one = cisFor([SECOND]);
    const got = await exchangeChosen(CIS, "at", AGENCY, one.fn as unknown as typeof fetch);
    expect(got.ok && got.session.tenant_id).toBe(SECOND);
    expect(one.asked).toEqual([AGENCY, null]);
    const down = vi.fn(async () => Response.json({}, { status: 503 }));
    const refused = await exchangeChosen(CIS, "at", AGENCY, down as unknown as typeof fetch);
    expect(refused).toEqual({ ok: false, reason: "unavailable" });
    expect(down).toHaveBeenCalledTimes(1);
    const none = cisFor([AGENCY]);
    await exchangeChosen(CIS, "at", null, none.fn as unknown as typeof fetch);
    expect(none.asked).toEqual([null]);
  });

  // Review S316: a CRM page's read must not become the studio's choice (AA-1261): a later studio deep link of a person
  // with several studios still asks which agency once.
  const DEEP = "/portal/content?piece=p-1";

  it("cookies the BFF makes on a CRM page are marked as made there", async () => {
    const cis = cisFor([AGENCY, SECOND]);
    vi.stubGlobal("fetch", cis.fn);
    const res = await tenantMeGet(crmReq("/api/tenant/me", session()));
    expect(cookieHeader(res)).toContain("cis_choice_src=crm");
  });

  it("CRM-first BFF read, then a studio deep link: the gate asks CIS with no agency and sends the person to the chooser", async () => {
    const cis = cisFor([AGENCY, SECOND]);
    vi.stubGlobal("fetch", cis.fn);
    const crmRead = await tenantMeGet(crmReq("/api/tenant/me", session()));
    expect(cis.asked).toEqual([AGENCY]);
    const res = await studioGate(req(DEEP, `${session()}; ${cookieHeader(crmRead)}`), cis.fn as unknown as typeof fetch);
    expect(cis.asked).toEqual([AGENCY, null]); // no pass with the CRM agency's token
    expect(res.headers.get("location")).toBe(`${ORIGIN}/select-agency?next=%2Fportal%2Fcontent%3Fpiece%3Dp-1&manual=1`);
    expect(studioChoice(cfg, req(DEEP, `${session()}; ${cookieHeader(crmRead)}`), readSession(cfg, req(DEEP, session()).cookies)!, true)).toBeNull();
  });

  it("CRM-first BFF read, then a studio entry page: the token is used and becomes the studio's choice", async () => {
    const cis = cisFor([AGENCY, SECOND]);
    vi.stubGlobal("fetch", cis.fn);
    const crmRead = await tenantMeGet(crmReq("/api/tenant/me", session()));
    const res = await studioGate(req("/portal/dashboard", `${session()}; ${cookieHeader(crmRead)}`), cis.fn as unknown as typeof fetch);
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(cis.asked).toEqual([AGENCY]); // the fast path, no second exchange
    expect(res.headers.getSetCookie().some((c) => c.startsWith("cis_choice_src=") && /Max-Age=0/i.test(c))).toBe(true);
  });

  it("the chooser opens the same agency in the studio: the mark goes, and the deep link then opens in it", async () => {
    const cis = cisFor([AGENCY, SECOND]);
    vi.stubGlobal("fetch", cis.fn);
    const crmRead = await tenantMeGet(crmReq("/api/tenant/me", session()));
    const jarReq = req("/auth/agency", `${session()}; ${cookieHeader(crmRead)}`);
    const entry = { tenantId: AGENCY, name: "Lantern Bay Travel", crmRole: null, crmStatus: null, studioRole: "owner" };
    const opened = await openAgency(cfg, jarReq.cookies, readSession(cfg, jarReq.cookies)!, entry, "studio", "always");
    const mark = opened.cookies.filter((c) => c.name === "cis_choice_src");
    expect(mark.map((c) => c.maxAge)).toEqual([0]);
    // the browser drops the mark; the deep link now passes with the studio's choice
    const kept = cookieHeader(crmRead).split("; ").filter((c) => !c.startsWith("cis_choice_src=")).join("; ");
    const res = await studioGate(req(DEEP, `${session()}; ${kept}`), cis.fn as unknown as typeof fetch);
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(cis.asked).toEqual([AGENCY]);
    // a CRM open of the same agency leaves the mark alone
    const crmOpen = await openAgency(cfg, jarReq.cookies, readSession(cfg, jarReq.cookies)!, entry, "crm", "always");
    expect(crmOpen.cookies.some((c) => c.name === "cis_choice_src")).toBe(false);
  });

  it("a BFF renewal keeps the mark of CRM-made cookies; a studio choice of this sign-in stays unmarked", async () => {
    const ref = await partnerRef("i", "sub-9");
    const cis = cisFor([AGENCY, SECOND]);
    const fromCrm = await requireStudio(
      crmReq("/api/tenant/me", `${session()}; cis_tenant_id=${AGENCY}; cis_partner_ref=${ref}; cis_choice_src=crm`),
      cis.fn as unknown as typeof fetch,
    );
    expect(fromCrm.ok && fromCrm.renewed.find((c) => c.name === "cis_choice_src")).toEqual({ name: "cis_choice_src", value: "crm", maxAge: 900 });
    const fromStudio = await requireStudio(
      crmReq("/api/tenant/me", `${session()}; cis_tenant_id=${SECOND}; cis_partner_ref=${ref}`),
      cis.fn as unknown as typeof fetch,
    );
    expect(fromStudio.ok && fromStudio.renewed.find((c) => c.name === "cis_choice_src")).toEqual({ name: "cis_choice_src", value: "", maxAge: 0 });
    expect(cis.asked).toEqual([AGENCY, SECOND]);
  });

  it("a studio choice of this sign-in (no mark) still answers a studio deep link, as AA-1261 wants", async () => {
    const ref = await partnerRef("i", "sub-9");
    const cookies = `${session()}; cis_tenant_id=${SECOND}; cis_partner_ref=${ref}`;
    const r = req(DEEP, cookies);
    expect(studioChoice(cfg, r, readSession(cfg, r.cookies)!, true)).toBe(SECOND);
    const marked = req(DEEP, `${cookies}; cis_choice_src=crm`);
    expect(studioChoice(cfg, marked, readSession(cfg, marked.cookies)!, true)).toBeNull();
  });

  // Review S316 (2): only a read of a CRM page asks for the CRM side's agency. A studio page or a write keeps the BFF
  // as before AA-1453, so a studio page of one agency never reads or writes another agency's studio.
  it("a write with no studio choice of this sign-in asks CIS with no agency: 401, no cookie, never the remembered place", async () => {
    const remembered = lastPlaceCookie(cfg, { iss: "i", sub: "sub-9" }, { tenantId: SECOND, area: "crm" });
    const cookies = `${session()}; ${remembered.name}=${remembered.value}`;
    for (const referer of [`${ORIGIN}/portal/content`, `${ORIGIN}/home`]) {
      const cis = cisFor([AGENCY, SECOND]);
      const out = await requireStudio(req("/api/tenant/v1/content-writing/pieces", cookies, { method: "POST", referer }), cis.fn as unknown as typeof fetch);
      expect(out.ok).toBe(false);
      expect(!out.ok && out.response.status).toBe(401);
      expect(!out.ok && out.response.headers.getSetCookie()).toEqual([]);
      expect(cis.asked).toEqual([null]);
    }
  });

  it("a studio page's read with no studio choice asks CIS with no agency, as before AA-1453", async () => {
    const remembered = lastPlaceCookie(cfg, { iss: "i", sub: "sub-9" }, { tenantId: SECOND, area: "crm" });
    const cis = cisFor([AGENCY, SECOND]);
    const out = await requireStudio(
      req("/api/tenant/me", `${session()}; ${remembered.name}=${remembered.value}`, { referer: `${ORIGIN}/portal/dashboard` }),
      cis.fn as unknown as typeof fetch,
    );
    expect(out.ok).toBe(false);
    expect(cis.asked).toEqual([null]);
  });

  it("another tab's CRM read made studio cookies of agency B: a studio page never uses them, a CRM page does", async () => {
    const cis = cisFor([AGENCY, SECOND]);
    vi.stubGlobal("fetch", cis.fn);
    const crmRead = await tenantMeGet(crmReq("/api/tenant/me", session()));
    expect(cookieHeader(crmRead)).toContain("cis_choice_src=crm");
    const jar = `${session()}; ${cookieHeader(crmRead)}`;
    const studioWrite = await requireStudio(req("/api/tenant/v1/content-writing/pieces", jar, { method: "PATCH", referer: `${ORIGIN}/portal/content` }), cis.fn as unknown as typeof fetch);
    expect(studioWrite.ok).toBe(false);
    const studioRead = await requireStudio(req("/api/tenant/me", jar, { referer: `${ORIGIN}/portal/content` }), cis.fn as unknown as typeof fetch);
    expect(studioRead.ok).toBe(false);
    expect(cis.asked).toEqual([AGENCY, null, null]); // the studio asks with no agency: choose_tenant, 401, page gate
    const crmAgain = await requireStudio(crmReq("/api/tenant/me", jar), cis.fn as unknown as typeof fetch);
    expect(crmAgain.ok && crmAgain.tenantId).toBe(AGENCY);
    expect(cis.asked).toEqual([AGENCY, null, null]); // the CRM page reuses its token, no exchange
  });

  it("a CRM page read for an agency without a studio seat: one exchange, no other agency's cookies", async () => {
    const cis = cisFor([SECOND]);
    vi.stubGlobal("fetch", cis.fn);
    const res = await tenantMeGet(crmReq("/api/tenant/me", session()));
    expect(res.status).toBe(401);
    expect(cookieHeader(res)).toBe("");
    expect(cis.asked).toEqual([AGENCY]);
  });

  it("crmPageRead: a GET or HEAD whose Referer is a CRM page of this host, nothing else", () => {
    const host = (path: string, init: { method?: string; referer?: string }) => crmPageRead(req(path, "", init));
    expect(host("/api/tenant/me", { referer: `${ORIGIN}/home` })).toBe(true);
    expect(host("/api/tenant/me", { method: "HEAD", referer: `${ORIGIN}/clients/c-1` })).toBe(true);
    expect(host("/api/tenant/me", {})).toBe(false);
    expect(host("/api/tenant/me", { referer: `${ORIGIN}/portal/dashboard` })).toBe(false);
    expect(host("/api/tenant/me", { referer: `${ORIGIN}/select-agency` })).toBe(false);
    expect(host("/api/tenant/me", { referer: "https://elsewhere.example.test/home" })).toBe(false);
    expect(host("/api/tenant/me", { referer: "not a url" })).toBe(false);
    for (const method of ["POST", "PATCH", "PUT", "DELETE"]) expect(host("/api/tenant/x", { method, referer: `${ORIGIN}/home` })).toBe(false);
  });
});
