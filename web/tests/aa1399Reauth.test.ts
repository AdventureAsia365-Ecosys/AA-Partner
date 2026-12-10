// AA-1399 — after an authenticator reset every session of the member ends. The web side:
//   - the BFF turns the API's 401 `session_revoked` into cleared CRM cookies + the sealed "reauth" marker;
//   - /auth/refresh: a refused refresh token ends the session the same way; `revoked=1` asks the API again after a
//     renewal and, still refused, revokes the refresh token and ends the session;
//   - /auth/sign-in with the marker asks managed login for a full sign-in: `prompt=login` and `login_hint`;
//     without it (a first sign-in) nothing changes;
//   - /auth/callback drops the marker.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as bffGet } from "@/app/bff/[...path]/route";
import { GET as callback } from "@/app/auth/callback/route";
import { GET as refresh } from "@/app/auth/refresh/route";
import { GET as signIn } from "@/app/auth/sign-in/route";
import { GET as start } from "@/app/start/route";
import { authorizeUrl } from "@/lib/oauth";
import { isRevoked, readReauth, reauthCookie, reauthCookieName, refreshPath, SESSION_REVOKED } from "@/lib/reauth";
import { cookieNames, refreshCookie, sessionCookie } from "@/lib/session";
import { cookieHeader, ENV, fakeAccessToken, testConfig } from "./helpers";

const ORIGIN = "https://partner.example.test";
const EMAIL = "lan.tran@juniper-coast.example";
let cfg = testConfig();

beforeEach(() => {
  cfg = testConfig();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function request(path: string, cookie?: string) {
  const headers = new Headers({ host: "partner.example.test" });
  if (cookie) headers.set("cookie", cookie);
  return new NextRequest(`${ORIGIN}${path}`, { headers });
}

function jarOf(res: Response) {
  const pairs = cookieHeader(res).split("; ").filter(Boolean);
  const map = new Map(pairs.map((p) => [p.slice(0, p.indexOf("=")), { value: p.slice(p.indexOf("=") + 1) }]));
  return { get: (n: string) => map.get(n) };
}

/** Names of the cookies a response expires (Max-Age=0). */
function expired(res: Response): string[] {
  return res.headers
    .getSetCookie()
    .filter((c) => /Max-Age=0/i.test(c))
    .map((c) => c.split("=")[0]);
}

function signedIn(): string {
  const now = Math.floor(Date.now() / 1000);
  const s = sessionCookie(cfg, { at: fakeAccessToken(), atExp: now + 1200, iss: "i", sub: "sub-1", cid: "c", tid: "tenant-a", em: EMAIL });
  const r = refreshCookie(cfg, "rt-1", "sub-1");
  return `${s.name}=${s.value}; ${r.name}=${r.value}`;
}

function marker(em?: string): string {
  const c = reauthCookie(cfg, em);
  return `${c.name}=${c.value}`;
}

const revokedAnswer = () => Response.json({ detail: SESSION_REVOKED, message: "your sessions were ended" }, { status: 401 });

describe("authorize URL", () => {
  it("asks for a full sign-in with the e-mail prefilled only when reauth is set", () => {
    const base = { state: "st", verifier: "ver", nonce: "no", lang: "en" as const };
    const plain = new URL(authorizeUrl(cfg, base)).searchParams;
    expect(plain.get("prompt")).toBeNull();
    expect(plain.get("login_hint")).toBeNull();
    const full = new URL(authorizeUrl(cfg, { ...base, reauth: true, loginHint: EMAIL })).searchParams;
    expect(full.get("prompt")).toBe("login");
    expect(full.get("login_hint")).toBe(EMAIL);
    // A hint alone never goes out (only a revoked session's sign-in carries it).
    expect(new URL(authorizeUrl(cfg, { ...base, loginHint: EMAIL })).searchParams.get("login_hint")).toBeNull();
  });
});

describe("sign-in", () => {
  it("is unchanged for a first sign-in and full (prompt=login, login_hint) after a revoked session", () => {
    const first = new URL(signIn(request("/auth/sign-in?next=/home")).headers.get("location")!);
    expect(first.pathname).toBe("/oauth2/authorize");
    expect(first.searchParams.get("prompt")).toBeNull();
    const again = new URL(signIn(request("/auth/sign-in?next=/home", marker(EMAIL))).headers.get("location")!);
    expect(again.searchParams.get("prompt")).toBe("login");
    expect(again.searchParams.get("login_hint")).toBe(EMAIL);
    const noEmail = new URL(signIn(request("/auth/sign-in", marker())).headers.get("location")!);
    expect(noEmail.searchParams.get("prompt")).toBe("login");
    expect(noEmail.searchParams.get("login_hint")).toBeNull();
  });

  it("ignores a forged marker", () => {
    const forged = `${reauthCookieName(cfg)}=not-a-sealed-value`;
    const url = new URL(signIn(request("/auth/sign-in", forged)).headers.get("location")!);
    expect(url.searchParams.get("prompt")).toBeNull();
  });
});

describe("refresh", () => {
  it("a refused refresh token clears the session and marks a full sign-in (the fallback URL carries prompt=login)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 400 })));
    const res = await refresh(request("/auth/refresh?next=/tasks", signedIn()));
    expect(res.headers.get("location")).toBe(`${ORIGIN}/auth/sign-in?next=%2Ftasks`);
    const n = cookieNames(cfg);
    expect(expired(res)).toEqual(expect.arrayContaining([n.session, n.refresh]));
    const jar = jarOf(res);
    expect(readReauth(cfg, jar)).toEqual({ em: EMAIL });
    // The browser follows to /auth/sign-in with the marker it was just given: a full sign-in.
    const next = signIn(request("/auth/sign-in?next=%2Ftasks", `${reauthCookieName(cfg)}=${jar.get(reauthCookieName(cfg))!.value}`));
    const url = new URL(next.headers.get("location")!);
    expect(url.searchParams.get("prompt")).toBe("login");
    expect(url.searchParams.get("login_hint")).toBe(EMAIL);
  });

  it("no refresh token at all stays a plain sign-in, unless the API already said session_revoked", async () => {
    const res = await refresh(request("/auth/refresh?next=/tasks"));
    expect(res.headers.get("location")).toBe(`${ORIGIN}/auth/sign-in?next=%2Ftasks`);
    expect(readReauth(cfg, jarOf(res))).toBeNull();
    // A silent managed-login answer after the BFF cleared the cookies must not loop through a plain sign-in.
    const revoked = await refresh(request("/auth/refresh?next=/tasks&revoked=1"));
    expect(revoked.headers.get("location")).toBe(`${ORIGIN}/auth/sign-in?next=%2Ftasks`);
    expect(readReauth(cfg, jarOf(revoked))).toEqual({});
  });

  it("revoked=1: a renewed token the API still refuses is revoked and the session ends", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls.push(String(url));
        if (String(url).endsWith("/oauth2/token")) return Response.json({ access_token: fakeAccessToken(), refresh_token: "rt-2", expires_in: 1800 });
        if (String(url).endsWith("/oauth2/revoke")) return new Response("", { status: 200 });
        return revokedAnswer();
      }),
    );
    const res = await refresh(request("/auth/refresh?next=%2Fhome&revoked=1", signedIn()));
    expect(res.headers.get("location")).toBe(`${ORIGIN}/auth/sign-in?next=%2Fhome`);
    expect(calls.some((u) => u.endsWith("/crm/v1/memberships"))).toBe(true);
    expect(calls.some((u) => u.endsWith("/oauth2/revoke"))).toBe(true);
    expect(readReauth(cfg, jarOf(res))).toEqual({ em: EMAIL });
  });

  it("revoked=1 with an API that accepts the renewed token goes back as usual", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).endsWith("/oauth2/token")
          ? Response.json({ access_token: fakeAccessToken(), refresh_token: "rt-2", expires_in: 1800 })
          : Response.json({ memberships: [] }),
      ),
    );
    const res = await refresh(request("/auth/refresh?next=%2Fhome&revoked=1", signedIn()));
    expect(res.headers.get("location")).toBe(`${ORIGIN}/home`);
    expect(readReauth(cfg, jarOf(res))).toBeNull();
  });
});

describe("BFF", () => {
  it("turns the API's session_revoked into cleared cookies and the reauth marker", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => revokedAnswer()));
    const res = await bffGet(request("/bff/me", signedIn()), { params: Promise.resolve({ path: ["me"] }) });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ detail: SESSION_REVOKED });
    const n = cookieNames(cfg);
    expect(expired(res)).toEqual(expect.arrayContaining([n.session, n.refresh, n.stepUp]));
    expect(readReauth(cfg, jarOf(res))).toEqual({ em: EMAIL });
  });

  it("passes any other 401 through unchanged, cookies kept", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ detail: "invalid_token" }, { status: 401 })));
    const res = await bffGet(request("/bff/me", signedIn()), { params: Promise.resolve({ path: ["me"] }) });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ detail: "invalid_token" });
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});

describe("start (the one entry)", () => {
  it("a revoked session goes to /auth/refresh?revoked=1, even when the Content studio still lists agencies", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => revokedAnswer()));
    const res = await start(request("/start?next=%2Fhome", signedIn()));
    expect(res.headers.get("location")).toBe(`${ORIGIN}/auth/refresh?next=%2Fstart%3Fnext%3D%252Fhome&revoked=1`);
  });
});

describe("callback", () => {
  it("drops the marker when the everyday sign-in finishes", async () => {
    const start = signIn(request("/auth/sign-in?next=/home", marker(EMAIL)));
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const tx = start.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ access_token: fakeAccessToken(), refresh_token: "rt-9", expires_in: 1800 })));
    const done = await callback(request(`/auth/callback?code=abc&state=${state}`, `${tx}; ${marker(EMAIL)}`));
    expect(done.headers.get("location")).toBe(`${ORIGIN}/home`);
    expect(expired(done)).toContain(reauthCookieName(cfg));
  });
});

describe("helpers", () => {
  it("refreshPath flags only session_revoked; isRevoked reads only that reason", () => {
    expect(refreshPath("/home?x=1", SESSION_REVOKED)).toBe("/auth/refresh?next=%2Fhome%3Fx%3D1&revoked=1");
    expect(refreshPath("/home", "invalid_token")).toBe("/auth/refresh?next=%2Fhome");
    expect(isRevoked({ ok: false, status: 401, detail: SESSION_REVOKED })).toBe(true);
    expect(isRevoked({ ok: false, status: 401, detail: "invalid_token" })).toBe(false);
    expect(isRevoked({ ok: true })).toBe(false);
    expect(ENV.CRM_API_ORIGIN).toBeTruthy();
  });
});
