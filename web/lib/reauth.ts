// web/lib/reauth.ts
// AA-1399 — after the agency owner or AA support reset a member's authenticator app, every session of that person
// ends. The CRM API refuses a token signed in before the reset (401 `session_revoked`, app/tenancy.py), and Cognito's
// refresh tokens are revoked. The managed-login session cookie on the sign-in domain is NOT ended by Cognito's global
// sign-out, so a plain sign-in could be answered silently (S310 live check). This web therefore:
//
//   - clears the CRM session cookies when the API answers `session_revoked` (the BFF, the server pages through
//     /auth/refresh?revoked=1) or when Cognito refuses the refresh token, and sets a sealed "reauth" marker
//     (Path /auth, httpOnly, as long as a session) holding the person's own e-mail when known;
//   - starts the next sign-in of this browser with `prompt=login` (password, then the authenticator: Cognito asks for
//     both even with a live managed-login session) and `login_hint` (the e-mail prefilled), then drops the marker at
//     the callback.
//
// A first sign-in (no marker, no refused refresh) is unchanged. The API check is the control; the marker only makes
// the browser go straight to a full sign-in instead of a refused round trip.

import type { WebConfig } from "./config";
import { nowSeconds, open, seal } from "./seal";
import { clearedCookies, SESSION_MAX_AGE, type CookieReader, type CookieSpec } from "./session";

/** The API's reason code for a token signed in before the person's sessions were ended. */
export const SESSION_REVOKED = "session_revoked";
/** The query flag a server page adds to /auth/refresh when the API answered `session_revoked`. */
export const REVOKED_FLAG = "revoked";

type Reauth = {
  v: 1;
  em?: string;
  exp: number;
};

export function reauthCookieName(cfg: Pick<WebConfig, "secureCookies">): string {
  return cfg.secureCookies ? "__Secure-aa_crm_reauth" : "aa_crm_reauth";
}

function cookie(cfg: WebConfig, value: string, maxAge: number): CookieSpec {
  return { name: reauthCookieName(cfg), value, httpOnly: true, secure: cfg.secureCookies, sameSite: "lax", path: "/auth", maxAge };
}

/** The marker: this browser's next sign-in is a full one. `em` = the person's own e-mail (sealed), when known. */
export function reauthCookie(cfg: WebConfig, em?: string | null, now: number = nowSeconds()): CookieSpec {
  const body: Reauth = { v: 1, exp: now + SESSION_MAX_AGE, ...(em ? { em } : {}) };
  return cookie(cfg, seal(cfg.sessionSecret, "reauth", body), SESSION_MAX_AGE);
}

/** The marker, or null (absent, expired, tampered with). */
export function readReauth(cfg: WebConfig, cookies: CookieReader, now: number = nowSeconds()): { em?: string } | null {
  const r = open<Reauth>(cfg.sessionSecret, "reauth", cookies.get(reauthCookieName(cfg))?.value, now);
  if (!r || r.v !== 1) return null;
  return typeof r.em === "string" && r.em ? { em: r.em } : {};
}

/** The marker, expired (a finished sign-in). */
export function reauthCleared(cfg: WebConfig): CookieSpec {
  return cookie(cfg, "", 0);
}

/** Every CRM session cookie expired, and the marker set: what a revoked session leaves behind. */
export function revokedCookies(cfg: WebConfig, em?: string | null): CookieSpec[] {
  return [...clearedCookies(cfg), reauthCookie(cfg, em)];
}

/** Did the CRM API refuse the token because the person's sessions were ended? */
export function isRevoked(r: { ok: boolean; status?: number; detail?: string }): boolean {
  return !r.ok && r.status === 401 && r.detail === SESSION_REVOKED;
}

/**
 * Where a server page sends the browser after the API refused its token: /auth/refresh (renew once), with
 * `revoked=1` when the reason was `session_revoked` (the refresh route then asks the API again and, still refused,
 * clears the session and starts a full sign-in instead of renewing into the same refusal).
 */
export function refreshPath(next: string, detail?: string): string {
  const base = `/auth/refresh?next=${encodeURIComponent(next)}`;
  return detail === SESSION_REVOKED ? `${base}&${REVOKED_FLAG}=1` : base;
}
