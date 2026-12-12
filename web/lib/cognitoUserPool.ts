// web/lib/cognitoUserPool.ts — AA-1276: the public Cognito user-pool API as the CRM web calls it (no AWS credentials:
// the partner-web client id and its SECRET_HASH). Shared by the first password of an invitation (lib/firstPassword.ts,
// root ADR 0006f amendment A1) and the own "Forgot password" page (lib/passwordReset.ts, amendment A2). Never an
// Admin* call. A request body may hold a password or a code: it exists only in the request's memory and is never
// logged here.
import { createHmac } from "node:crypto";
import type { WebConfig } from "./config";
import type { Fetch } from "./oauth";

const CALL_TIMEOUT_MS = 10_000; // technical-constant

/** A Cognito error: its type without namespace, and its message. */
export interface CognitoError {
  type: string;
  message: string;
}

/** The SECRET_HASH of a confidential app client (Base64 HMAC-SHA256 of username + client id, keyed by the secret). */
export function secretHash(username: string, clientId: string, clientSecret: string): string {
  return createHmac("sha256", clientSecret).update(username + clientId).digest("base64");
}

/** The Cognito user-pool API endpoint of a Region. */
export function userPoolEndpoint(region: string): string {
  return `https://cognito-idp.${region}.amazonaws.com/`;
}

export type Answer = { ok: true; body: Record<string, unknown> } | { ok: false; error: CognitoError | null };

/** One call of the Cognito user-pool API (public, client-secret authenticated: no AWS credentials). */
export async function call(cfg: WebConfig, target: string, payload: Record<string, unknown>, fetchImpl: Fetch): Promise<Answer> {
  let res: Response;
  try {
    res = await fetchImpl(userPoolEndpoint(cfg.cognitoRegion), {
      method: "POST",
      headers: { "Content-Type": "application/x-amz-json-1.1", "X-Amz-Target": `AWSCognitoIdentityProviderService.${target}` },
      body: JSON.stringify(payload),
      cache: "no-store",
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, error: null };
  }
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (res.ok) return body ? { ok: true, body } : { ok: false, error: null };
  return { ok: false, error: cognitoError(body) };
}

/** Cognito's error answer (`__type`, possibly prefixed with a namespace and `#`, and its message), or null. */
function cognitoError(body: Record<string, unknown> | null): CognitoError | null {
  const raw = typeof body?.__type === "string" ? body.__type : "";
  const type = raw.split("#").pop() ?? "";
  if (!type) return null;
  const message = [body?.message, body?.Message].find((m): m is string => typeof m === "string") ?? "";
  return { type, message };
}

