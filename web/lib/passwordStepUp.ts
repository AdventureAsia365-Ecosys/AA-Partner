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
//   - A refused step-up (Cognito's `error`, a missing or expired attempt, a state mismatch, a refused token) goes back
//     to the password page with `?confirm=failed`, still signed in: the step-up state carries STEP_UP_STATE_PREFIX so
//     the callback recognises it even when the attempt cookie is gone.
//   - The step-up tokens live only in one sealed, httpOnly, SameSite=Strict cookie on Path /auth/password, for at
//     most STEP_UP_LIFETIME_S (and never past the access token's own expiry). The page and the BFF never see them.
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
 * step-up (`not_fresh`), and an attempt without it (sealed before this rule) is refused too.
 */
export function stepUpRefusal(
  claims: Pick<AccessClaims, "sub" | "scopes" | "authTime">,
  sessionSub: string | null,
  startedAt: number | null | undefined,
  now: number = nowSeconds(),
): string | null {
  if (!sessionSub) return "no_session";
  if (!claims.scopes.includes(SELF_SERVICE_SCOPE)) return "scope_missing";
  if (claims.sub !== sessionSub) return "other_person";
  const t = claims.authTime;
  if (t === null || typeof startedAt !== "number") return "not_fresh";
  if (now - t > STEP_UP_FRESH_S || t > now + STEP_UP_CLOCK_SKEW_S || t < startedAt - STEP_UP_CLOCK_SKEW_S) return "not_fresh";
  return null;
}

/** Why an everyday sign-in is refused on its scope, or null: the everyday session never holds the self-service scope. */
export function everydayRefusal(claims: Pick<AccessClaims, "scopes">): string | null {
  return claims.scopes.includes(SELF_SERVICE_SCOPE) ? "scope_unexpected" : null;
}

export function stepUpCookie(cfg: WebConfig, s: Omit<StepUp, "v" | "exp">, now: number = nowSeconds()): CookieSpec {
  const exp = Math.min(now + STEP_UP_LIFETIME_S, s.atExp);
  const value = seal(cfg.sessionSecret, "password-step-up", { v: 1, ...s, exp });
  return {
    name: cookieNames(cfg).stepUp,
    value,
    httpOnly: true,
    secure: cfg.secureCookies,
    sameSite: "strict",
    path: STEP_UP_PATH,
    maxAge: Math.max(0, exp - now),
  };
}

export function clearedStepUp(cfg: WebConfig): CookieSpec {
  return { name: cookieNames(cfg).stepUp, value: "", httpOnly: true, secure: cfg.secureCookies, sameSite: "strict", path: STEP_UP_PATH, maxAge: 0 };
}

/** The sealed step-up, whatever its access token's state (for revocation), or null. */
export function openStepUp(cfg: WebConfig, cookies: CookieReader, now: number = nowSeconds()): StepUp | null {
  const s = open<StepUp>(cfg.sessionSecret, "password-step-up", cookies.get(cookieNames(cfg).stepUp)?.value, now);
  return s && s.v === 1 && typeof s.at === "string" && typeof s.sub === "string" && typeof s.iss === "string" ? s : null;
}

/** A live step-up of the person `sub` (the everyday session's), or null. */
export function readStepUp(cfg: WebConfig, cookies: CookieReader, sub: string | null, now: number = nowSeconds()): StepUp | null {
  const s = openStepUp(cfg, cookies, now);
  if (!s || !sub || s.sub !== sub || s.atExp - ACCESS_SKEW_S <= now) return null;
  return s;
}
