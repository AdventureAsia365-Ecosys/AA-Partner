// AA-1276 slice 2 (root ADR 0006f amendment A2, tech lead S311): the CRM web's own "Forgot password" page. Covers the
// setting (WEB_OWN_PASSWORD_RESET, on when unset), the body checks, the throttle (each visitor counted here on the
// browser's CloudFront-Viewer-Address with the limit the API states; the CRM API call carries the address digest only),
// ForgotPassword (the same answer whether or not the address has an account) and ConfirmForgotPassword with their
// friendly refusals, the two routes (same-origin, setting off, one outcome-only log line), where every "Forgot your
// password?" leads (sign-in ?forgot=1, the join page, the signed-out page), the page itself, the language switch's way
// back, and the strength meter. Invented names and addresses only.
import { createHash, createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as confirmRoute } from "@/app/auth/forgot/confirm/route";
import { POST as codeRoute } from "@/app/auth/forgot/code/route";
import { GET as signIn } from "@/app/auth/sign-in/route";
import { POST as localeRoute } from "@/app/prefs/locale/route";
import { resetKey, resetProblem } from "@/components/PasswordResetForm";
import { loadConfig, ownPasswordResetEnabled } from "@/lib/config";
import { isPublicPartnerPath } from "@/lib/hosts";
import { MESSAGES, type MessageKey } from "@/lib/i18n";
import { FORGOT_PASSWORD_HREF } from "@/lib/invite";
import {
  addressKey, confirmReset, gate, mapConfirmError, normaliseEmail, parseCodeRequest, parseConfirm, requestResetCode,
  resetOutcome, ResetVisitorLimiter,
} from "@/lib/passwordReset";
import { passwordStrength } from "@/lib/passwordStrength";
import { forgotPasswordHref, RESET_PAGE_PATH } from "@/lib/resetLink";
import { ENV, testConfig } from "./helpers";

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => new Headers({ host: "partner.example.test" }),
}));
const { default: ForgotPasswordPage } = await import("@/app/auth/forgot/page");
const { default: SignedOutPage } = await import("@/app/signed-out/page");

const ORIGIN = "https://partner.example.test";
const SAME_ORIGIN = { origin: ORIGIN, "sec-fetch-site": "same-origin", "content-type": "application/json" };
const REGION = "us-west-2";
const EMAIL = "lan@saffron-trails.example";
const VIEWER = "203.0.113.7:46532";
const CODE = "482913";
// Built at run time so no password-looking literal sits in the source.
const STRONG = ["violet", "harbour", "lantern", "drift"].join(" ") + " 42";
const COMMON = "qwertyuiop1234"; // on the list, 14 characters (tests/aa1276PasswordChange.test.ts)

const enabled = () => testConfig({ AWS_REGION: REGION });
let cfg = enabled();

beforeEach(() => {
  cfg = enabled();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Call = { url: string; target: string | null; body: Record<string, unknown>; headers: Record<string, string> };

/** The CRM API throttle and the Cognito user-pool API behind one fake fetch: answers in order; records every call. */
function fakeNet(answers: Array<[number, Record<string, unknown>] | [number, Record<string, unknown>, Record<string, string>] | "down">) {
  const calls: Call[] = [];
  const impl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const amz = headers["X-Amz-Target"];
    calls.push({ url: String(url), target: amz ? amz.split(".").pop()! : null, body: JSON.parse(String(init?.body)), headers });
    const next = answers.shift();
    if (!next) throw new Error("unexpected call");
    if (next === "down") throw new TypeError("fetch failed");
    return Response.json(next[1], { status: next[0], headers: next[2] ?? {} });
  });
  return { calls, impl: impl as unknown as typeof fetch };
}

const ALLOWED: [number, Record<string, unknown>] = [200, { ok: true }];
const THROTTLED: [number, Record<string, unknown>] = [429, { detail: "rate_limited" }];
const SENT: [number, Record<string, unknown>] = [200, { CodeDeliveryDetails: { DeliveryMedium: "EMAIL", Destination: "l***@s***" } }];
const err = (type: string, message = ""): [number, Record<string, unknown>] => [400, { __type: type, message }];

function post(path: string, body: unknown, headers: Record<string, string> = SAME_ORIGIN) {
  const h = new Headers(headers);
  h.set("host", "partner.example.test");
  h.set("cloudfront-viewer-address", VIEWER);
  return new NextRequest(`${ORIGIN}${path}`, { method: "POST", headers: h, body: JSON.stringify(body) });
}

function logLines(spy: ReturnType<typeof vi.spyOn>): string[] {
  return spy.mock.calls.map((a: unknown[]) => String(a[0]));
}

describe("the setting", () => {
  it("is on when WEB_OWN_PASSWORD_RESET is unset, off only with false, and needs sign-in and a Region", () => {
    expect(loadConfig({ ...ENV, AWS_REGION: REGION }).ownPasswordReset).toBe(true);
    expect(loadConfig({ ...ENV, AWS_REGION: REGION, WEB_OWN_PASSWORD_RESET: "FALSE" }).ownPasswordReset).toBe(false);
    expect(ownPasswordResetEnabled(loadConfig({ ...ENV, AWS_REGION: REGION }))).toBe(true);
    expect(ownPasswordResetEnabled(loadConfig({ ...ENV }))).toBe(false);
    expect(ownPasswordResetEnabled(loadConfig({ ...ENV, AWS_REGION: REGION, WEB_OWN_PASSWORD_RESET: "false" }))).toBe(false);
    expect(ownPasswordResetEnabled(loadConfig({ ...ENV, AWS_REGION: REGION, COGNITO_CLIENT_SECRET: "" }))).toBe(false);
  });

  it("the page and its routes are public on the partner host", () => {
    for (const p of [RESET_PAGE_PATH, `${RESET_PAGE_PATH}/code`, `${RESET_PAGE_PATH}/confirm`]) expect(isPublicPartnerPath(p)).toBe(true);
  });
});

describe("checks before any call", () => {
  it("reads an address (trimmed, never lower-cased for Cognito) and refuses what cannot be one", () => {
    expect(normaliseEmail(`  ${EMAIL} `)).toBe(EMAIL);
    expect(normaliseEmail("Lan@Saffron-Trails.example")).toBe("Lan@Saffron-Trails.example");
    for (const bad of ["", "lan", "@x.example", "lan@", "a@b@c", "lan @x.example", 7, null]) expect(normaliseEmail(bad)).toBeNull();
    expect(parseCodeRequest({ email: EMAIL })).toEqual({ email: EMAIL });
    expect(parseCodeRequest({ email: "nope" })).toMatchObject({ status: 422, detail: "email_invalid" });
    expect(parseCodeRequest({})).toMatchObject({ status: 400, detail: "invalid_body" });
  });

  it("the throttle key is the SHA-256 of the lower-cased address, never the address", () => {
    const key = addressKey("Lan@Saffron-Trails.example");
    expect(key).toBe(createHash("sha256").update(EMAIL).digest("hex"));
    expect(key).toMatch(/^[0-9a-f]{64}$/);
  });

  it("refuses, in order: a malformed code, two different fields, a short password, a common one", () => {
    const base = { email: EMAIL, code: CODE, password: STRONG, repeat: STRONG };
    expect(parseConfirm(base)).toEqual(base);
    expect(parseConfirm({ ...base, code: " 482 913 " })).toEqual(base); // a pasted code with spaces
    expect(parseConfirm({ ...base, code: "48291" })).toMatchObject({ status: 422, detail: "code_wrong" });
    expect(parseConfirm({ ...base, repeat: `${STRONG}.` })).toMatchObject({ status: 400, detail: "password_mismatch" });
    expect(parseConfirm({ ...base, password: "short pass 1", repeat: "short pass 1" })).toMatchObject({ detail: "password_short" });
    expect(parseConfirm({ ...base, password: COMMON, repeat: COMMON })).toMatchObject({ status: 422, detail: "password_common" });
    expect(parseConfirm({ ...base, password: COMMON.toUpperCase(), repeat: COMMON.toUpperCase() })).toMatchObject({ detail: "password_common" });
    expect(parseConfirm({ ...base, password: ` ${STRONG}`, repeat: ` ${STRONG}` })).toMatchObject({ password: ` ${STRONG}` });
    expect(parseConfirm({ ...base, email: "x" })).toMatchObject({ detail: "email_invalid" });
    expect(parseConfirm({ ...base, password: "x".repeat(257), repeat: "x".repeat(257) })).toMatchObject({ detail: "invalid_body" });
    expect(parseConfirm(null)).toMatchObject({ detail: "invalid_body" });
  });

  it("the body is a new object of the four parsed fields, and a refusal carries no field of the request", () => {
    const base = { email: EMAIL, code: CODE, password: STRONG, repeat: STRONG };
    const parsed = parseConfirm({ ...base, email: `  ${EMAIL} `, extra: "kept out" });
    expect(parsed).toEqual(base);
    expect(Object.keys(parsed).sort()).toEqual(["code", "email", "password", "repeat"]);
    for (const refused of [
      parseConfirm({ ...base, repeat: `${STRONG}.` }),
      parseConfirm({ ...base, password: "short pass 1", repeat: "short pass 1" }),
      parseConfirm({ ...base, password: COMMON, repeat: COMMON }),
    ]) {
      expect(Object.keys(refused).sort()).toEqual(["detail", "ok", "status"]);
      expect(JSON.stringify(refused)).not.toContain(EMAIL);
    }
  });
});

describe("the throttle: per visitor here, per address in the CRM API", () => {
  const stated = (limit: string, status = 200): [number, Record<string, unknown>, Record<string, string>] => [
    status,
    status === 200 ? { ok: true } : { detail: "rate_limited" },
    { "X-CRM-Reset-Visitor-Limit": limit },
  ];

  it("sends the step and the address digest, never the address nor a viewer address; 429 = try later; an outage fails closed", async () => {
    const f = fakeNet([ALLOWED, THROTTLED, [503, {}], "down"]);
    const limiter = new ResetVisitorLimiter();
    expect(await gate(cfg, "code", EMAIL, VIEWER, f.impl, limiter)).toBe("ok");
    expect(f.calls[0].url).toBe(`${ENV.CRM_API_ORIGIN}/crm/public/v1/password-reset/attempt`);
    expect(f.calls[0].body).toEqual({ step: "code", address_key: addressKey(EMAIL) });
    // CloudFront would replace it with the web's NAT address on this server-to-server call: never sent.
    expect(Object.keys(f.calls[0].headers).map((h) => h.toLowerCase())).not.toContain("cloudfront-viewer-address");
    expect(JSON.stringify(f.calls[0])).not.toContain(EMAIL);
    expect(JSON.stringify(f.calls[0])).not.toContain("203.0.113.7");
    expect(await gate(cfg, "confirm", EMAIL, null, f.impl, limiter)).toMatchObject({ status: 429, detail: "try_later" });
    expect(await gate(cfg, "code", EMAIL, null, f.impl, limiter)).toMatchObject({ status: 502, detail: "unavailable" });
    expect(await gate(cfg, "code", EMAIL, null, f.impl, limiter)).toMatchObject({ status: 502, detail: "unavailable" });
  });

  it("counts each visitor on the browser's CloudFront-Viewer-Address with the limit the API states (both steps together)", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const limiter = new ResetVisitorLimiter();
    const f = fakeNet([stated("2"), stated("2"), stated("2"), stated("2"), stated("2")]);
    const t = Date.UTC(2026, 11, 11, 9, 5);
    expect(await gate(cfg, "code", EMAIL, VIEWER, f.impl, limiter, t)).toBe("ok");
    expect(limiter.limit).toBe(2);
    expect(await gate(cfg, "confirm", "minh@juniper-coast.example", VIEWER, f.impl, limiter, t)).toBe("ok");
    // The third step of this visitor in the hour: refused here, no API call (the address's slot is not used).
    expect(await gate(cfg, "code", "an@pine-hill.example", "203.0.113.7:61000", f.impl, limiter, t)).toMatchObject({ status: 429 });
    expect(f.calls).toHaveLength(2);
    expect(logLines(info)).toContain(JSON.stringify({ event: "crm_web_password_reset_throttled", step: "code", limit: "visitor" }));
    // Another visitor (another IPv4; an IPv6 visitor counts per /64) is not affected; the next hour starts again.
    expect(await gate(cfg, "code", EMAIL, "198.51.100.9:51000", f.impl, limiter, t)).toBe("ok");
    expect(await gate(cfg, "code", EMAIL, "2001:db8:aa:1:9::7:443", f.impl, limiter, t)).toBe("ok");
    expect(await gate(cfg, "code", EMAIL, VIEWER, f.impl, limiter, t + 3_600_000)).toBe("ok");
    expect(f.calls).toHaveLength(5);
  });

  it("follows the setting: a lower or higher stated limit, 0 = off, a garbled header changes nothing", () => {
    const limiter = new ResetVisitorLimiter();
    const t = Date.UTC(2026, 11, 11, 10, 0);
    limiter.learn("1");
    const first = limiter.admit("203.0.113.7", t);
    expect(first.ok).toBe(true);
    expect(limiter.admit("203.0.113.7", t).ok).toBe(false);
    limiter.learn("abc");
    limiter.learn("-3");
    expect(limiter.limit).toBe(1);
    limiter.learn("3");
    expect(limiter.admit("203.0.113.7", t).ok).toBe(true);
    limiter.learn("0");
    for (let i = 0; i < 50; i += 1) expect(limiter.admit("203.0.113.7", t).ok).toBe(true);
  });

  it("until the API stated its limit: one step in flight per visitor", () => {
    const limiter = new ResetVisitorLimiter();
    const t = Date.UTC(2026, 11, 11, 11, 0);
    const first = limiter.admit("203.0.113.7", t);
    expect(first.ok).toBe(true);
    expect(limiter.admit("203.0.113.7", t).ok).toBe(false);
    expect(limiter.admit("198.51.100.9", t).ok).toBe(true);
    if (first.ok) first.release();
    expect(limiter.admit("203.0.113.7", t).ok).toBe(true);
  });

  it("the API route states the setting on 429 too, and a 429 is try later", async () => {
    const limiter = new ResetVisitorLimiter();
    const f = fakeNet([stated("4", 429)]);
    expect(await gate(cfg, "code", EMAIL, VIEWER, f.impl, limiter)).toMatchObject({ status: 429, detail: "try_later" });
    expect(limiter.limit).toBe(4);
  });
});

describe("step 1: ForgotPassword, the same answer for every address", () => {
  it("calls ForgotPassword with SECRET_HASH after the throttle", async () => {
    const f = fakeNet([ALLOWED, SENT]);
    expect((await requestResetCode(cfg, EMAIL, VIEWER, f.impl)).result).toEqual({ ok: true, outcome: "sent" });
    expect(f.calls.map((c) => c.target)).toEqual([null, "ForgotPassword"]);
    expect(f.calls[1].url).toBe(`https://cognito-idp.${REGION}.amazonaws.com/`);
    const hash = createHmac("sha256", ENV.COGNITO_CLIENT_SECRET).update(EMAIL + ENV.COGNITO_CLIENT_ID).digest("base64");
    expect(f.calls[1].body).toEqual({ ClientId: ENV.COGNITO_CLIENT_ID, Username: EMAIL, SecretHash: hash });
  });

  it.each([
    ["UserNotFoundException"],
    ["NotAuthorizedException"], // an account that never finished its first sign-in
    ["LimitExceededException"], // Cognito's per-account limit: answering it would tell the account exists
    ["InvalidParameterException"],
    ["CodeDeliveryFailureException"],
  ])("Cognito's %s answers sent, like a success (no account enumeration)", async (type) => {
    const f = fakeNet([ALLOWED, err(type)]);
    const { result, cognito } = await requestResetCode(cfg, EMAIL, VIEWER, f.impl);
    expect(result).toEqual({ ok: true, outcome: "sent" });
    expect(cognito).toBe(type);
  });

  it("only the throttle, Cognito's request quota and no answer differ (none is about an account)", async () => {
    expect((await requestResetCode(cfg, EMAIL, VIEWER, fakeNet([THROTTLED]).impl)).result).toMatchObject({ detail: "try_later" });
    expect((await requestResetCode(cfg, EMAIL, VIEWER, fakeNet([ALLOWED, err("TooManyRequestsException")]).impl)).result).toMatchObject({
      status: 429,
      detail: "try_later",
    });
    expect((await requestResetCode(cfg, EMAIL, VIEWER, fakeNet([ALLOWED, "down"]).impl)).result).toMatchObject({ detail: "unavailable" });
  });

  it("a throttled step never reaches Cognito", async () => {
    const f = fakeNet([THROTTLED]);
    await requestResetCode(cfg, EMAIL, VIEWER, f.impl);
    expect(f.calls.map((c) => c.target)).toEqual([null]);
  });
});

describe("step 2: ConfirmForgotPassword", () => {
  const body = { email: EMAIL, code: CODE, password: STRONG, repeat: STRONG };

  it("sends the code and the new password with SECRET_HASH after the throttle", async () => {
    const f = fakeNet([ALLOWED, [200, {}]]);
    expect(await confirmReset(cfg, body, VIEWER, f.impl)).toEqual({ ok: true, outcome: "reset" });
    expect(f.calls[0].body).toEqual({ step: "confirm", address_key: addressKey(EMAIL) });
    expect(f.calls[1].target).toBe("ConfirmForgotPassword");
    expect(f.calls[1].body).toMatchObject({ ClientId: ENV.COGNITO_CLIENT_ID, Username: EMAIL, ConfirmationCode: CODE, Password: STRONG });
  });

  it.each([
    ["CodeMismatchException", "code_wrong"],
    ["ExpiredCodeException", "code_expired"],
    ["InvalidPasswordException", "password_rejected"],
    ["PasswordHistoryPolicyViolationException", "password_rejected"],
    ["LimitExceededException", "try_later"],
    ["TooManyFailedAttemptsException", "try_later"],
    ["TooManyRequestsException", "try_later"],
    ["UserNotFoundException", "code_wrong"],
    ["NotAuthorizedException", "code_wrong"],
    ["InternalErrorException", "unavailable"],
  ])("Cognito's %s is %s", (type, detail) => {
    expect(mapConfirmError({ type, message: "" }).detail).toBe(detail);
  });

  it("no answer is unavailable; a throttled step never reaches Cognito", async () => {
    expect(mapConfirmError(null).detail).toBe("unavailable");
    const f = fakeNet([THROTTLED]);
    expect(await confirmReset(cfg, body, VIEWER, f.impl)).toMatchObject({ detail: "try_later" });
    expect(f.calls).toHaveLength(1);
  });

  it("the outcome code never holds an address, a code or a password", () => {
    expect(resetOutcome({ ok: true, outcome: "reset" })).toBe("reset");
    expect(resetOutcome({ ok: false, status: 422, detail: "code_wrong" })).toBe("code_wrong");
  });
});

describe("POST /auth/forgot/code and /auth/forgot/confirm", () => {
  it("answers sent and logs one line with the outcome only", async () => {
    vi.stubGlobal("fetch", fakeNet([ALLOWED, err("UserNotFoundException")]).impl);
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const res = await codeRoute(post("/auth/forgot/code", { email: EMAIL }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, outcome: "sent" });
    expect(res.headers.get("cache-control")).toBe("no-store");
    const lines = logLines(info);
    expect(lines).toEqual([JSON.stringify({ event: "crm_web_password_reset", step: "code", outcome: "sent", cognito: "UserNotFoundException" })]);
    expect(lines.join("\n")).not.toContain(EMAIL);
  });

  it("a known and an unknown address get byte-identical answers", async () => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", fakeNet([ALLOWED, SENT]).impl);
    const known = await codeRoute(post("/auth/forgot/code", { email: EMAIL }));
    vi.stubGlobal("fetch", fakeNet([ALLOWED, err("UserNotFoundException")]).impl);
    const unknown = await codeRoute(post("/auth/forgot/code", { email: "nobody@juniper-coast.example" }));
    expect([known.status, await known.text()]).toEqual([unknown.status, await unknown.text()]);
  });

  it("confirm: refuses a common password before the throttle or Cognito, then resets; logs outcomes only", async () => {
    const f = fakeNet([ALLOWED, [200, {}]]);
    vi.stubGlobal("fetch", f.impl);
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const common = await confirmRoute(post("/auth/forgot/confirm", { email: EMAIL, code: CODE, password: COMMON, repeat: COMMON }));
    expect([common.status, (await common.json()).detail]).toEqual([422, "password_common"]);
    expect(f.calls).toHaveLength(0);
    const ok = await confirmRoute(post("/auth/forgot/confirm", { email: EMAIL, code: CODE, password: STRONG, repeat: STRONG }));
    expect(await ok.json()).toEqual({ ok: true, outcome: "reset" });
    expect(ok.headers.getSetCookie()).toEqual([]); // signs nobody in
    const lines = logLines(info);
    expect(lines).toEqual([
      JSON.stringify({ event: "crm_web_password_reset", step: "confirm", outcome: "password_common" }),
      JSON.stringify({ event: "crm_web_password_reset", step: "confirm", outcome: "reset" }),
    ]);
    expect(lines.join("\n")).not.toContain(CODE);
  });

  it("refuses a cross-site write before reading anything, and is closed with the setting off", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const foreign = { origin: "https://evil.example", "sec-fetch-site": "cross-site", "content-type": "application/json" };
    expect((await codeRoute(post("/auth/forgot/code", { email: EMAIL }, foreign))).status).toBe(403);
    expect((await confirmRoute(post("/auth/forgot/confirm", {}, foreign))).status).toBe(403);
    testConfig({ AWS_REGION: REGION, WEB_OWN_PASSWORD_RESET: "false" });
    const off = await codeRoute(post("/auth/forgot/code", { email: EMAIL }));
    expect([off.status, (await off.json()).detail]).toEqual([404, "not_enabled"]);
    expect((await confirmRoute(post("/auth/forgot/confirm", {}))).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers a malformed body 400 / 422 without any call", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    expect((await codeRoute(post("/auth/forgot/code", { mail: EMAIL }))).status).toBe(400);
    expect((await codeRoute(post("/auth/forgot/code", { email: "nope" }))).status).toBe(422);
    expect((await confirmRoute(post("/auth/forgot/confirm", { email: EMAIL }))).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("where Forgot your password? leads", () => {
  it("the own page when it runs, managed login's page otherwise", () => {
    expect(forgotPasswordHref(true, "/join/accept")).toBe("/auth/forgot?next=%2Fjoin%2Faccept");
    expect(forgotPasswordHref(false, "/join/accept")).toBe(FORGOT_PASSWORD_HREF);
  });

  it("sign-in ?forgot=1 goes to the own page (same next); with the setting off, to managed login", () => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const req = () => new NextRequest(`${ORIGIN}${FORGOT_PASSWORD_HREF}`, { headers: { host: "partner.example.test" } });
    const own = signIn(req());
    expect(own.headers.get("location")).toBe(`${ORIGIN}/auth/forgot?next=%2Fjoin%2Faccept`);
    expect(own.headers.getSetCookie()).toEqual([]);
    testConfig({ AWS_REGION: REGION, WEB_OWN_PASSWORD_RESET: "false" });
    expect(new URL(signIn(req()).headers.get("location")!).pathname).toBe("/forgotPassword");
  });

  it("the signed-out page offers it under Sign in", async () => {
    const html = renderToStaticMarkup(await SignedOutPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain('data-testid="forgot-password-link"');
    expect(html).toContain('href="/auth/forgot?next=%2F"');
  });

  it("the language switch comes back to the reset page with a safe next", async () => {
    const form = (next: string) => {
      const body = new URLSearchParams({ locale: "vi-VN", next });
      return new NextRequest(`${ORIGIN}/prefs/locale`, {
        method: "POST",
        headers: { host: "partner.example.test", origin: ORIGIN, "sec-fetch-site": "same-origin", "content-type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });
    };
    expect((await localeRoute(form("/auth/forgot?next=%2Fjoin%2Faccept"))).headers.get("location")).toBe(`${ORIGIN}/auth/forgot?next=%2Fjoin%2Faccept`);
    expect((await localeRoute(form("/auth/forgot?next=https%3A%2F%2Fevil.example"))).headers.get("location")).toBe(`${ORIGIN}/auth/forgot?next=%2F`);
    expect((await localeRoute(form("/auth/sign-in?forgot=1"))).headers.get("location")).toBe(`${ORIGIN}/`);
  });
});

describe("the page", () => {
  it("renders the e-mail stage with the sign-in target kept", async () => {
    const html = renderToStaticMarkup(await ForgotPasswordPage({ searchParams: Promise.resolve({ next: "/join/accept" }) }));
    expect(html).toContain('data-testid="crm-password-reset"');
    expect(html).toContain('data-testid="reset-email-form"');
    expect(html).toContain(MESSAGES.en["reset.title"]);
    expect(html).toContain('value="/auth/forgot?next=%2Fjoin%2Faccept"'); // the language switch's way back
  });

  it("with the setting off, sends the browser to managed login's reset page", async () => {
    testConfig({ AWS_REGION: REGION, WEB_OWN_PASSWORD_RESET: "false" });
    const thrown = await ForgotPasswordPage({ searchParams: Promise.resolve({ next: "/join/accept" }) }).catch((e: unknown) => e);
    expect(String((thrown as { digest?: string }).digest)).toContain(FORGOT_PASSWORD_HREF);
  });
});

describe("words and the meter", () => {
  it("every refusal has its own words in both languages", () => {
    const details = ["email_invalid", "code_wrong", "code_expired", "password_mismatch", "password_short", "password_common", "password_rejected", "try_later", "unavailable"];
    const keys = new Set(details.map((d) => resetKey(d)));
    expect(keys.size).toBe(details.length);
    for (const key of keys) for (const lang of ["en", "vi"] as const) expect(MESSAGES[lang][key as MessageKey]).toBeTruthy();
    expect(resetKey("something else")).toBe("reset.unavailable");
    expect(resetProblem(STRONG, `${STRONG}.`, 14)).toBe("join.firstPassword.mismatch");
    expect(resetProblem("short pass 1", "short pass 1", 14)).toBe("join.firstPassword.short");
    expect(resetProblem(STRONG, STRONG, 14)).toBeNull();
  });

  it.each([
    ["short pass 1", "short"],
    ["aaaaaaaaaaaaaaa1", "weak"],
    ["harbourlantern", "fair"],
    ["harbourlanternmist", "good"],
    ["Harbour lantern 7", "good"],
    [STRONG, "strong"],
    ["Harbour lantern mist 7", "strong"],
  ])("the meter reads %s as %s", (password, strength) => {
    expect(passwordStrength(password, 14)).toBe(strength);
  });
});
