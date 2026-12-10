// AA-1397 (root ADR 0006b amendment A2): the authenticator reset in the CRM web.
// - Settings > Your password: a member who still has the old app replaces it with the step-up token (Cognito
//   AssociateSoftwareToken, then VerifySoftwareToken with a code of the new app); one audit row per verify attempt
//   through the server-only API route; a replacement ends the step-up.
// - Team page: the owner's reset is one browser route on the BFF allow-list.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as resetRoute } from "@/app/auth/password/authenticator/route";
import { groupedKey, resetRefusalKey } from "@/components/settings/AuthenticatorResetPanel";
import { mapResetError, otpauthUri, parseCode, resetAuditOutcome, startReplacement, verifyReplacement } from "@/lib/authenticatorReset";
import { BFF_ROUTES, SERVER_ONLY_ROUTES } from "@/lib/bff";
import { MESSAGES } from "@/lib/i18n";
import { stepUpCookies } from "@/lib/passwordStepUp";
import { cookieNames, refreshCookie, sessionCookie } from "@/lib/session";
import { TEAM_ERRORS } from "@/lib/team";
import { fakeAccessToken, testConfig } from "./helpers";

const ORIGIN = "https://partner.example.test";
const COGNITO_ISS = "https://cognito-idp.us-west-1.amazonaws.com/us-west-1_Test123";
const SAME_ORIGIN = { origin: ORIGIN, "sec-fetch-site": "same-origin", "content-type": "application/json" };
const ID = "3f8a1c2e-1b2c-4d5e-8f90-123456789abc";
let cfg = testConfig();

beforeEach(() => {
  cfg = testConfig();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const now = () => Math.floor(Date.now() / 1000);

function everyday(sub = "sub-1", tid: string | null = "tenant-a"): string {
  const s = sessionCookie(cfg, { at: fakeAccessToken({ sub }), atExp: now() + 1200, iss: "i", sub, cid: "c", tid });
  const r = refreshCookie(cfg, "rt-1", sub);
  return `${s.name}=${s.value}; ${r.name}=${r.value}`;
}

function stepUp(sub = "sub-1"): string {
  return stepUpCookies(cfg, { at: "step-up-at", atExp: now() + 1800, rt: "step-up-rt", sub, iss: COGNITO_ISS, authTime: now() })
    .map((c) => `${c.name}=${c.value}`)
    .join("; ");
}

const START = { action: "start" };
const VERIFY = { action: "verify", code: "123 456" };

function post(cookie: string, body: unknown = START, headers: Record<string, string> = SAME_ORIGIN) {
  const h = new Headers(headers);
  h.set("host", "partner.example.test");
  if (cookie) h.set("cookie", cookie);
  return new NextRequest(`${ORIGIN}/auth/password/authenticator`, { method: "POST", headers: h, body: JSON.stringify(body) });
}

type Call = { url: string; target: string | null; body: string };

function stubFetch(answers: Record<string, () => Response> = {}): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const target = new Headers(init?.headers).get("X-Amz-Target");
      calls.push({ url: String(url), target, body: String(init?.body ?? "") });
      const name = target?.split(".").pop() ?? "";
      if (answers[name]) return answers[name]();
      if (String(url).endsWith("/oauth2/revoke")) return new Response(null, { status: 200 });
      if (name === "AssociateSoftwareToken") return Response.json({ SecretCode: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP" });
      if (name === "VerifySoftwareToken") return Response.json({ Status: "SUCCESS" });
      if (target) return Response.json({});
      return Response.json({ recorded: true });
    }),
  );
  return calls;
}

describe("startReplacement / verifyReplacement", () => {
  it("asks Cognito for a new secret with the step-up token, then verifies a code and keeps TOTP preferred", async () => {
    const calls = stubFetch();
    expect(await startReplacement(COGNITO_ISS, "tok")).toEqual({ ok: true, secret: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP" });
    expect(await verifyReplacement(COGNITO_ISS, "tok", "123456")).toEqual({ ok: true });
    expect(calls.map((c) => c.target)).toEqual([
      "AWSCognitoIdentityProviderService.AssociateSoftwareToken",
      "AWSCognitoIdentityProviderService.VerifySoftwareToken",
      "AWSCognitoIdentityProviderService.SetUserMFAPreference",
    ]);
    expect(calls[0].url).toBe("https://cognito-idp.us-west-1.amazonaws.com/");
    expect(JSON.parse(calls[0].body)).toEqual({ AccessToken: "tok" });
    expect(JSON.parse(calls[1].body)).toEqual({ AccessToken: "tok", UserCode: "123456", FriendlyDeviceName: "AA Partner" });
    // Never TOTP off: Cognito refuses it while the pool requires MFA.
    expect(JSON.parse(calls[2].body)).toEqual({ AccessToken: "tok", SoftwareTokenMfaSettings: { Enabled: true, PreferredMfa: true } });
  });

  it("a code that does not match is wrong_code; refusals map; never a host that is not the token's Cognito", async () => {
    stubFetch({ VerifySoftwareToken: () => Response.json({ __type: "EnableSoftwareTokenMFAException" }, { status: 400 }) });
    expect(await verifyReplacement(COGNITO_ISS, "tok", "123456")).toEqual({ ok: false, status: 400, detail: "wrong_code" });
    stubFetch({ VerifySoftwareToken: () => Response.json({ Status: "ERROR" }) });
    const error = await verifyReplacement(COGNITO_ISS, "tok", "123456");
    expect(error).toMatchObject({ detail: "wrong_code" });
    expect(resetAuditOutcome(error)).toBe("wrong_code");
    stubFetch({ AssociateSoftwareToken: () => Response.json({ __type: "NotAuthorizedException" }, { status: 400 }) });
    expect(await startReplacement(COGNITO_ISS, "tok")).toEqual({ ok: false, status: 401, detail: "confirm_again" });
    stubFetch({ AssociateSoftwareToken: () => Response.json({}) });
    expect(await startReplacement(COGNITO_ISS, "tok")).toMatchObject({ detail: "reset_failed" });
    const none = stubFetch();
    expect(await startReplacement("https://evil.example/pool", "tok")).toMatchObject({ detail: "confirm_again" });
    expect(await verifyReplacement("https://evil.example/pool", "tok", "123456")).toMatchObject({ detail: "confirm_again" });
    expect(none).toEqual([]);
    expect(mapResetError("com.amazonaws#TooManyRequestsException").detail).toBe("try_later");
    expect(mapResetError("CodeMismatchException").detail).toBe("wrong_code");
    expect(mapResetError("InvalidParameterException").detail).toBe("reset_failed");
    expect(mapResetError("").detail).toBe("unavailable");
  });

  it("a code is 6 digits (spaces dropped) and the key URI names AA Partner", () => {
    expect(parseCode(" 123 456 ")).toBe("123456");
    for (const bad of ["12345", "1234567", "12a456", 123456, null]) expect(parseCode(bad)).toBeNull();
    expect(otpauthUri("ABC DEF", "lan@agency.example")).toBe(
      "otpauth://totp/AA%20Partner%3Alan%40agency.example?secret=ABC%20DEF&issuer=AA%20Partner",
    );
    expect(otpauthUri("ABC")).toBe("otpauth://totp/AA%20Partner?secret=ABC&issuer=AA%20Partner");
    expect(groupedKey("JBSWY3DPEHPK3PXP")).toBe("JBSW Y3DP EHPK 3PXP");
  });
});

describe("POST /auth/password/authenticator", () => {
  it("is same-origin only and needs the session, an agency and a step-up of the same person", async () => {
    stubFetch();
    expect((await resetRoute(post(`${everyday()}; ${stepUp()}`, START, { origin: "https://evil.example" }))).status).toBe(403);
    expect((await resetRoute(post(stepUp()))).status).toBe(401);
    const noStep = await resetRoute(post(everyday()));
    expect((await noStep.json()) as unknown).toEqual({ detail: "confirm_again" });
    expect((await resetRoute(post(`${everyday("sub-2")}; ${stepUp()}`))).status).toBe(401);
    const noAgency = await resetRoute(post(`${everyday("sub-1", null)}; ${stepUp()}`));
    expect(noAgency.status).toBe(409);
    for (const bad of [{}, { action: "verify" }, { action: "verify", code: "12" }, { action: "other" }]) {
      expect((await resetRoute(post(`${everyday()}; ${stepUp()}`, bad))).status).toBe(400);
    }
  });

  it("start answers the secret and its key URI, writes no audit row and keeps the step-up", async () => {
    const calls = stubFetch();
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const res = await resetRoute(post(`${everyday()}; ${stepUp()}`, START));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { secret: string; uri: string };
    expect(body.secret).toBe("JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP");
    expect(body.uri.startsWith("otpauth://totp/AA%20Partner")).toBe(true);
    expect(calls.some((c) => c.url.endsWith("/crm/v1/audit/authenticator-reset"))).toBe(false);
    expect(res.headers.getSetCookie()).toEqual([]);
    const logged = log.mock.calls.map((a) => String(a[0])).join("\n");
    expect(logged).toContain('"outcome":"started"');
    expect(logged).not.toContain("JBSWY3DP");
  });

  it("verify replaces, records the outcome, revokes the step-up and clears both step-up cookies", async () => {
    const calls = stubFetch();
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const res = await resetRoute(post(`${everyday()}; ${stepUp()}`, VERIFY));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const audit = calls.find((c) => c.url.endsWith("/crm/v1/audit/authenticator-reset"));
    expect(audit && JSON.parse(audit.body)).toEqual({ outcome: "reset" });
    expect(calls.some((c) => c.url.endsWith("/oauth2/revoke") && c.body.includes("step-up-rt"))).toBe(true);
    const cleared = res.headers.getSetCookie().filter((c) => /Max-Age=0/i.test(c)).map((c) => c.split("=")[0]);
    expect(cleared.sort()).toEqual([cookieNames(cfg).stepUp, cookieNames(cfg).stepUpRefresh].sort());
    const logged = log.mock.calls.map((a) => String(a[0])).join("\n");
    expect(logged).toContain('"event":"crm_web_authenticator_replace"');
    expect(logged).toContain('"outcome":"reset"');
    expect(logged).not.toContain("step-up-at");
    expect(logged).not.toContain("123456");
  });

  it("a wrong code is recorded and keeps the step-up", async () => {
    const calls = stubFetch({ VerifySoftwareToken: () => Response.json({ __type: "CodeMismatchException" }, { status: 400 }) });
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const res = await resetRoute(post(`${everyday()}; ${stepUp()}`, VERIFY));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ detail: "wrong_code" });
    const audit = calls.find((c) => c.url.endsWith("/crm/v1/audit/authenticator-reset"));
    expect(audit && JSON.parse(audit.body)).toEqual({ outcome: "wrong_code" });
    expect(calls.some((c) => c.target?.endsWith("SetUserMFAPreference"))).toBe(false);
    expect(res.headers.getSetCookie()).toEqual([]);
  });
});

describe("routes, words and errors", () => {
  it("the owner's reset is a browser route and the own-reset record is server only", () => {
    expect(BFF_ROUTES.some((r) => r.method === "POST" && r.pattern.test(`team/members/${ID}/authenticator-reset`))).toBe(true);
    expect(BFF_ROUTES.some((r) => r.pattern.test("audit/authenticator-reset"))).toBe(false);
    expect(SERVER_ONLY_ROUTES.some((r) => r.method === "POST" && r.pattern.test("audit/authenticator-reset"))).toBe(true);
  });

  it("every refusal of the API and of the web has words, in English and Vietnamese", () => {
    for (const code of ["self_reset", "member_not_active", "not_partner_account", "account_not_found", "reset_not_configured", "reset_failed"]) {
      expect((TEAM_ERRORS as readonly string[]).includes(code), code).toBe(true);
      expect(MESSAGES.en[`team.error.${code}` as keyof typeof MESSAGES.en], code).toBeTruthy();
      expect(MESSAGES.vi[`team.error.${code}` as keyof typeof MESSAGES.vi], code).toBeTruthy();
    }
    expect(resetRefusalKey("wrong_code")).toBe("authenticator.wrongCode");
    expect(resetRefusalKey("confirm_again")).toBe("authenticator.confirmAgain");
    expect(resetRefusalKey("try_later")).toBe("authenticator.tryLater");
    expect(resetRefusalKey("anything")).toBe("authenticator.failed");
  });
});
