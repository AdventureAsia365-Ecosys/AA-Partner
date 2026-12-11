// AA-1276 (root ADR 0006f amendment A1, tech lead decision D10 = a, S311): an invited member chooses their FIRST
// password on the join page, checked against the common-password list before Cognito is called. Covers the setting
// (WEB_FIRST_PASSWORD_CHECK, on when unset) and the Cognito Region, the local refusals, the Cognito calls
// (InitiateAuth USER_AUTH + NEW_PASSWORD_REQUIRED) and their friendly errors, POST /join/password (cookie resealed
// without the one-time password, double submit, one outcome-only log line), the page in both setting states, and
// GET /join/sign-in (managed login with login_hint). Invented names and addresses only.
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as passwordRoute } from "@/app/join/password/route";
import { GET as joinSignIn } from "@/app/join/sign-in/route";
import { firstPasswordKey, firstPasswordProblem } from "@/components/FirstPasswordForm";
import { firstPasswordEnabled, loadConfig } from "@/lib/config";
import {
  localFirstRefusal, mapFirstPasswordError, parseFirstPassword, secretHash, setFirstPassword, userPoolEndpoint,
} from "@/lib/firstPassword";
import { isPublicPartnerPath } from "@/lib/hosts";
import { MESSAGES, type MessageKey } from "@/lib/i18n";
import { claimCookie, claimStep, inviteCookie, inviteCookieNames, openClaim, passwordSetCookie, type ClaimResult } from "@/lib/invite";
import { cookieNames, readTx } from "@/lib/session";
import { ENV, testConfig } from "./helpers";

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined) }),
  headers: async () => new Headers({ host: "partner.example.test" }),
}));
const { default: JoinInvitePage } = await import("@/app/join/invite/page");

const ORIGIN = "https://partner.example.test";
const SAME_ORIGIN = { origin: ORIGIN, "sec-fetch-site": "same-origin", "content-type": "application/json" };
const REGION = "us-west-2";
const TOKEN = "F".repeat(20) + "p_q-" + "3".repeat(19);
const EMAIL = "lan@saffron-trails.example";
// Built at run time so no password-looking literal sits in the source.
const TEMPORARY = ["Tmp", "Once", "7x"].join("-") + "Qz9!";
const STRONG = ["violet", "harbour", "lantern", "drift"].join(" ") + " 42";
const COMMON = "qwertyuiop1234"; // on the list, 14 characters (tests/aa1276PasswordChange.test.ts)

const enabled = () => testConfig({ AWS_REGION: REGION });
let cfg = enabled();
const claim: ClaimResult = { state: "created", email: EMAIL, temporaryPassword: TEMPORARY, agency: "Saffron Trails", role: "agent" };

beforeEach(() => {
  cfg = enabled();
  jar.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Call = { target: string; body: Record<string, unknown>; url: string };

/** A fake Cognito user-pool API: answers by X-Amz-Target in order; records every call. */
function fakeCognito(answers: Array<[number, Record<string, unknown>]>) {
  const calls: Call[] = [];
  const impl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const target = String((init?.headers as Record<string, string>)["X-Amz-Target"]).split(".").pop() ?? "";
    calls.push({ target, body: JSON.parse(String(init?.body)), url: String(url) });
    const next = answers.shift();
    if (!next) throw new Error("unexpected Cognito call");
    return Response.json(next[1], { status: next[0] });
  });
  return { calls, impl: impl as unknown as typeof fetch };
}

const NEW_PASSWORD: [number, Record<string, unknown>] = [200, { ChallengeName: "NEW_PASSWORD_REQUIRED", Session: "s1" }];
const MFA_SETUP: [number, Record<string, unknown>] = [200, { ChallengeName: "MFA_SETUP", Session: "s2" }];
const err = (type: string, message = ""): [number, Record<string, unknown>] => [400, { __type: type, message }];

function cookiesFor(c: ClaimResult | null = claim): string {
  const parts = [inviteCookie(cfg, TOKEN)];
  if (c) parts.push(c.passwordSet ? passwordSetCookie(cfg, c, TOKEN) : claimCookie(cfg, c, TOKEN));
  return parts.map((p) => `${p.name}=${p.value}`).join("; ");
}

function post(body: unknown, cookie = cookiesFor(), headers: Record<string, string> = SAME_ORIGIN) {
  const h = new Headers(headers);
  h.set("host", "partner.example.test");
  h.set("cookie", cookie);
  return new NextRequest(`${ORIGIN}/join/password`, { method: "POST", headers: h, body: JSON.stringify(body) });
}

describe("the setting and the Region", () => {
  it("is on when WEB_FIRST_PASSWORD_CHECK is unset, off only with false", () => {
    expect(loadConfig({ ...ENV, AWS_REGION: REGION }).firstPasswordCheck).toBe(true);
    expect(loadConfig({ ...ENV, AWS_REGION: REGION, WEB_FIRST_PASSWORD_CHECK: "true" }).firstPasswordCheck).toBe(true);
    expect(loadConfig({ ...ENV, AWS_REGION: REGION, WEB_FIRST_PASSWORD_CHECK: "FALSE" }).firstPasswordCheck).toBe(false);
  });

  it("reads the Region ECS sets (AWS_REGION, else AWS_DEFAULT_REGION); needs one to be enabled", () => {
    expect(loadConfig({ ...ENV, AWS_REGION: REGION }).cognitoRegion).toBe(REGION);
    expect(loadConfig({ ...ENV, AWS_DEFAULT_REGION: "eu-central-1" }).cognitoRegion).toBe("eu-central-1");
    expect(loadConfig({ ...ENV, AWS_REGION: "not a region" }).cognitoRegion).toBe("");
    expect(firstPasswordEnabled(loadConfig({ ...ENV }))).toBe(false);
    expect(firstPasswordEnabled(loadConfig({ ...ENV, AWS_REGION: REGION }))).toBe(true);
    expect(firstPasswordEnabled(loadConfig({ ...ENV, AWS_REGION: REGION, WEB_FIRST_PASSWORD_CHECK: "false" }))).toBe(false);
    expect(firstPasswordEnabled(loadConfig({ ...ENV, AWS_REGION: REGION, COGNITO_CLIENT_SECRET: "" }))).toBe(false);
    expect(userPoolEndpoint(REGION)).toBe(`https://cognito-idp.${REGION}.amazonaws.com/`);
  });
});

describe("checks before Cognito", () => {
  it("refuses two different fields, a short password and a common one, in that order", () => {
    expect(localFirstRefusal({ password: STRONG, repeat: `${STRONG}.` })).toMatchObject({ status: 400, detail: "password_mismatch" });
    expect(localFirstRefusal({ password: "short pass 1", repeat: "short pass 1" })).toMatchObject({ status: 422, detail: "password_short" });
    expect(localFirstRefusal({ password: COMMON, repeat: COMMON })).toMatchObject({ status: 422, detail: "password_common" });
    expect(localFirstRefusal({ password: COMMON.toUpperCase(), repeat: COMMON.toUpperCase() })?.detail).toBe("password_common");
    expect(localFirstRefusal({ password: STRONG, repeat: STRONG })).toBeNull();
  });

  it("reads two untrimmed strings, nothing else", () => {
    expect(parseFirstPassword({ password: ` ${STRONG}`, repeat: ` ${STRONG}` })).toEqual({ password: ` ${STRONG}`, repeat: ` ${STRONG}` });
    expect(parseFirstPassword({ password: STRONG })).toBeNull();
    expect(parseFirstPassword({ password: "", repeat: "" })).toBeNull();
    expect(parseFirstPassword({ password: "x".repeat(257), repeat: "x".repeat(257) })).toBeNull();
    expect(parseFirstPassword(null)).toBeNull();
  });
});

describe("Cognito: one-time password, then the chosen one", () => {
  it("InitiateAuth USER_AUTH + PASSWORD with SECRET_HASH, then NEW_PASSWORD_REQUIRED; MFA_SETUP means saved", async () => {
    const f = fakeCognito([NEW_PASSWORD, MFA_SETUP]);
    expect(await setFirstPassword(cfg, EMAIL, TEMPORARY, STRONG, f.impl)).toEqual({ ok: true, outcome: "set" });
    const hash = createHmac("sha256", ENV.COGNITO_CLIENT_SECRET).update(EMAIL + ENV.COGNITO_CLIENT_ID).digest("base64");
    expect(secretHash(EMAIL, ENV.COGNITO_CLIENT_ID, ENV.COGNITO_CLIENT_SECRET)).toBe(hash);
    expect(f.calls.map((c) => c.target)).toEqual(["InitiateAuth", "RespondToAuthChallenge"]);
    expect(f.calls[0].url).toBe(`https://cognito-idp.${REGION}.amazonaws.com/`);
    expect(f.calls[0].body).toEqual({
      ClientId: ENV.COGNITO_CLIENT_ID,
      AuthFlow: "USER_AUTH",
      AuthParameters: { USERNAME: EMAIL, PREFERRED_CHALLENGE: "PASSWORD", PASSWORD: TEMPORARY, SECRET_HASH: hash },
    });
    expect(f.calls[1].body).toEqual({
      ClientId: ENV.COGNITO_CLIENT_ID,
      ChallengeName: "NEW_PASSWORD_REQUIRED",
      Session: "s1",
      ChallengeResponses: { USERNAME: EMAIL, NEW_PASSWORD: STRONG, SECRET_HASH: hash },
    });
    // No Admin* call, no authenticator setup: the MFA_SETUP session is dropped.
    expect(f.calls.some((c) => /Admin|SoftwareToken/.test(c.target))).toBe(false);
  });

  it("answers SELECT_CHALLENGE with the password when Cognito asks which factor", async () => {
    const f = fakeCognito([[200, { ChallengeName: "SELECT_CHALLENGE", Session: "s0" }], NEW_PASSWORD, MFA_SETUP]);
    expect((await setFirstPassword(cfg, EMAIL, TEMPORARY, STRONG, f.impl)).ok).toBe(true);
    expect(f.calls[1].body).toMatchObject({ ChallengeName: "SELECT_CHALLENGE", ChallengeResponses: { ANSWER: "PASSWORD", PASSWORD: TEMPORARY } });
  });

  it("an expired one-time password asks for a new invitation (and does not try the chosen one)", async () => {
    const f = fakeCognito([err("NotAuthorizedException", "Temporary password has expired and must be reset by an administrator.")]);
    expect(await setFirstPassword(cfg, EMAIL, TEMPORARY, STRONG, f.impl)).toEqual({ ok: false, status: 410, detail: "temporary_expired" });
    expect(f.calls).toHaveLength(1);
  });

  it("a second submit whose chosen password is already saved goes on to sign-in", async () => {
    const f = fakeCognito([err("NotAuthorizedException", "Incorrect username or password."), MFA_SETUP]);
    expect(await setFirstPassword(cfg, EMAIL, TEMPORARY, STRONG, f.impl)).toEqual({ ok: true, outcome: "already_set" });
    expect(f.calls[1].body).toMatchObject({ AuthParameters: { PASSWORD: STRONG } });
  });

  it("a refused one-time password whose chosen password does not work either: a new invitation", async () => {
    const f = fakeCognito([err("NotAuthorizedException", "Incorrect username or password."), err("NotAuthorizedException", "Incorrect username or password.")]);
    expect((await setFirstPassword(cfg, EMAIL, TEMPORARY, STRONG, f.impl)).ok).toBe(false);
  });

  it("maps throttling, the pool's policy and an outage to friendly refusals", async () => {
    const cases: Array<[Array<[number, Record<string, unknown>]>, string, number]> = [
      [[err("NotAuthorizedException", "Password attempts exceeded")], "try_later", 429],
      [[err("TooManyRequestsException")], "try_later", 429],
      [[NEW_PASSWORD, err("InvalidPasswordException", "Password does not conform to policy")], "password_rejected", 422],
      [[NEW_PASSWORD, err("LimitExceededException")], "try_later", 429],
      [[err("UserNotFoundException")], "temporary_expired", 410],
      [[err("InternalErrorException")], "unavailable", 502],
      [[NEW_PASSWORD, [200, { ChallengeName: "SMS_MFA" }]], "unavailable", 502],
    ];
    for (const [answers, detail, status] of cases) {
      const f = fakeCognito([...answers]);
      expect(await setFirstPassword(cfg, EMAIL, TEMPORARY, STRONG, f.impl), detail).toEqual({ ok: false, status, detail });
    }
    const down = vi.fn(async () => {
      throw new Error("network");
    }) as unknown as typeof fetch;
    expect(await setFirstPassword(cfg, EMAIL, TEMPORARY, STRONG, down)).toMatchObject({ detail: "unavailable" });
    expect(mapFirstPasswordError({ type: "PasswordResetRequiredException", message: "" }).detail).toBe("temporary_expired");
  });
});

describe("POST /join/password", () => {
  it("refuses a cross-site POST before reading anything", async () => {
    const res = await passwordRoute(post({ password: STRONG, repeat: STRONG }, cookiesFor(), { origin: "https://evil.example.test" }));
    expect(res.status).toBe(403);
  });

  it("is closed when the setting is off (the page shows the one-time password)", async () => {
    cfg = testConfig({ AWS_REGION: REGION, WEB_FIRST_PASSWORD_CHECK: "false" });
    const f = fakeCognito([]);
    vi.stubGlobal("fetch", f.impl);
    const res = await passwordRoute(post({ password: STRONG, repeat: STRONG }));
    expect(res.status).toBe(404);
    expect(f.calls).toHaveLength(0);
  });

  it("needs this browser's invitation and its one-time password", async () => {
    expect((await passwordRoute(post({ password: STRONG, repeat: STRONG }, cookiesFor(null)))).status).toBe(409);
    const existing = await passwordRoute(post({ password: STRONG, repeat: STRONG }, cookiesFor({ ...claim, state: "existing", temporaryPassword: null })));
    expect(await existing.json()).toEqual({ detail: "no_temporary_password" });
  });

  it("a common 14+ character password: 422 password_common, Cognito never called, one outcome-only log line", async () => {
    const f = fakeCognito([]);
    vi.stubGlobal("fetch", f.impl);
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const res = await passwordRoute(post({ password: COMMON, repeat: COMMON }));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ detail: "password_common" });
    expect(f.calls).toHaveLength(0);
    expect(info.mock.calls.map((a) => String(a[0]))).toEqual([JSON.stringify({ event: "crm_web_first_password", outcome: "password_common" })]);
    expect(res.headers.getSetCookie().join("\n")).toBe("");
  });

  it("saves the password, reseals the claim WITHOUT the one-time password, logs no secret", async () => {
    const f = fakeCognito([NEW_PASSWORD, MFA_SETUP]);
    vi.stubGlobal("fetch", f.impl);
    const logs: string[] = [];
    for (const level of ["info", "warn", "error", "log"] as const) {
      vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(" ")));
    }
    const res = await passwordRoute(post({ password: STRONG, repeat: STRONG }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, outcome: "set" });
    const set = res.headers.getSetCookie().find((c) => c.startsWith(`${inviteCookieNames(cfg).claim}=`))!;
    const value = set.split(";")[0].split("=").slice(1).join("=");
    const reopened = openClaim(cfg, value, TOKEN);
    expect(reopened).toMatchObject({ state: "created", email: EMAIL, temporaryPassword: null, passwordSet: true, agency: "Saffron Trails" });
    expect(set).toMatch(/Path=\/join/);
    expect(set).toMatch(/HttpOnly/i);
    expect(logs).toEqual([JSON.stringify({ event: "crm_web_first_password", outcome: "set" })]);
    expect(logs.join("\n")).not.toContain(STRONG);
    expect(logs.join("\n")).not.toContain(TEMPORARY);
    expect(logs.join("\n")).not.toContain(EMAIL);
  });

  it("a double submit after the password was saved goes on to sign-in without calling Cognito", async () => {
    const f = fakeCognito([]);
    vi.stubGlobal("fetch", f.impl);
    const res = await passwordRoute(post({ password: STRONG, repeat: STRONG }, cookiesFor({ ...claim, passwordSet: true })));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, outcome: "already_set" });
    expect(f.calls).toHaveLength(0);
  });

  it("answers the friendly refusal codes with their status (expired, throttled) and keeps the cookie", async () => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", fakeCognito([err("NotAuthorizedException", "Temporary password has expired and must be reset by an administrator.")]).impl);
    const expired = await passwordRoute(post({ password: STRONG, repeat: STRONG }));
    expect([expired.status, await expired.json()]).toEqual([410, { detail: "temporary_expired" }]);
    expect(expired.headers.getSetCookie().join("\n")).toBe("");
    vi.stubGlobal("fetch", fakeCognito([err("TooManyFailedAttemptsException")]).impl);
    const throttled = await passwordRoute(post({ password: STRONG, repeat: STRONG }));
    expect([throttled.status, await throttled.json()]).toEqual([429, { detail: "try_later" }]);
    const bad = await passwordRoute(post({ password: STRONG }));
    expect(bad.status).toBe(400);
  });

  it("is a public path of the partner host (no session yet), like the claim", () => {
    expect(isPublicPartnerPath("/join/password")).toBe(true);
    expect(isPublicPartnerPath("/join/sign-in")).toBe(true);
  });
});

describe("the invitation page", () => {
  function claimed(c: ClaimResult) {
    jar.set(inviteCookieNames(cfg).token, inviteCookie(cfg, TOKEN).value);
    const spec = c.passwordSet ? passwordSetCookie(cfg, c, TOKEN) : claimCookie(cfg, c, TOKEN);
    jar.set(spec.name, spec.value);
  }
  const page = async () => renderToStaticMarkup(await JoinInvitePage({ searchParams: Promise.resolve({}) }));

  it("setting on: Choose your password instead of the one-time password, no sign-in link yet", async () => {
    claimed(claim);
    const html = await page();
    expect(html).toContain('data-testid="join-password-form"');
    expect(html).toContain(MESSAGES.en["join.firstPassword.title"]);
    expect(html).toContain('type="password"');
    expect(html).not.toContain(TEMPORARY);
    expect(html).not.toContain('data-testid="join-temporary-password"');
    expect(html).not.toContain('data-testid="join-sign-in"');
  });

  it("setting off: the one-time password and the sign-in link, as before", async () => {
    cfg = testConfig({ AWS_REGION: REGION, WEB_FIRST_PASSWORD_CHECK: "false" });
    claimed(claim);
    const html = await page();
    expect(html).toContain(TEMPORARY);
    expect(html).not.toContain('data-testid="join-password-form"');
    expect(html).toContain('href="/auth/sign-in?next=%2Fjoin%2Faccept"');
  });

  it("after the password was saved: says so and continues to the join sign-in", async () => {
    claimed({ ...claim, passwordSet: true });
    const html = await page();
    expect(html).toContain('data-testid="join-help-passwordSet"');
    expect(html).toContain('href="/join/sign-in"');
    expect(html).not.toContain('data-testid="join-password-form"');
    expect(html).not.toContain(TEMPORARY);
  });
});

describe("GET /join/sign-in", () => {
  function get(cookie: string) {
    return joinSignIn(new NextRequest(`${ORIGIN}/join/sign-in`, { headers: { host: "partner.example.test", cookie } }));
  }

  it("prefills the invited address once the password is saved, back to /join/accept, no prompt=login", () => {
    const res = get(cookiesFor({ ...claim, passwordSet: true }));
    const url = new URL(res.headers.get("location")!);
    expect(url.pathname).toBe("/oauth2/authorize");
    expect(url.searchParams.get("login_hint")).toBe(EMAIL);
    expect(url.searchParams.get("prompt")).toBeNull();
    const tx = res.headers.getSetCookie().find((c) => c.startsWith(`${cookieNames(cfg).tx}=`))!;
    const sealed = tx.split(";")[0].split("=").slice(1).join("=");
    expect(readTx(cfg, { get: (n: string) => (n === cookieNames(cfg).tx ? { value: sealed } : undefined) })?.next).toBe("/join/accept");
  });

  it("without a saved password it is a plain sign-in (no address)", () => {
    const url = new URL(get(cookiesFor(claim)).headers.get("location")!);
    expect(url.searchParams.get("login_hint")).toBeNull();
  });
});

describe("helpers", () => {
  it("claimStep keeps a claim whose password was chosen (no second claim call)", () => {
    expect(claimStep({ ...claim, temporaryPassword: null, passwordSet: true })).toBe("keep");
    expect(claimStep({ ...claim, temporaryPassword: null })).toBe("ask");
  });

  it("the form words every refusal and checks before sending", () => {
    expect(firstPasswordKey("password_common")).toBe("password.common");
    expect(firstPasswordKey("temporary_expired")).toBe("join.firstPassword.expired");
    expect(firstPasswordKey("try_later")).toBe("password.tryLater");
    expect(firstPasswordKey("password_rejected")).toBe("password.rejected");
    expect(firstPasswordKey("whatever")).toBe("join.firstPassword.unavailable");
    expect(firstPasswordProblem("a", "b", 14)).toBe("join.firstPassword.mismatch");
    expect(firstPasswordProblem("abc", "abc", 14)).toBe("join.firstPassword.short");
    expect(firstPasswordProblem(STRONG, STRONG, 14)).toBeNull();
  });

  it("every new text has a Vietnamese version", () => {
    const keys = Object.keys(MESSAGES.en).filter((k) => k.startsWith("join.firstPassword.")) as MessageKey[];
    expect(keys.length).toBeGreaterThanOrEqual(10);
    for (const key of keys) {
      expect(MESSAGES.vi[key], key).toBeTruthy();
      expect(MESSAGES.vi[key]).not.toBe(MESSAGES.en[key]);
    }
  });
});
