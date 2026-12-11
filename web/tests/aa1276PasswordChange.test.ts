// AA-1276 (root ADR 0006f): Settings > Your password. A member changes their own password with Cognito ChangePassword,
// called server side with the access token of a fresh step-up sign-in that alone carries the self-service scope.
// Covers the step-up sign-in (start, callback both ways), the sealed step-up cookie, the common-password list, the
// Cognito call and its error mapping, the change / status / end routes and the form's pure helpers.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as callback } from "@/app/auth/callback/route";
import { POST as changeRoute } from "@/app/auth/password/change/route";
import { POST as endRoute } from "@/app/auth/password/end/route";
import { GET as startRoute } from "@/app/auth/password/start/route";
import { GET as statusRoute } from "@/app/auth/password/status/route";
import { localProblem, minutesLeft, refusalKey } from "@/components/settings/PasswordChangeForm";
import { SERVER_ONLY_ROUTES } from "@/lib/bff";
import { commonPasswordCount, isCommonPassword } from "@/lib/commonPasswords";
import { COMMON_PASSWORD_MIN_LENGTH } from "@/lib/commonPasswordsData";
import { accessClaims, authorizeUrl, SELF_SERVICE_SCOPE } from "@/lib/oauth";
import {
  auditOutcome,
  changePassword,
  cognitoEndpoint,
  localRefusal,
  mapCognitoError,
  parseBody,
  POOL_MIN_LENGTH,
} from "@/lib/passwordChange";
import {
  everydayRefusal,
  isStepUpState,
  clearedStepUp,
  cookieBytes,
  cookieSizes,
  openStepUp,
  readStepUp,
  STEP_UP_CLOCK_SKEW_S,
  STEP_UP_FRESH_S,
  STEP_UP_STATE_PREFIX,
  STEP_UP_LIFETIME_S,
  STEP_UP_COOKIE_MAX_BYTES,
  stepUpCookie,
  stepUpCookies,
  stepUpRefusal,
} from "@/lib/passwordStepUp";
import { open, seal } from "@/lib/seal";
import { clearedCookies, cookieNames, readSession, readTx, refreshCookie, sessionCookie, STEP_UP_PATH, txCookie } from "@/lib/session";
import { cookieHeader, fakeAccessToken, testConfig } from "./helpers";

const ORIGIN = "https://partner.example.test";
const COGNITO_ISS = "https://cognito-idp.us-west-1.amazonaws.com/us-west-1_Test123";
const SAME_ORIGIN = { origin: ORIGIN, "sec-fetch-site": "same-origin", "content-type": "application/json" };
let cfg = testConfig();

beforeEach(() => {
  cfg = testConfig();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const now = () => Math.floor(Date.now() / 1000);

function request(path: string, init: { method?: string; cookie?: string; headers?: Record<string, string>; body?: BodyInit } = {}) {
  const headers = new Headers(init.headers);
  headers.set("host", "partner.example.test");
  if (init.cookie) headers.set("cookie", init.cookie);
  return new NextRequest(`${ORIGIN}${path}`, { method: init.method ?? "GET", headers, body: init.body });
}

function jar(...specs: { name: string; value: string }[]) {
  const m = new Map(specs.map((s) => [s.name, { value: s.value }]));
  return { get: (n: string) => m.get(n) };
}

function everyday(sub = "sub-1", tid: string | null = "tenant-a"): string {
  const s = sessionCookie(cfg, { at: fakeAccessToken({ sub }), atExp: now() + 1200, iss: "i", sub, cid: "c", tid });
  const r = refreshCookie(cfg, "rt-1", sub);
  return `${s.name}=${s.value}; ${r.name}=${r.value}`;
}

function stepUp(sub = "sub-1", atExp = now() + 1800) {
  return stepUpCookies(cfg, { at: "step-up-at", atExp, rt: "step-up-rt", sub, iss: COGNITO_ISS, authTime: now() });
}

/** The cookies a response sets (expired ones left out), as a cookie reader. */
function setCookieJar(res: Response) {
  return jar(
    ...res.headers
      .getSetCookie()
      .filter((c) => !/Max-Age=0/i.test(c))
      .map((c) => {
        const pair = c.split(";")[0];
        const at = pair.indexOf("=");
        return { name: pair.slice(0, at), value: pair.slice(at + 1) };
      }),
  );
}

/** A Cookie header of the given cookies. */
function hdr(cs: { name: string; value: string }[]): string {
  return cs.map((x) => `${x.name}=${x.value}`).join("; ");
}

/** An invented Cognito session id (28 characters, the `tkn` prefix of a token session). */
const SID = "tkn0000000000000000000000001";

describe("step-up sign-in rules", () => {
  it("asks for the self-service scope and a fresh sign-in only when stepUp is set", () => {
    const base = { state: "s", verifier: "v".repeat(48), nonce: "n", lang: "en" as const };
    const everydayUrl = new URL(authorizeUrl(cfg, base));
    expect(everydayUrl.searchParams.get("scope")).toBe("openid email profile");
    expect(everydayUrl.searchParams.has("prompt")).toBe(false);
    const step = new URL(authorizeUrl(cfg, { ...base, stepUp: true }));
    expect(step.searchParams.get("scope")).toBe(`openid email profile ${SELF_SERVICE_SCOPE}`);
    expect(step.searchParams.get("prompt")).toBe("login");
  });

  it("reads the scope and auth_time claims of an access token", () => {
    const c = accessClaims(cfg, fakeAccessToken({ scope: `openid ${SELF_SERVICE_SCOPE}`, auth_time: 1234 }));
    expect(c.scopes).toEqual(["openid", SELF_SERVICE_SCOPE]);
    expect(c.authTime).toBe(1234);
    const bare = accessClaims(cfg, fakeAccessToken());
    expect(bare.scopes).toEqual([]);
    expect(bare.authTime).toBeNull();
    expect(bare.sessionId).toBeNull();
  });

  it("reads the Cognito session id (sid) of an access token, null when absent or not a session id (AA-1399)", () => {
    expect(accessClaims(cfg, fakeAccessToken({ sid: SID })).sessionId).toBe(SID);
    for (const sid of [undefined, "", "   ", 42, "s".repeat(129)]) {
      expect(accessClaims(cfg, fakeAccessToken(sid === undefined ? {} : { sid })).sessionId).toBeNull();
    }
  });

  it("accepts a step-up only with the scope, the same person and a fresh sign-in", () => {
    const t = 1_000_000;
    const started = t - 30;
    const good = { sub: "a", scopes: [SELF_SERVICE_SCOPE], authTime: t - 10, sessionId: SID };
    expect(stepUpRefusal(good, "a", started, t)).toBeNull();
    expect(stepUpRefusal(good, null, started, t)).toBe("no_session");
    expect(stepUpRefusal({ ...good, scopes: ["openid"] }, "a", started, t)).toBe("scope_missing");
    expect(stepUpRefusal(good, "b", started, t)).toBe("other_person");
    expect(stepUpRefusal({ ...good, authTime: null }, "a", started, t)).toBe("not_fresh");
    expect(stepUpRefusal({ ...good, authTime: t - STEP_UP_FRESH_S - 1 }, "a", t - STEP_UP_FRESH_S - 30, t)).toBe("not_fresh");
    expect(stepUpRefusal({ ...good, authTime: t + 120 }, "a", started, t)).toBe("not_fresh");
    // An attempt sealed without its start time is refused.
    expect(stepUpRefusal(good, "a", undefined, t)).toBe("not_fresh");
  });

  it("refuses a fresh-looking step-up without a Cognito session id (AA-1399: untracked pool, auth_time proves nothing)", () => {
    const t = 1_000_000;
    // The S311 shape: a token issued silently from a managed-login session carries a fresh auth_time.
    const silent = { sub: "a", scopes: [SELF_SERVICE_SCOPE], authTime: t - 5, sessionId: null };
    expect(stepUpRefusal(silent, "a", t - 20, t)).toBe("session_untracked");
    expect(stepUpRefusal({ ...silent, sessionId: SID }, "a", t - 20, t)).toBeNull();
  });

  it("refuses a sign-in made before the step-up started, however recent (prompt=login not honoured)", () => {
    const t = 1_000_000;
    const started = t - 20; // "Confirm it's you" clicked 20 s ago
    // The everyday sign-in was 3 minutes ago: under the 5-minute window, but before the attempt.
    const reused = { sub: "a", scopes: [SELF_SERVICE_SCOPE], authTime: t - 180, sessionId: SID };
    expect(t - reused.authTime).toBeLessThan(STEP_UP_FRESH_S);
    expect(stepUpRefusal(reused, "a", started, t)).toBe("not_fresh");
    // Clock skew between this server and Cognito is allowed, no more.
    expect(stepUpRefusal({ ...reused, authTime: started - STEP_UP_CLOCK_SKEW_S }, "a", started, t)).toBeNull();
    expect(stepUpRefusal({ ...reused, authTime: started - STEP_UP_CLOCK_SKEW_S - 1 }, "a", started, t)).toBe("not_fresh");
  });

  it("refuses an everyday token that carries the self-service scope", () => {
    expect(everydayRefusal({ scopes: ["openid", "email", "profile"] })).toBeNull();
    expect(everydayRefusal({ scopes: ["openid", SELF_SERVICE_SCOPE] })).toBe("scope_unexpected");
  });
});

describe("step-up cookie", () => {
  it("is sealed, httpOnly, SameSite=Strict, scoped to /auth/password and never outlives its access token", () => {
    const t = now();
    const c = stepUpCookie(cfg, { at: "x", atExp: t + 1800, sub: "s", iss: COGNITO_ISS, authTime: t }, t);
    expect(c).toMatchObject({ name: "__Secure-aa_crm_pw", httpOnly: true, secure: true, sameSite: "strict", path: STEP_UP_PATH });
    expect(c.maxAge).toBe(STEP_UP_LIFETIME_S);
    expect(c.value).not.toContain("x.");
    const short = stepUpCookie(cfg, { at: "x", atExp: t + 100, sub: "s", iss: COGNITO_ISS, authTime: t }, t);
    expect(short.maxAge).toBe(100);
    expect(cookieNames(testConfig({ ENVIRONMENT: "local", WEB_PUBLIC_ORIGIN: "http://localhost:3005" })).stepUp).toBe("aa_crm_pw");
  });

  it("is read back only for the same person while its access token lives, and cleared with the session", () => {
    const c = stepUp("sub-1");
    expect(readStepUp(cfg, jar(...c), "sub-1")?.at).toBe("step-up-at");
    expect(readStepUp(cfg, jar(...c), "sub-2")).toBeNull();
    expect(readStepUp(cfg, jar(...c), null)).toBeNull();
    const dying = stepUp("sub-1", now() + 30);
    expect(readStepUp(cfg, jar(...dying), "sub-1")).toBeNull();
    expect(openStepUp(cfg, jar(...dying))?.rt).toBe("step-up-rt");
    expect(openStepUp(cfg, jar({ name: c[0].name, value: "garbage" }))).toBeNull();
    for (const one of c) {
      expect(clearedCookies(cfg).some((x) => x.name === one.name && x.path === STEP_UP_PATH && x.maxAge === 0)).toBe(true);
    }
  });
});

describe("step-up cookie size (AA-1397)", () => {
  // Cognito-sized tokens: an access token with the self-service scope is about 1.1-1.3 KB, a refresh token (JWE) about
  // 1.8 KB. Sealed together they made the 4,470-byte cookie Chrome dropped (S309). The sizes here are on the large side.
  const bigAccess = (extra = 900) => fakeAccessToken({ scope: `openid ${SELF_SERVICE_SCOPE}`, pad: "a".repeat(extra) });
  const bigRefresh = "eyJjdHkiOiJKV1QiLCJlbmMiOiJBMjU2R0NNIiwiYWxnIjoiUlNBLU9BRVAifQ." + "r".repeat(2000);

  it("keeps every step-up cookie under 4,000 bytes with Cognito-sized tokens", () => {
    const t = now();
    const cookies = stepUpCookies(cfg, { at: bigAccess(), atExp: t + 1800, rt: bigRefresh, sub: "sub-1", iss: COGNITO_ISS, authTime: t }, t);
    expect(cookies.map((c) => c.name)).toEqual([cookieNames(cfg).stepUp, cookieNames(cfg).stepUpRefresh]);
    for (const c of cookies) expect(cookieBytes(c)).toBeLessThanOrEqual(STEP_UP_COOKIE_MAX_BYTES);
    expect(cookieSizes(cookies).tooLarge).toBe(false);
    // The access cookie never carries the refresh token.
    const access = open<{ exp: number; rt?: unknown }>(cfg.sessionSecret, "password-step-up", cookies[0].value);
    expect(access && "rt" in access).toBe(false);
  });

  it("the old single cookie with both tokens is over the browser limit (the S309 failure)", () => {
    const t = now();
    const both = seal(cfg.sessionSecret, "password-step-up", {
      v: 1, at: bigAccess(), atExp: t + 1800, rt: bigRefresh, sub: "sub-1", iss: COGNITO_ISS, authTime: t, exp: t + 900,
    });
    expect(cookieBytes({ name: cookieNames(cfg).stepUp, value: both })).toBeGreaterThan(4096);
    expect(cookieSizes([{ ...stepUpCookie(cfg, { at: "x", atExp: t + 1800, sub: "s", iss: COGNITO_ISS, authTime: t }, t), value: both }]).tooLarge).toBe(true);
  });

  it("reads the refresh token only from a cookie sealed for the same person", () => {
    const t = now();
    const mine = stepUpCookies(cfg, { at: "at-1", atExp: t + 1800, rt: "rt-1", sub: "sub-1", iss: COGNITO_ISS, authTime: t }, t);
    const theirs = stepUpCookies(cfg, { at: "at-2", atExp: t + 1800, rt: "rt-2", sub: "sub-2", iss: COGNITO_ISS, authTime: t }, t);
    expect(openStepUp(cfg, jar(...mine))?.rt).toBe("rt-1");
    expect(openStepUp(cfg, jar(mine[0], theirs[1]))?.rt).toBeNull();
    expect(openStepUp(cfg, jar(mine[0]))?.rt).toBeNull();
    expect(openStepUp(cfg, jar(mine[1]))).toBeNull();
    // A refresh token sealed for the access cookie's purpose never opens as the refresh cookie.
    expect(openStepUp(cfg, jar(mine[0], { name: cookieNames(cfg).stepUpRefresh, value: mine[0].value }))?.rt).toBeNull();
  });

  it("clears both step-up cookies on Path /auth/password", () => {
    const cleared = clearedStepUp(cfg);
    expect(cleared.map((c) => [c.name, c.path, c.maxAge])).toEqual([
      [cookieNames(cfg).stepUp, STEP_UP_PATH, 0],
      [cookieNames(cfg).stepUpRefresh, STEP_UP_PATH, 0],
    ]);
  });
});

describe("common passwords", () => {
  it("holds 3,000 entries at the pool's minimum length", () => {
    expect(commonPasswordCount()).toBe(3000);
    expect(COMMON_PASSWORD_MIN_LENGTH).toBe(POOL_MIN_LENGTH);
  });

  it("refuses common passwords whatever their case and accepts an uncommon passphrase", () => {
    expect(isCommonPassword("qwertyuiop1234")).toBe(true);
    expect(isCommonPassword("PasswordPassword")).toBe(true);
    expect(isCommonPassword("Correct horse battery staple 99")).toBe(false);
  });
});

describe("password change logic", () => {
  it("takes two non-empty strings exactly as typed", () => {
    expect(parseBody({ current: " a ", next: "b" })).toEqual({ current: " a ", next: "b" });
    for (const bad of [null, {}, { current: "a" }, { current: "", next: "b" }, { current: 1, next: "b" }, { current: "a", next: "x".repeat(257) }]) {
      expect(parseBody(bad)).toBeNull();
    }
  });

  it("refuses the same password and a common one before Cognito", () => {
    expect(localRefusal({ current: "same", next: "same" })).toMatchObject({ status: 400, detail: "password_same" });
    expect(localRefusal({ current: "old one", next: "iloveyouforever" })).toMatchObject({ status: 422, detail: "password_common" });
    expect(localRefusal({ current: "old one", next: "Correct horse battery staple 99" })).toBeNull();
  });

  it("records every decision but a bad body and the same password", () => {
    expect(auditOutcome({ ok: true })).toBe("changed");
    expect(auditOutcome({ ok: false, status: 400, detail: "wrong_password" })).toBe("wrong_password");
    expect(auditOutcome({ ok: false, status: 400, detail: "password_same" })).toBeNull();
    expect(auditOutcome({ ok: false, status: 400, detail: "invalid_body" })).toBeNull();
  });

  it("sends the passwords only to the Cognito API of the token's own issuer", () => {
    expect(cognitoEndpoint(COGNITO_ISS)).toBe("https://cognito-idp.us-west-1.amazonaws.com/");
    expect(cognitoEndpoint("https://evil.example/us-west-1_x")).toBeNull();
    expect(cognitoEndpoint("https://cognito-idp.us-west-1.amazonaws.com.evil.example/p")).toBeNull();
  });

  it("maps Cognito errors to stable codes", () => {
    expect(mapCognitoError("NotAuthorizedException", "Incorrect username or password.").detail).toBe("wrong_password");
    expect(mapCognitoError("com.amazon#NotAuthorizedException", "Access Token has been revoked").detail).toBe("confirm_again");
    expect(mapCognitoError("InvalidPasswordException", "Password did not conform").detail).toBe("password_rejected");
    expect(mapCognitoError("LimitExceededException", "").status).toBe(429);
    expect(mapCognitoError("TooManyRequestsException", "").detail).toBe("try_later");
    expect(mapCognitoError("UserNotFoundException", "").detail).toBe("confirm_again");
    expect(mapCognitoError("InternalErrorException", "").detail).toBe("unavailable");
  });

  it("calls ChangePassword with the step-up token and maps the answer", async () => {
    const fetchImpl = vi.fn(async () => Response.json({}));
    const body = { current: "old passphrase one", next: "new passphrase two" };
    expect(await changePassword(COGNITO_ISS, "tok", body, fetchImpl)).toEqual({ ok: true });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://cognito-idp.us-west-1.amazonaws.com/");
    expect(new Headers(init.headers).get("x-amz-target")).toBe("AWSCognitoIdentityProviderService.ChangePassword");
    expect(JSON.parse(String(init.body))).toEqual({ AccessToken: "tok", PreviousPassword: body.current, ProposedPassword: body.next });
    const wrong = vi.fn(async () => Response.json({ __type: "NotAuthorizedException", message: "Incorrect username or password." }, { status: 400 }));
    expect(await changePassword(COGNITO_ISS, "tok", body, wrong)).toMatchObject({ detail: "wrong_password" });
    const down = vi.fn(async () => {
      throw new Error("network");
    });
    expect(await changePassword(COGNITO_ISS, "tok", body, down)).toMatchObject({ status: 502, detail: "unavailable" });
    expect(await changePassword("https://evil.example/x", "tok", body, fetchImpl)).toMatchObject({ detail: "confirm_again" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("step-up routes", () => {
  it("start needs a live session and opens managed login with the scope and prompt=login", () => {
    const anon = startRoute(request("/auth/password/start"));
    expect(anon.headers.get("location")).toBe(`${ORIGIN}/auth/refresh?next=%2Fsettings%2Fpassword`);
    const res = startRoute(request("/auth/password/start", { cookie: everyday() }));
    const url = new URL(res.headers.get("location")!);
    expect(url.origin).toBe("https://auth.example.test");
    expect(url.searchParams.get("prompt")).toBe("login");
    expect(url.searchParams.get("scope")).toContain(SELF_SERVICE_SCOPE);
    expect(cookieHeader(res)).toContain(cookieNames(cfg).tx);
    const state = url.searchParams.get("state")!;
    expect(state.startsWith(STEP_UP_STATE_PREFIX)).toBe(true);
    expect(isStepUpState(state)).toBe(true);
    expect(isStepUpState("plain-state")).toBe(false);
    const sealed = readTx(cfg, jar({ name: cookieNames(cfg).tx, value: cookieHeader(res).split("=").slice(1).join("=") }));
    expect(sealed?.p).toBe("password");
    expect(Math.abs((sealed?.t ?? 0) - now())).toBeLessThanOrEqual(2);
  });

  async function stepUpRound(tokenClaims: Record<string, unknown>, sessionSub = "sub-1", refreshToken = "rt-step") {
    const session = everyday(sessionSub);
    const start = startRoute(request("/auth/password/start", { cookie: session }));
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls.push(String(url));
        if (String(url).endsWith("/oauth2/revoke")) return new Response(null, { status: 200 });
        return Response.json({ access_token: fakeAccessToken({ sid: SID, ...tokenClaims }), refresh_token: refreshToken, expires_in: 1800 });
      }),
    );
    const res = await callback(request(`/auth/callback?code=abc&state=${state}`, { cookie: `${session}; ${cookieHeader(start)}` }));
    return { res, calls };
  }

  it("callback keeps a good step-up in its own cookie and never touches the everyday session", async () => {
    const { res, calls } = await stepUpRound({ scope: `openid ${SELF_SERVICE_SCOPE}`, auth_time: now(), iss: COGNITO_ISS });
    expect(res.headers.get("location")).toBe(`${ORIGIN}/settings/password`);
    const set = res.headers.getSetCookie().join("\n");
    expect(set).toContain(`${cookieNames(cfg).stepUp}=`);
    expect(set).not.toContain(`${cookieNames(cfg).session}=`);
    expect(calls.some((u) => u.endsWith("/oauth2/revoke"))).toBe(false);
    const sealed = setCookieJar(res);
    expect(readStepUp(cfg, sealed, "sub-1")?.iss).toBe(COGNITO_ISS);
    expect(readStepUp(cfg, sealed, "sub-1")?.rt).toBe("rt-step");
  });

  it("callback sets two cookies under the limit with Cognito-sized tokens and logs their sizes (AA-1397)", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const pad = "a".repeat(900);
    const rt = "eyJjdHkiOiJKV1QiLCJlbmMiOiJBMjU2R0NNIiwiYWxnIjoiUlNBLU9BRVAifQ." + "r".repeat(2000);
    const { res } = await stepUpRound({ scope: `openid ${SELF_SERVICE_SCOPE}`, auth_time: now(), iss: COGNITO_ISS, pad }, "sub-1", rt);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/settings/password`);
    const set = res.headers.getSetCookie().filter((c) => !/Max-Age=0/i.test(c)).map((c) => c.split(";")[0]);
    expect(set.map((c) => c.split("=")[0]).sort()).toEqual([cookieNames(cfg).stepUp, cookieNames(cfg).stepUpRefresh].sort());
    for (const c of set) expect(Buffer.byteLength(c)).toBeLessThanOrEqual(STEP_UP_COOKIE_MAX_BYTES);
    expect(readStepUp(cfg, setCookieJar(res), "sub-1")?.rt).toBe(rt);
    const line = info.mock.calls.map((a) => String(a[0])).find((l) => l.includes("crm_web_password_step_up"))!;
    const logged = JSON.parse(line) as { outcome: string; bytes: number[] };
    expect(logged.outcome).toBe("ok");
    expect(logged.bytes).toHaveLength(2);
    expect(line).not.toContain(pad);
    info.mockRestore();
  });

  it("callback refuses a step-up whose cookie would pass the limit, revokes it and logs the real outcome", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const { res, calls } = await stepUpRound({ scope: SELF_SERVICE_SCOPE, auth_time: now(), iss: COGNITO_ISS, pad: "a".repeat(3500) });
    expect(res.headers.get("location")).toBe(`${ORIGIN}/settings/password?confirm=failed`);
    expect(res.headers.getSetCookie().some((c) => c.startsWith(`${cookieNames(cfg).stepUp}=`) && !/Max-Age=0/i.test(c))).toBe(false);
    expect(calls.filter((u) => u.endsWith("/oauth2/revoke"))).toHaveLength(1);
    const logged = info.mock.calls.map((a) => String(a[0])).join("\n");
    expect(logged).toContain('"outcome":"cookie_too_large"');
    expect(logged).not.toContain('"outcome":"ok"');
    info.mockRestore();
  });

  it("callback refuses a step-up of another person, without the scope or not fresh, and revokes its tokens", async () => {
    for (const [claims, sessionSub] of [
      [{ sub: "sub-2", scope: SELF_SERVICE_SCOPE, auth_time: now() }, "sub-1"],
      [{ scope: "openid", auth_time: now() }, "sub-1"],
      [{ scope: SELF_SERVICE_SCOPE, auth_time: now() - 3600 }, "sub-1"],
    ] as const) {
      const { res, calls } = await stepUpRound(claims, sessionSub);
      expect(res.headers.get("location")).toBe(`${ORIGIN}/settings/password?confirm=failed`);
      expect(res.headers.getSetCookie().join("\n")).not.toContain(`${cookieNames(cfg).stepUp}=ey`);
      expect(cookieHeader(res)).toBe("");
      expect(calls.filter((u) => u.endsWith("/oauth2/revoke"))).toHaveLength(1);
    }
  });

  it("callback refuses a fresh step-up token without a Cognito session id and revokes it (AA-1399)", async () => {
    const { res, calls } = await stepUpRound({ scope: SELF_SERVICE_SCOPE, auth_time: now(), iss: COGNITO_ISS, sid: undefined });
    expect(res.headers.get("location")).toBe(`${ORIGIN}/settings/password?confirm=failed`);
    expect(res.headers.getSetCookie().join("\n")).not.toContain(`${cookieNames(cfg).stepUp}=ey`);
    expect(calls.filter((u) => u.endsWith("/oauth2/revoke"))).toHaveLength(1);
  });

  it("callback refuses a step-up whose sign-in predates the attempt, even within 5 minutes", async () => {
    const { res, calls } = await stepUpRound({ scope: SELF_SERVICE_SCOPE, auth_time: now() - 120 });
    expect(res.headers.get("location")).toBe(`${ORIGIN}/settings/password?confirm=failed`);
    expect(res.headers.getSetCookie().join("\n")).not.toContain(`${cookieNames(cfg).stepUp}=ey`);
    expect(calls.filter((u) => u.endsWith("/oauth2/revoke"))).toHaveLength(1);
  });

  async function stepUpError(query: (state: string) => string, withTx = true) {
    const session = everyday();
    const start = startRoute(request("/auth/password/start", { cookie: session }));
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const fetchSpy = vi.fn(async () => new Response(null, { status: 500 }));
    vi.stubGlobal("fetch", fetchSpy);
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const cookie = withTx ? `${session}; ${cookieHeader(start)}` : session;
    const res = await callback(request(`/auth/callback?${query(state)}`, { cookie }));
    const logged = info.mock.calls.map((a) => String(a[0])).join("\n");
    info.mockRestore();
    return { res, fetchSpy, logged };
  }

  it("a step-up refused by Cognito, missing its attempt or with another state goes back to the page, still signed in", async () => {
    for (const [query, withTx, outcome] of [
      [(st: string) => `error=invalid_scope&state=${st}`, true, "provider_error"],
      [(st: string) => `error=access_denied&state=${st}`, true, "provider_error"],
      [(st: string) => `code=abc&state=${st}x`, true, "state_mismatch"],
      [(st: string) => `state=${st}`, true, "params_missing"],
      [(st: string) => `code=abc&state=${st}`, false, "tx_missing"],
    ] as const) {
      const { res, fetchSpy, logged } = await stepUpError(query, withTx);
      expect(res.headers.get("location")).toBe(`${ORIGIN}/settings/password?confirm=failed`);
      const set = res.headers.getSetCookie();
      // The everyday session and refresh cookies are left alone; only the step-up attempt (if any) is expired.
      expect(set.some((c) => c.startsWith(`${cookieNames(cfg).session}=`))).toBe(false);
      expect(set.some((c) => c.startsWith(`${cookieNames(cfg).refresh}=`))).toBe(false);
      expect(set.every((c) => c.startsWith(`${cookieNames(cfg).tx}=;`))).toBe(true);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(logged).toContain(`"outcome":"${outcome}"`);
    }
  });

  it("a stray step-up state does not end an everyday attempt in progress", async () => {
    const tx = txCookie(cfg, { state: "everyday-state", verifier: "v".repeat(48), nonce: "n", next: "/clients" });
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const res = await callback(request(`/auth/callback?code=abc&state=${STEP_UP_STATE_PREFIX}forged`, { cookie: `${tx.name}=${tx.value}` }));
    expect(res.headers.get("location")).toBe(`${ORIGIN}/settings/password?confirm=failed`);
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it("an everyday sign-in refused by Cognito still ends with the signed-out page", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const tx = txCookie(cfg, { state: "everyday-state", verifier: "v".repeat(48), nonce: "n", next: "/clients" });
    const res = await callback(request(`/auth/callback?error=access_denied&state=everyday-state`, { cookie: `${tx.name}=${tx.value}` }));
    expect(res.headers.get("location")).toBe(`${ORIGIN}/signed-out?reason=failed`);
  });

  it("an everyday sign-in whose token carries the self-service scope is refused", async () => {
    const { GET: signIn } = await import("@/app/auth/sign-in/route");
    const start = signIn(request("/auth/sign-in?next=/clients"));
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const revoked: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).endsWith("/oauth2/revoke")) {
          revoked.push(String(url));
          return new Response(null, { status: 200 });
        }
        return Response.json({ access_token: fakeAccessToken({ scope: `openid ${SELF_SERVICE_SCOPE}` }), refresh_token: "rt", expires_in: 1800 });
      }),
    );
    const res = await callback(request(`/auth/callback?code=abc&state=${state}`, { cookie: cookieHeader(start) }));
    expect(readSession(cfg, jar(...res.headers.getSetCookie().map((c) => ({ name: c.split("=")[0], value: c.split(";")[0].split("=").slice(1).join("=") }))))).toBeNull();
    expect(revoked).toHaveLength(1);
  });

  it("status says whether this browser holds a live step-up for the signed-in person", async () => {
    expect((await statusRoute(request("/auth/password/status"))).status).toBe(401);
    const none = await statusRoute(request("/auth/password/status", { cookie: everyday() }));
    expect(await none.json()).toEqual({ confirmed: false, expiresAt: null });
    const c = stepUp();
    const yes = await statusRoute(request("/auth/password/status", { cookie: `${everyday()}; ${hdr(c)}` }));
    const body = (await yes.json()) as { confirmed: boolean; expiresAt: number };
    expect(body.confirmed).toBe(true);
    expect(JSON.stringify(body)).not.toContain("step-up");
  });

  function changeRequest(cookie: string, body: unknown, headers: Record<string, string> = SAME_ORIGIN) {
    return request("/auth/password/change", { method: "POST", cookie, headers, body: JSON.stringify(body) });
  }

  it("change is same-origin only and needs the session and a step-up of the same person", async () => {
    const c = stepUp();
    const both = `${everyday()}; ${hdr(c)}`;
    const body = { current: "old passphrase one", next: "new passphrase two" };
    const foreign = await changeRoute(changeRequest(both, body, { origin: "https://evil.example", "content-type": "application/json" }));
    expect(foreign.status).toBe(403);
    expect((await changeRoute(changeRequest(`${hdr(c)}`, body))).status).toBe(401);
    const noStep = await changeRoute(changeRequest(everyday(), body));
    expect(noStep.status).toBe(401);
    expect(await noStep.json()).toEqual({ detail: "confirm_again" });
    const otherPerson = await changeRoute(changeRequest(`${everyday("sub-2")}; ${hdr(c)}`, body));
    expect(otherPerson.status).toBe(401);
    // No agency picked yet: refused, since the attempt could not be audited.
    const noAgency = await changeRoute(changeRequest(`${everyday("sub-1", null)}; ${hdr(c)}`, body));
    expect(noAgency.status).toBe(409);
    expect(await noAgency.json()).toEqual({ detail: "agency_needed" });
    expect((await changeRoute(changeRequest(both, { current: "x" }))).status).toBe(400);
  });

  it("change calls Cognito, records the outcome, revokes the step-up and clears its cookie", async () => {
    const c = stepUp();
    const both = `${everyday()}; ${hdr(c)}`;
    const calls: { url: string; body: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url: String(url), body: String(init?.body ?? "") });
        if (String(url).includes("cognito-idp")) return Response.json({});
        if (String(url).endsWith("/oauth2/revoke")) return new Response(null, { status: 200 });
        return Response.json({ recorded: true });
      }),
    );
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const res = await changeRoute(changeRequest(both, { current: "old passphrase one", next: "new passphrase two" }));
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie().join("\n")).toMatch(new RegExp(`${cookieNames(cfg).stepUp}=;.*Max-Age=0`, "i"));
    expect(calls.map((x) => new URL(x.url).pathname)).toEqual(["/", "/crm/v1/audit/password-change", "/oauth2/revoke"]);
    expect(JSON.parse(calls[1].body)).toEqual({ outcome: "changed" });
    const logged = log.mock.calls.map((a) => String(a[0])).join("\n");
    expect(logged).toContain('"outcome":"changed"');
    expect(logged).not.toContain("passphrase");
    log.mockRestore();
  });

  it("change refuses a common password without calling Cognito and records the refusal", async () => {
    const c = stepUp();
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(String(url));
        return Response.json({ recorded: true });
      }),
    );
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const res = await changeRoute(changeRequest(`${everyday()}; ${hdr(c)}`, { current: "old passphrase one", next: "qwertyuiop1234" }));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ detail: "password_common" });
    expect(urls.map((u) => new URL(u).pathname)).toEqual(["/crm/v1/audit/password-change"]);
    expect(res.headers.getSetCookie().join("\n")).not.toContain(cookieNames(cfg).stepUp);
  });

  it("end revokes the step-up and clears its cookie, also after its access token expired", async () => {
    const revoked: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        revoked.push(String(init?.body ?? ""));
        return new Response(null, { status: 200 });
      }),
    );
    const c = stepUp("sub-1", now() + 10);
    const res = await endRoute(request("/auth/password/end", { method: "POST", cookie: `${hdr(c)}`, headers: SAME_ORIGIN }));
    expect(await res.json()).toEqual({ ok: true, hadStepUp: true });
    expect(revoked[0]).toContain("token=step-up-rt");
    const foreign = await endRoute(request("/auth/password/end", { method: "POST", cookie: `${hdr(c)}`, headers: { origin: "https://evil.example" } }));
    expect(foreign.status).toBe(403);
  });

  it("the audit call is a server-only route, never a browser one", () => {
    expect(SERVER_ONLY_ROUTES.some((r) => r.method === "POST" && r.pattern.test("audit/password-change"))).toBe(true);
  });
});

describe("form helpers", () => {
  it("checks the two new passwords before sending and maps every refusal", () => {
    expect(localProblem("a", "b", "c")).toBe("password.mismatch");
    expect(localProblem("a", "a", "a")).toBe("password.same");
    expect(localProblem("a", "b", "b")).toBeNull();
    expect(refusalKey("wrong_password")).toBe("password.wrong");
    expect(refusalKey("password_common")).toBe("password.common");
    expect(refusalKey("sign_in_again")).toBe("password.confirmAgain");
    expect(refusalKey("something")).toBe("error.api");
    expect(minutesLeft(1000, 1000 * 1000)).toBe(1);
    expect(minutesLeft(1000 + 600, 1000 * 1000)).toBe(10);
  });
});
