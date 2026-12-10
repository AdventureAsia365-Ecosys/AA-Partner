// GET /auth/callback?code=…&state=… — finish sign-in: check state against the sealed attempt, exchange the code with
// the PKCE verifier, keep the tokens in sealed httpOnly cookies, go back to the page the person asked for. AA-935.
// AA-1386 (iOS installed-app spike): every outcome of a sign-in started from the installed app is logged with
// `launch: "app"` (read from the state's prefix, so a callback that arrives without the attempt cookie, as in another
// cookie jar, is still attributed); a browser sign-in logs as before, plus the reason of a refused callback.
// AA-1276 (root ADR 0006f): an attempt sealed with `p: "password"` is the step-up sign-in of Settings > Your password
// (lib/passwordStepUp.ts): it never touches the everyday session, and a refused step-up goes back to the password page
// instead of signing the person out, whatever the refusal: Cognito's `error` (e.g. `invalid_scope` before the Infra
// change is applied), a missing or expired attempt cookie (recognised by the step-up state prefix), a state mismatch,
// or a refused token. An everyday sign-in whose token carries the self-service scope is refused.
// AA-1397: the step-up tokens go into two cookies (access, refresh); a step-up whose cookie would pass the browser's
// limit is refused as `cookie_too_large` (tokens revoked), and the "ok" log line carries the cookie sizes, so the log
// tells the truth when the browser would drop the cookie (S309: a 4,470-byte cookie was logged "ok" and dropped).
// AA-1399: an everyday sign-in that finishes drops the "reauth" marker (lib/reauth.ts): the full sign-in it asked for
// is done. A step-up never touches it.
import type { NextRequest } from "next/server";
import { launchOfState } from "@/lib/agencyApp";
import { requestConfig, type WebConfig } from "@/lib/config";
import { accessClaims, exchangeCode, idTokenEmail, OAuthError, revoke, type AccessClaims, type TokenSet } from "@/lib/oauth";
import {
  cookieSizes, everydayRefusal, isStepUpState, PASSWORD_PAGE, PASSWORD_PAGE_FAILED, stepUpCookies, stepUpRefusal,
} from "@/lib/passwordStepUp";
import { reauthCleared } from "@/lib/reauth";
import { redirectTo, withCookies } from "@/lib/respond";
import {
  clearedCookies, cookieNames, readSession, readTx, refreshCookie, sessionCookie, type CookieReader, type OAuthTx,
} from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const cfg = requestConfig(request);
  if (!cfg.authConfigured) return redirectTo(cfg, "/signed-out?reason=unavailable", 307, request.nextUrl.origin);
  const params = request.nextUrl.searchParams;
  const tx = readTx(cfg, request.cookies);
  const code = params.get("code");
  const state = params.get("state");
  const launch = launchOfState(state);
  const failed = () => withCookies(redirectTo(cfg, "/signed-out?reason=failed"), clearedCookies(cfg));
  const refused = refusal(tx, code, state, params.get("error"));
  // A step-up attempt (sealed `p`, or the step-up state when the attempt cookie is gone) never signs the person out.
  const stepUp = tx?.p === "password" || isStepUpState(state);
  if (refused) {
    if (stepUp) return stepUpBack(cfg, refused, tx?.p === "password");
    console.warn(JSON.stringify({ event: "crm_web_sign_in_failed", code: refused, launch }));
    return failed();
  }
  if (!tx || !code) return failed(); // narrowed by refusal() above
  if (tx.p === "password") return stepUpCallback(cfg, request.cookies, tx, code);
  return everydayCallback(cfg, tx, code, launch, failed);
}

/** The everyday sign-in: exchange the code, open the session (agency picked later), expire the attempt. */
async function everydayCallback(
  cfg: WebConfig,
  tx: OAuthTx,
  code: string,
  launch: ReturnType<typeof launchOfState>,
  failed: () => Response,
) {
  try {
    const tokens = await exchangeCode(cfg, code, tx.verifier);
    const claims = accessClaims(cfg, tokens.accessToken);
    const scopeRefused = everydayRefusal(claims);
    if (scopeRefused) {
      console.warn(JSON.stringify({ event: "crm_web_sign_in_failed", code: scopeRefused, launch }));
      if (tokens.refreshToken) await revoke(cfg, tokens.refreshToken);
      return failed();
    }
    const cookies = [
      sessionCookie(cfg, {
        at: tokens.accessToken,
        atExp: claims.exp,
        iss: claims.iss,
        sub: claims.sub,
        cid: claims.clientId,
        tid: null,
        // AA-940: a sign-in to record once an agency is picked (/auth/agency).
        si: 1,
        // AA-1036: the person's own e-mail (id token), for the studio's "signed in as".
        ...emailOf(cfg, tokens.idToken, claims.sub),
      }),
      // The attempt is used up: expire it.
      { ...clearedCookies(cfg).find((c) => c.name === cookieNames(cfg).tx)! },
      // AA-1399: the full sign-in a revoked session asked for is done.
      reauthCleared(cfg),
    ];
    if (tokens.refreshToken) cookies.push(refreshCookie(cfg, tokens.refreshToken, claims.sub));
    if (launch === "app") console.info(JSON.stringify({ event: "crm_web_sign_in_done", launch }));
    return withCookies(redirectTo(cfg, tx.next), cookies);
  } catch (err) {
    if (err instanceof OAuthError) {
      console.warn(JSON.stringify({ event: "crm_web_sign_in_failed", code: err.code, status: err.status, launch }));
      return failed();
    }
    throw err;
  }
}

/**
 * The end of a step-up callback: one log line with the outcome code, then the password page (`?confirm=failed` unless
 * "ok"). The everyday session is left as it is; the attempt cookie is expired only when it was the step-up's own (a
 * stray step-up state must not end an everyday attempt in progress).
 */
function stepUpBack(cfg: WebConfig, outcome: string, clearTx: boolean, detail: { bytes?: number[] } = {}) {
  console.info(JSON.stringify({ event: "crm_web_password_step_up", outcome, ...detail }));
  const res = redirectTo(cfg, outcome === "ok" ? PASSWORD_PAGE : PASSWORD_PAGE_FAILED);
  return clearTx ? withCookies(res, [txCleared(cfg)]) : res;
}

/** The attempt cookie, expired (the attempt is used up). */
function txCleared(cfg: WebConfig) {
  return clearedCookies(cfg).find((c) => c.name === cookieNames(cfg).tx)!;
}

/**
 * AA-1276: finish the step-up sign-in of Settings > Your password. The everyday session must be live and belong to the
 * same person; the token must carry the self-service scope and come from a fresh sign-in. On success only the sealed
 * step-up cookie (Path /auth/password) is set; on any refusal the tokens just issued are revoked and the person goes
 * back to the page, still signed in. One log line with the outcome code only.
 */
async function stepUpCallback(cfg: WebConfig, jar: CookieReader, tx: OAuthTx, code: string) {
  const back = (outcome: string, detail: { bytes?: number[] } = {}) => stepUpBack(cfg, outcome, true, detail);
  const session = readSession(cfg, jar);
  const got = await stepUpTokens(cfg, tx, code);
  if ("refused" in got) return back(got.refused);
  const { tokens, claims } = got;
  const refused = stepUpRefusal(claims, session?.sub ?? null, tx.t);
  if (refused) {
    await revokeIssued(cfg, tokens);
    return back(refused);
  }
  const cookies = stepUpCookies(cfg, {
    at: tokens.accessToken,
    atExp: claims.exp,
    rt: tokens.refreshToken,
    sub: claims.sub,
    iss: claims.iss,
    authTime: claims.authTime!,
  });
  // A cookie the browser would drop silently is a failed step-up, not an "ok" (AA-1397).
  const { bytes, tooLarge } = cookieSizes(cookies);
  if (tooLarge) {
    await revokeIssued(cfg, tokens);
    return back("cookie_too_large", { bytes });
  }
  return withCookies(back("ok", { bytes }), cookies);
}

/** Exchange the step-up code and read its access token: the tokens and claims, or the refusal code (tokens revoked). */
async function stepUpTokens(
  cfg: WebConfig,
  tx: OAuthTx,
  code: string,
): Promise<{ tokens: TokenSet; claims: AccessClaims } | { refused: string }> {
  let tokens: TokenSet;
  try {
    tokens = await exchangeCode(cfg, code, tx.verifier);
  } catch (err) {
    if (err instanceof OAuthError) return { refused: err.code };
    throw err;
  }
  try {
    return { tokens, claims: accessClaims(cfg, tokens.accessToken) };
  } catch (err) {
    await revokeIssued(cfg, tokens);
    if (err instanceof OAuthError) return { refused: err.code };
    throw err;
  }
}

/** Revoke the refresh token a refused step-up just received (nothing to do without one). */
async function revokeIssued(cfg: WebConfig, tokens: TokenSet) {
  if (tokens.refreshToken) await revoke(cfg, tokens.refreshToken);
}

function emailOf(cfg: Parameters<typeof idTokenEmail>[0], idToken: string | null, sub: string): { em?: string } {
  const em = idTokenEmail(cfg, idToken, sub);
  return em ? { em } : {};
}

/**
 * Why a callback is refused before the code exchange, or null. Codes only (no value of the request): Cognito's own
 * `error` (the person cancelled, or the pool refused), no attempt cookie (expired, or set in another cookie jar), a
 * missing code or state, or a state that is not the attempt's.
 */
function refusal(tx: { state: string } | null, code: string | null, state: string | null, error: string | null): string | null {
  if (error) return "provider_error";
  if (!tx) return "tx_missing";
  if (!code || !state) return "params_missing";
  if (state !== tx.state) return "state_mismatch";
  return null;
}
