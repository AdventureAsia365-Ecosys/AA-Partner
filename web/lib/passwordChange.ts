// web/lib/passwordChange.ts — AA-1276 (root ADR 0006f): Settings > Your password. A signed-in agency member changes
// their own password with Cognito ChangePassword, called server side with the access token of a fresh step-up sign-in
// (lib/passwordStepUp.ts; scope aws.cognito.signin.user.admin, never held by the everyday session), the current
// password and the new one. Cognito checks the current password, the pool's policy (length only, 14+) and throttles
// repeated attempts; the web first refuses one of the 3,000 most common passwords (lib/commonPasswords.ts). The CRM
// never stores or logs a password, and no password is sent anywhere but Cognito.
import { isCommonPassword } from "./commonPasswords";
import type { Fetch } from "./oauth";

/** The Cognito user-pool API host of the token's issuer (`https://cognito-idp.<region>.amazonaws.com/<pool>`). */
const ISSUER_RE = /^https:\/\/(cognito-idp\.[a-z0-9-]+\.amazonaws\.com)\/[A-Za-z0-9_-]+$/;
/**
 * technical-constant: the partner pool's minimum password length (AA-CIS-Infra identity_partner.tf password_policy,
 * length only). Shown on the page; Cognito enforces the real value. Equal to the common-password list's floor
 * (tests/passwordChange.test.ts).
 */
export const POOL_MIN_LENGTH = 14;
/** technical-constant: the longest password Cognito accepts. */
export const MAX_PASSWORD = 256;
const CALL_TIMEOUT_MS = 10_000; // technical-constant

export type PasswordRefusal =
  | "invalid_body" // a field missing, not a string, or longer than Cognito accepts
  | "password_same" // the new password is the current one
  | "password_common" // the new password is on the common-password list
  | "wrong_password" // Cognito: the current password is not right
  | "password_rejected" // Cognito: the new password breaks the pool's policy
  | "try_later" // Cognito throttled the attempts
  | "confirm_again" // no live step-up sign-in (expired, revoked or another person): confirm it's you again
  | "unavailable"; // Cognito did not answer, or an unknown error

export type PasswordChangeResult = { ok: true } | { ok: false; status: 400 | 401 | 422 | 429 | 502; detail: PasswordRefusal };

export interface PasswordChangeBody {
  current: string;
  next: string;
}

/** The two passwords of the request body, or null. Never trimmed: a password is used exactly as typed (V6.2.8). */
export function parseBody(body: unknown): PasswordChangeBody | null {
  const b = body as { current?: unknown; next?: unknown } | null;
  if (!b || typeof b.current !== "string" || typeof b.next !== "string") return null;
  if (!b.current || !b.next || b.current.length > MAX_PASSWORD || b.next.length > MAX_PASSWORD) return null;
  return { current: b.current, next: b.next };
}

/** What an attempt ended with, as the agency audit records it (API `audit_log.PASSWORD_OUTCOMES`). */
export type PasswordAuditOutcome = "changed" | Exclude<PasswordRefusal, "invalid_body" | "password_same">;

/** The audit outcome of an attempt, or null when nothing worth a row happened (a bad body, the same password). */
export function auditOutcome(result: PasswordChangeResult): PasswordAuditOutcome | null {
  if (result.ok) return "changed";
  return result.detail === "invalid_body" || result.detail === "password_same" ? null : result.detail;
}

/** A refusal decided before Cognito is called, or null. */
export function localRefusal(body: PasswordChangeBody): Refused | null {
  if (body.current === body.next) return { ok: false, status: 400, detail: "password_same" };
  if (isCommonPassword(body.next)) return { ok: false, status: 422, detail: "password_common" };
  return null;
}

/** The Cognito API endpoint for a token issuer, or null when the issuer is not a Cognito user pool. */
export function cognitoEndpoint(issuer: string): string | null {
  const m = ISSUER_RE.exec(issuer);
  return m ? `https://${m[1]}/` : null;
}

type Refused = Exclude<PasswordChangeResult, { ok: true }>;
const WRONG_PASSWORD: Refused = { ok: false, status: 400, detail: "wrong_password" };
const CONFIRM_AGAIN: Refused = { ok: false, status: 401, detail: "confirm_again" };
const REJECTED: Refused = { ok: false, status: 422, detail: "password_rejected" };
const TRY_LATER: Refused = { ok: false, status: 429, detail: "try_later" };
const UNAVAILABLE: Refused = { ok: false, status: 502, detail: "unavailable" };

/** Cognito error types (the name after any namespace and `#`) and what they mean here; NotAuthorizedException apart. */
const COGNITO_ERRORS: Readonly<Record<string, Refused>> = {
  InvalidPasswordException: REJECTED,
  PasswordHistoryPolicyViolationException: REJECTED,
  LimitExceededException: TRY_LATER,
  TooManyRequestsException: TRY_LATER,
  TooManyFailedAttemptsException: TRY_LATER,
  PasswordResetRequiredException: CONFIRM_AGAIN,
  UserNotFoundException: CONFIRM_AGAIN,
  UserNotConfirmedException: CONFIRM_AGAIN,
  ForbiddenException: CONFIRM_AGAIN,
};

/** Cognito's error type (`__type`, possibly prefixed with a namespace and `#`) and message mapped to a refusal. */
export function mapCognitoError(type: string, message: string): Refused {
  const name = type.split("#").pop() ?? "";
  // A wrong current password, or a token without the scope / revoked / expired: the latter needs a new step-up.
  if (name === "NotAuthorizedException") return /token|scope|revoked|expired/i.test(message) ? CONFIRM_AGAIN : WRONG_PASSWORD;
  return Object.hasOwn(COGNITO_ERRORS, name) ? COGNITO_ERRORS[name] : UNAVAILABLE;
}

/** Calls Cognito ChangePassword. The passwords are only sent to Cognito, never logged or kept. */
export async function changePassword(
  issuer: string,
  accessToken: string,
  body: PasswordChangeBody,
  fetchImpl: Fetch = fetch,
): Promise<PasswordChangeResult> {
  const endpoint = cognitoEndpoint(issuer);
  if (!endpoint) return CONFIRM_AGAIN;
  let res: Response;
  try {
    res = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-amz-json-1.1",
        "X-Amz-Target": "AWSCognitoIdentityProviderService.ChangePassword",
      },
      body: JSON.stringify({ AccessToken: accessToken, PreviousPassword: body.current, ProposedPassword: body.next }),
      cache: "no-store",
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch {
    return UNAVAILABLE;
  }
  if (res.ok) return { ok: true };
  let err: { __type?: unknown; message?: unknown; Message?: unknown } = {};
  try {
    err = (await res.json()) as typeof err;
  } catch {
    // not JSON: an unknown failure
  }
  const type = typeof err.__type === "string" ? err.__type : "";
  const message = typeof err.message === "string" ? err.message : typeof err.Message === "string" ? err.Message : "";
  return mapCognitoError(type, message);
}
