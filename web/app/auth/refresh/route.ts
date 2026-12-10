// GET /auth/refresh?next=/path — renew the access token with the refresh token (sent only to /auth/*), keep the
// agency picked, then go back. No refresh token, a refused one, or another person's -> sign in again. AA-935.
// AA-1399: a refresh token Cognito refuses (an authenticator reset signs the person out everywhere: the refresh tokens
// are revoked) ends the session here: the cookies are cleared and the sealed "reauth" marker makes the next sign-in a
// full one (prompt=login, lib/reauth.ts), so the managed-login session cookie cannot answer it silently. `revoked=1`
// (a server page whose API call answered `session_revoked`): after renewing, the API is asked once more with the new
// token; still `session_revoked` (an older browser was seen renewing after a reset, S310) -> the refresh token is
// revoked, the cookies cleared, the marker set, full sign-in. No refresh token at all stays a plain sign-in, except
// with `revoked=1` (the API already refused this person's session): then the marker is set too.
import type { NextRequest } from "next/server";
import { requestConfig, type WebConfig } from "@/lib/config";
import { fetchMemberships } from "@/lib/crmApi";
import { safeNext } from "@/lib/hosts";
import { accessClaims, idTokenEmail, OAuthError, refreshTokens, revoke } from "@/lib/oauth";
import { isRevoked, REVOKED_FLAG, revokedCookies } from "@/lib/reauth";
import { redirectTo, withCookies } from "@/lib/respond";
import {
  clearedCookies, readRefresh, readSession, refreshCookie, sessionCookie, type RefreshState, type Session,
} from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const cfg = requestConfig(request);
  if (!cfg.authConfigured) return redirectTo(cfg, "/signed-out?reason=unavailable", 307, request.nextUrl.origin);
  const next = safeNext(request.nextUrl.searchParams.get("next"));
  const signInPath = `/auth/sign-in?next=${encodeURIComponent(next)}`;
  const refresh = readRefresh(cfg, request.cookies);
  const session = readSession(cfg, request.cookies);
  const checkApi = request.nextUrl.searchParams.get(REVOKED_FLAG) === "1";
  // revoked=1 without a refresh token: the API already said `session_revoked`, so never a plain sign-in (a silent
  // managed-login answer would come straight back here).
  if (!refresh) return checkApi ? ended(cfg, signInPath, session, "no_refresh_token") : signIn(cfg, signInPath);
  if (session && session.sub !== refresh.sub) return signIn(cfg, signInPath);
  try {
    return await renew(cfg, { refresh, session, next, signInPath, checkApi });
  } catch (err) {
    if (err instanceof OAuthError) {
      console.warn(JSON.stringify({ event: "crm_web_refresh_failed", code: err.code, status: err.status }));
      return ended(cfg, signInPath, session, "refresh_refused");
    }
    throw err;
  }
}

/** A plain sign-in again (no refresh token, or another person's): every session cookie expired. */
function signIn(cfg: WebConfig, signInPath: string) {
  return withCookies(redirectTo(cfg, signInPath), clearedCookies(cfg));
}

/** AA-1399: the session ended (refused refresh, or the API refuses the renewed token): clear it, full sign-in next. */
function ended(cfg: WebConfig, signInPath: string, session: Session | null, reason: string) {
  console.info(JSON.stringify({ event: "crm_web_session_revoked", where: "refresh", reason }));
  return withCookies(redirectTo(cfg, signInPath), revokedCookies(cfg, session?.em));
}

/** Renew with the refresh token (OAuthError when Cognito refuses it) and go back with the new cookies. */
async function renew(
  cfg: WebConfig,
  p: { refresh: RefreshState; session: Session | null; next: string; signInPath: string; checkApi: boolean },
) {
  const { refresh, session } = p;
  const tokens = await refreshTokens(cfg, refresh.rt);
  const claims = accessClaims(cfg, tokens.accessToken);
  if (claims.sub !== refresh.sub) return signIn(cfg, p.signInPath);
  const renewed: Omit<Session, "v" | "exp"> = {
    at: tokens.accessToken,
    atExp: claims.exp,
    iss: claims.iss,
    sub: claims.sub,
    cid: claims.clientId,
    tid: session?.tid ?? null,
    // AA-1036: a new id token's e-mail, else the one the session already had for this person.
    ...keptEmail(idTokenEmail(cfg, tokens.idToken, claims.sub) ?? (session?.sub === claims.sub ? session.em : undefined)),
  };
  const rt = tokens.refreshToken ?? refresh.rt;
  if (p.checkApi && (await stillRevoked(cfg, renewed))) {
    await revoke(cfg, rt);
    return ended(cfg, p.signInPath, session, "api_refused");
  }
  // Refresh-token rotation (identity.tf) returns a new refresh token; keep the old one when it does not.
  return withCookies(redirectTo(cfg, p.next), [sessionCookie(cfg, renewed), refreshCookie(cfg, rt, claims.sub)]);
}

/** AA-1399: does the CRM API still refuse the renewed token as `session_revoked`? (Any other answer: no.) */
async function stillRevoked(cfg: WebConfig, renewed: Omit<Session, "v" | "exp">): Promise<boolean> {
  const r = await fetchMemberships(cfg, { v: 1, exp: 0, ...renewed });
  return isRevoked(r);
}

function keptEmail(em: string | null | undefined): { em?: string } {
  return em ? { em } : {};
}
