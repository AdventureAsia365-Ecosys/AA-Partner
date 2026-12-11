// web/lib/passwordStepUp.ts — AA-1276 (root ADR 0006f, the partner-pool form of ADR 0006d): the step-up sign-in of
// Settings > Your password.
//
//   - The everyday session keeps `openid email profile`. "Confirm it's you" (GET /auth/password/start) starts its own
//     authorization code + PKCE sign-in with `prompt=login` and the self-service scope; the sealed attempt cookie
//     carries `p: "password"`, so the browser cannot turn an everyday attempt into a step-up or back.
//   - The callback (app/auth/callback) accepts the step-up only when the token carries the scope, belongs to the SAME
//     person as the everyday session, and comes from a sign-in made within STEP_UP_FRESH_S AND not before the step-up
//     started (auth_time against the start time `t` sealed in the attempt; prompt=login is only a request to Cognito,
//     so a code silently issued from an older managed-login session must not pass). It never replaces the everyday
//     session. An everyday sign-in whose token carries the scope is refused (everydayRefusal).
//   - AA-1399 (S311): Cognito stamps a token it issues silently from a managed-login session with a FRESH auth_time,
//     so a browser that stripped prompt=login from the redirect could pass the check above. AA-CIS-Infra turned on
//     session management on the partner pool: partner-web never answers silently (SSO reuse 0 minutes), so auth_time
//     is always a real sign-in, and every token carries `sid`. A step-up token without `sid` is refused
//     (`session_untracked`): it would mean session tracking is off and auth_time proves nothing again.
//   - A refused step-up (Cognito's `error`, a missing or expired attempt, a state mismatch, a refused token) goes back
//     to the password page with `?confirm=failed`, still signed in: the step-up state carries STEP_UP_STATE_PREFIX so
//     the callback recognises it even when the attempt cookie is gone.
//   - The step-up tokens live only in sealed, httpOnly, SameSite=Strict cookies on Path /auth/password, for at most
//     STEP_UP_LIFETIME_S (and never past the access token's own expiry). The page and the BFF never see them.
//     AA-1397: the access token and the refresh token are sealed in two cookies (stepUp, stepUpRefresh). Sealed
//     together they made a 4,470-byte cookie, which Chrome drops without a word (NameValuePairExceedsMaxSize, 4,096),
//     so no member could change a password. The callback measures each cookie and refuses the step-up
//     (`cookie_too_large`, logged with the sizes) instead of answering "ok" with a cookie the browser will not keep.
//   - A successful change, "Done" (POST /auth/password/end) and a refused step-up revoke the step-up refresh token in
//     Cognito, which also ends its access token. The partner pool requires MFA for everyone, so a password change can
//     never leave a password-only sign-in (no ADR 0006d decision 3 invariant needed here).
import type { WebConfig } from "./config";
import { SELF_SERVICE_SCOPE, type AccessClaims } from "./oauth";
import { nowSeconds, open, seal } from "./seal";
import { ACCESS_SKEW_S, cookieNames, STEP_UP_PATH, type CookieReader, type CookieSpec } from "./session";

/** technical-constant: a step-up callback must come from a sign-in made at most this long ago (seconds). */
export const STEP_UP_FRESH_S = 300;
/** technical-constant: the step-up cookie lives at most this long (seconds); the access token inside lives 30 min. */
export const STEP_UP_LIFETIME_S = 900;
/** technical-constant: clock skew allowed between this server and Cognito on auth_time (seconds), as on the staff page. */
export const STEP_UP_CLOCK_SKEW_S = 60;
/** Where the step-up sign-in returns to. */
export const PASSWORD_PAGE = "/settings/password";
/** Where a refused step-up returns to: the password page, still signed in. */
export const PASSWORD_PAGE_FAILED = `${PASSWORD_PAGE}?confirm=failed`;
/**
 * technical-constant: the largest step-up cookie (name + "=" + value, in bytes) the callback sets. Browsers keep at
 * most 4,096 bytes of name and value (RFC 6265 section 6.1, Chrome NameValuePairExceedsMaxSize); the margin keeps us
 * clear of attribute and counting differences between browsers.
 */
export const STEP_UP_COOKIE_MAX_BYTES = 4000;
/** Prefix of a step-up attempt's OAuth state (the everyday state is bare, or "a." from the installed app). */
export const STEP_UP_STATE_PREFIX = "pw.";

/** The OAuth state of a step-up attempt. */
export function stepUpState(random: string): string {
  return `${STEP_UP_STATE_PREFIX}${random}`;
}

/** Whether the state Cognito sent back was made for a step-up attempt (works without the attempt cookie). */
export function isStepUpState(state: string | null | undefined): boolean {
  return typeof state === "string" && state.startsWith(STEP_UP_STATE_PREFIX);
}

export interface StepUp {
  v: 1;
  at: string;
  atExp: number;
  rt: string | null;
  sub: string;
  iss: string;
  authTime: number;
  exp: number;
}

/**
 * Why a step-up callback is refused, or null. Codes only, never a value of the token. `startedAt` is the moment
 * "Confirm it's you" was clicked (the sealed attempt's `t`): a sign-in made before it, however recent, is not a
 * step-up (`not_fresh`), and an attempt without it (sealed before this rule) is refused too. A token without a
 * Cognito session id is refused (`session_untracked`, AA-1399: without session tracking auth_time proves nothing).
 */
export function stepUpRefusal(
  claims: Pick<AccessClaims, "sub" | "scopes" | "authTime" | "sessionId">,
  sessionSub: string | null,
  startedAt: number | null | undefined,
  now: number = nowSeconds(),
): string | null {
  if (!sessionSub) return "no_session";
  if (!claims.scopes.includes(SELF_SERVICE_SCOPE)) return "scope_missing";
  if (claims.sub !== sessionSub) return "other_person";
  if (!claims.sessionId) return "session_untracked";
  return signedInForThisAttempt(claims.authTime, startedAt, now) ? null : "not_fresh";
}

/** Whether a sign-in at `t` is at most STEP_UP_FRESH_S old and not before the attempt started (with clock skew). */
function signedInForThisAttempt(t: number | null, startedAt: number | null | undefined, now: number): boolean {
  if (t === null || typeof startedAt !== "number") return false;
  return now - t <= STEP_UP_FRESH_S && t <= now + STEP_UP_CLOCK_SKEW_S && t >= startedAt - STEP_UP_CLOCK_SKEW_S;
}

/** Why an everyday sign-in is refused on its scope, or null: the everyday session never holds the self-service scope. */
export function everydayRefusal(claims: Pick<AccessClaims, "scopes">): string | null {
  return claims.scopes.includes(SELF_SERVICE_SCOPE) ? "scope_unexpected" : null;
}

/** The sealed access-token half of a step-up (the refresh token has its own cookie, stepUpRefreshCookie). */
type StepUpAccess = Omit<StepUp, "rt">;

interface StepUpRefresh {
  v: 1;
  rt: string;
  sub: string;
  exp: number;
}

function stepUpSpec(name: string, value: string, cfg: WebConfig, maxAge: number): CookieSpec {
  return { name, value, httpOnly: true, secure: cfg.secureCookies, sameSite: "strict", path: STEP_UP_PATH, maxAge };
}

/** The step-up access cookie (no refresh token inside: see stepUpCookies). */
export function stepUpCookie(cfg: WebConfig, s: Omit<StepUp, "v" | "exp" | "rt">, now: number = nowSeconds()): CookieSpec {
  const exp = Math.min(now + STEP_UP_LIFETIME_S, s.atExp);
  const body: StepUpAccess = { v: 1, at: s.at, atExp: s.atExp, sub: s.sub, iss: s.iss, authTime: s.authTime, exp };
  return stepUpSpec(cookieNames(cfg).stepUp, seal(cfg.sessionSecret, "password-step-up", { ...body }), cfg, Math.max(0, exp - now));
}

/** The step-up refresh cookie: the same path and lifetime as the access cookie, bound to the same person. */
export function stepUpRefreshCookie(cfg: WebConfig, rt: string, sub: string, atExp: number, now: number = nowSeconds()): CookieSpec {
  const exp = Math.min(now + STEP_UP_LIFETIME_S, atExp);
  const body: StepUpRefresh = { v: 1, rt, sub, exp };
  return stepUpSpec(cookieNames(cfg).stepUpRefresh, seal(cfg.sessionSecret, "password-step-up-refresh", { ...body }), cfg, Math.max(0, exp - now));
}

/** Every cookie of one step-up: the access cookie, and the refresh cookie when Cognito issued a refresh token. */
export function stepUpCookies(cfg: WebConfig, s: Omit<StepUp, "v" | "exp">, now: number = nowSeconds()): CookieSpec[] {
  const access = stepUpCookie(cfg, s, now);
  return s.rt ? [access, stepUpRefreshCookie(cfg, s.rt, s.sub, s.atExp, now)] : [access];
}

/** What a browser counts against its per-cookie limit: the name, "=" and the value, in bytes. */
export function cookieBytes(c: Pick<CookieSpec, "name" | "value">): number {
  return Buffer.byteLength(`${c.name}=${c.value}`, "utf8");
}

/** The sizes of the given cookies, and whether one of them passes STEP_UP_COOKIE_MAX_BYTES. */
export function cookieSizes(cookies: CookieSpec[]): { bytes: number[]; tooLarge: boolean } {
  const bytes = cookies.map(cookieBytes);
  return { bytes, tooLarge: bytes.some((b) => b > STEP_UP_COOKIE_MAX_BYTES) };
}

/** Expired copies of both step-up cookies. */
export function clearedStepUp(cfg: WebConfig): CookieSpec[] {
  const n = cookieNames(cfg);
  return [stepUpSpec(n.stepUp, "", cfg, 0), stepUpSpec(n.stepUpRefresh, "", cfg, 0)];
}

/**
 * The sealed step-up, whatever its access token's state (for revocation), or null. The refresh token comes from its
 * own cookie and only when it was sealed for the same person; without it `rt` is null.
 */
export function openStepUp(cfg: WebConfig, cookies: CookieReader, now: number = nowSeconds()): StepUp | null {
  const s = openAccess(cfg, cookies, now);
  if (!s) return null;
  const rt = refreshFor(cfg, cookies, s, now);
  return { v: 1, at: s.at, atExp: s.atExp, sub: s.sub, iss: s.iss, authTime: s.authTime, exp: s.exp, rt };
}

type SealedAccess = StepUpAccess & { rt?: unknown };

/** The sealed access cookie when it is well formed, or null. */
function openAccess(cfg: WebConfig, cookies: CookieReader, now: number): SealedAccess | null {
  const s = open<SealedAccess>(cfg.sessionSecret, "password-step-up", cookies.get(cookieNames(cfg).stepUp)?.value, now);
  return s && s.v === 1 && typeof s.at === "string" && typeof s.sub === "string" && typeof s.iss === "string" ? s : null;
}

/** The refresh token of the same person's step-up (its own cookie), or null. */
function refreshFor(cfg: WebConfig, cookies: CookieReader, s: SealedAccess, now: number): string | null {
  const value = cookies.get(cookieNames(cfg).stepUpRefresh)?.value;
  const r = open<StepUpRefresh>(cfg.sessionSecret, "password-step-up-refresh", value, now);
  if (r && r.v === 1 && r.sub === s.sub && typeof r.rt === "string") return r.rt;
  // A cookie sealed before the split (rt inside, small enough to be kept) still revokes during the deploy window.
  return typeof s.rt === "string" ? s.rt : null;
}

/** A live step-up of the person `sub` (the everyday session's), or null. */
export function readStepUp(cfg: WebConfig, cookies: CookieReader, sub: string | null, now: number = nowSeconds()): StepUp | null {
  const s = openStepUp(cfg, cookies, now);
  if (!s || !sub || s.sub !== sub || s.atExp - ACCESS_SKEW_S <= now) return null;
  return s;
}
