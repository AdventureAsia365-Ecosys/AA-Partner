// web/lib/oauth.ts
// AA-935 — Cognito managed login, authorization code flow with PKCE (S256), confidential client (client secret on the
// server only). The web never verifies the access token itself: the CRM API does on every call (route classes, ADR
// 0006b decision 6). Here the token's claims are only read to know whose session it is (sub, iss, client) and when it
// expires; a token whose token_use / client_id do not match this client is refused anyway.

//
// AA-1019: the same flow serves the AA staff console with the WORKFORCE crm-staff client (lib/staffSession.ts
// staffClient): every function takes an OAuthClient, which the agency WebConfig satisfies as it is.

import { createHash, randomBytes } from "node:crypto";

/** One confidential Cognito app client on this host. The agency WebConfig is one (paths default to the agency's). */
export interface OAuthClient {
  publicOrigin: string;
  cognitoDomain: string;
  cognitoClientId: string;
  cognitoClientSecret: string;
  /** Default "/auth/callback". */
  callbackPath?: string;
  /** The page Cognito's logout returns to. Default "/signed-out". */
  logoutPath?: string;
}

export const SCOPES = "openid email profile";
/**
 * AA-1276 (root ADR 0006f): the Cognito self-service scope. Only the "Your password" step-up sign-in asks for it
 * (authorizeUrl `stepUp`); the everyday session never holds it (the callback refuses an everyday token that carries
 * it, and a step-up token that does not).
 */
export const SELF_SERVICE_SCOPE = "aws.cognito.signin.user.admin";
const TOKEN_TIMEOUT_MS = 10_000;

export type Fetch = typeof fetch;

export interface TokenSet {
  accessToken: string;
  refreshToken: string | null;
  expiresIn: number;
  /** AA-1036: the OIDC id token (scope openid), read only for the person's own e-mail (idTokenEmail). */
  idToken: string | null;
}

export interface AccessClaims {
  sub: string;
  iss: string;
  clientId: string;
  exp: number;
  /** cognito:groups (strings only). Shown by the staff console; the API decides on its own copy of the token. */
  groups: string[];
  /** AA-1276: the token's `scope` claim split on spaces (empty when absent). */
  scopes: string[];
  /** AA-1276: `auth_time` (epoch seconds of the sign-in that produced the token), or null when absent. */
  authTime: number | null;
  /**
   * AA-1399 (S311): `sid`, the Cognito session id, present while the pool's session tracking is on (AA-CIS-Infra
   * identity_partner.tf); null when absent. Its presence is what makes `auth_time` a real sign-in on the partner pool
   * (partner-web never answers silently from a managed-login session there).
   */
  sessionId: string | null;
}

export class OAuthError extends Error {
  constructor(
    readonly code: string,
    readonly status: number = 0,
  ) {
    super(code);
  }
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function callbackUrl(cfg: OAuthClient): string {
  return `${cfg.publicOrigin}${cfg.callbackPath ?? "/auth/callback"}`;
}

/**
 * The managed-login authorize URL. `stepUp` (AA-1276, root ADR 0006f) asks for the self-service scope as well and for
 * a fresh sign-in (`prompt=login`: password and authenticator code again, even with a live managed-login session).
 * `prompt=login` is only a request to Cognito: the callback also checks the token's `auth_time`.
 */
export function authorizeUrl(
  cfg: OAuthClient,
  p: {
    state: string;
    verifier: string;
    nonce: string;
    lang: "en" | "vi";
    stepUp?: boolean;
    forgot?: boolean;
    /** AA-1399: a full sign-in after the person's sessions were ended (`prompt=login`, lib/reauth.ts). */
    reauth?: boolean;
    /** AA-1399: the person's own e-mail, prefilled on managed login (`login_hint`); only with `reauth`. */
    loginHint?: string;
    /** AA-1276: the invited address after its first password was chosen on the join page (`login_hint` only, no
     *  `prompt=login`: app/join/sign-in/route.ts). */
    invitee?: string;
  },
): string {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: cfg.cognitoClientId,
    redirect_uri: callbackUrl(cfg),
    scope: p.stepUp ? `${SCOPES} ${SELF_SERVICE_SCOPE}` : SCOPES,
    state: p.state,
    nonce: p.nonce,
    code_challenge: pkceChallenge(p.verifier),
    code_challenge_method: "S256",
    lang: p.lang,
  });
  if (p.stepUp || p.reauth) q.set("prompt", "login");
  const hint = p.reauth ? p.loginHint : p.invitee;
  if (hint) q.set("login_hint", hint);
  // AA-1397: managed login's "Forgot your password?" page takes the authorize parameters and, after the reset, goes
  // on to its sign-in page and back to the callback like any sign-in (never with the step-up scope).
  if (p.forgot && !p.stepUp) return `${cfg.cognitoDomain}/forgotPassword?${q.toString()}`;
  return `${cfg.cognitoDomain}/oauth2/authorize?${q.toString()}`;
}

export function logoutUrl(cfg: OAuthClient): string {
  const q = new URLSearchParams({ client_id: cfg.cognitoClientId, logout_uri: `${cfg.publicOrigin}${cfg.logoutPath ?? "/signed-out"}` });
  return `${cfg.cognitoDomain}/logout?${q.toString()}`;
}

function basicAuth(cfg: OAuthClient): string {
  const id = encodeURIComponent(cfg.cognitoClientId);
  const secret = encodeURIComponent(cfg.cognitoClientSecret);
  return `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`;
}

async function tokenCall(cfg: OAuthClient, body: URLSearchParams, fetchImpl: Fetch): Promise<TokenSet> {
  let res: Response;
  try {
    res = await fetchImpl(`${cfg.cognitoDomain}/oauth2/token`, {
      method: "POST",
      headers: { Authorization: basicAuth(cfg), "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      cache: "no-store",
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
    });
  } catch {
    throw new OAuthError("token_endpoint_unreachable");
  }
  if (!res.ok) {
    // Cognito answers 400 invalid_grant for a used / expired code or a revoked refresh token.
    throw new OAuthError(res.status === 400 ? "invalid_grant" : "token_endpoint_error", res.status);
  }
  const json = (await res.json()) as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; id_token?: unknown };
  if (typeof json.access_token !== "string" || typeof json.expires_in !== "number") {
    throw new OAuthError("token_response_invalid", res.status);
  }
  return {
    accessToken: json.access_token,
    refreshToken: typeof json.refresh_token === "string" ? json.refresh_token : null,
    expiresIn: json.expires_in,
    idToken: typeof json.id_token === "string" ? json.id_token : null,
  };
}

export function exchangeCode(cfg: OAuthClient, code: string, verifier: string, fetchImpl: Fetch = fetch) {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: cfg.cognitoClientId,
    code,
    redirect_uri: callbackUrl(cfg),
    code_verifier: verifier,
  });
  return tokenCall(cfg, body, fetchImpl);
}

export function refreshTokens(cfg: OAuthClient, refreshToken: string, fetchImpl: Fetch = fetch) {
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: cfg.cognitoClientId,
    refresh_token: refreshToken,
  });
  return tokenCall(cfg, body, fetchImpl);
}

/** Revoke a refresh token at sign-out (best effort: the session cookies are cleared either way). */
export async function revoke(cfg: OAuthClient, refreshToken: string, fetchImpl: Fetch = fetch): Promise<boolean> {
  try {
    const res = await fetchImpl(`${cfg.cognitoDomain}/oauth2/revoke`, {
      method: "POST",
      headers: { Authorization: basicAuth(cfg), "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: refreshToken, client_id: cfg.cognitoClientId }).toString(),
      cache: "no-store",
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** The claims of a Cognito access token issued to THIS client, or an OAuthError. No signature check (see above). */
export function accessClaims(cfg: OAuthClient, token: string): AccessClaims {
  const parts = token.split(".");
  if (parts.length !== 3) throw new OAuthError("token_malformed");
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    throw new OAuthError("token_malformed");
  }
  const { sub, iss, client_id: clientId, exp, token_use: use } = payload;
  if (use !== "access" || clientId !== cfg.cognitoClientId) throw new OAuthError("token_wrong_client");
  if (typeof sub !== "string" || typeof iss !== "string" || typeof exp !== "number") {
    throw new OAuthError("token_malformed");
  }
  return { sub, iss, clientId, exp, ...optionalClaims(payload) };
}

/** technical-constant: the longest `sid` read (Cognito session ids are 28 characters). */
const MAX_SESSION_ID = 128;

/** The claims a token may lack: groups, the AA-1276 scope list, auth_time and the AA-1399 sid (empty / null when absent). */
function optionalClaims(payload: Record<string, unknown>): Pick<AccessClaims, "groups" | "scopes" | "authTime" | "sessionId"> {
  const raw = payload["cognito:groups"];
  const groups = Array.isArray(raw) ? raw.filter((g): g is string => typeof g === "string") : [];
  const scope = payload.scope;
  const scopes = typeof scope === "string" ? scope.split(" ").filter(Boolean) : [];
  const at = payload.auth_time;
  const authTime = typeof at === "number" && Number.isFinite(at) ? at : null;
  const sid = payload.sid;
  const sessionId = typeof sid === "string" && sid.trim() && sid.length <= MAX_SESSION_ID ? sid : null;
  return { groups, scopes, authTime, sessionId };
}

const MAX_EMAIL = 254;

/**
 * AA-1036 (an AA-1007 leftover): the signed-in person's own e-mail from the id token the token endpoint returned with
 * the access token, or null. Same trust as {@link accessClaims}: the token comes straight from Cognito over TLS on the
 * back channel, so the signature is not checked, but it must be an id token for THIS client and the SAME person as the
 * access token (`sub`). The address is kept only inside the sealed session cookie and shown to that person alone.
 */
export function idTokenEmail(cfg: OAuthClient, idToken: string | null | undefined, sub: string): string | null {
  if (!idToken) return null;
  const parts = idToken.split(".");
  if (parts.length !== 3) return null;
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
  const aud = payload.aud;
  const forClient = aud === cfg.cognitoClientId || (Array.isArray(aud) && aud.includes(cfg.cognitoClientId));
  if (payload.token_use !== "id" || !forClient || payload.sub !== sub) return null;
  const email = typeof payload.email === "string" ? payload.email.trim() : "";
  if (!email || email.length > MAX_EMAIL || !/^[^\s@]+@[^\s@]+$/.test(email)) return null;
  return email;
}
