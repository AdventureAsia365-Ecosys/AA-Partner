// web/lib/authenticatorReset.ts — AA-1397 (root ADR 0006b amendment A2): Settings > Your password, "Replace my
// authenticator app". A signed-in member who still has the old app (a new phone) registers a new one with the access
// token of the "Your password" step-up sign-in (lib/passwordStepUp.ts; scope aws.cognito.signin.user.admin, the old
// app's code was asked there):
//   1. start: Cognito AssociateSoftwareToken gives a new secret; the page shows it as a setup key (and an otpauth://
//      link that opens an authenticator app on the phone). The old app keeps working until step 2.
//   2. verify: Cognito VerifySoftwareToken with a code of the new app; on SUCCESS Cognito replaces the old
//      authenticator with the new one, and SetUserMFAPreference keeps TOTP enabled and preferred.
// SetUserMFAPreference with TOTP off is not used: Cognito refuses it while the pool requires MFA. A member who lost the
// old app cannot pass the step-up; the agency owner or AA support resets it for them (API app/members/authenticator.py).
// No code, secret or token is logged or kept by the web.
import { cognitoEndpoint } from "./passwordChange";
import type { Fetch } from "./oauth";

const CALL_TIMEOUT_MS = 10_000; // technical-constant
/** The issuer and label an authenticator app shows for the new entry (otpauth:// key URI format). */
const APP_LABEL = "AA Partner";
/** A TOTP code of the pool: 6 digits (Cognito's software token MFA). */
const CODE_RE = /^\d{6}$/;

/** What a member's own replacement ended with, as the agency audit records it (API `authenticator.SELF_OUTCOMES`). */
export type AuthenticatorResetOutcome = "reset" | "wrong_code" | "confirm_again" | "try_later" | "reset_failed" | "unavailable";

type Refusal = Exclude<AuthenticatorResetOutcome, "reset">;
export type Refused = { ok: false; status: 400 | 401 | 429 | 502; detail: Refusal };
export type StartResult = { ok: true; secret: string } | Refused;
export type VerifyResult = { ok: true } | Refused;

const WRONG_CODE: Refused = { ok: false, status: 400, detail: "wrong_code" };
const CONFIRM_AGAIN: Refused = { ok: false, status: 401, detail: "confirm_again" };
const TRY_LATER: Refused = { ok: false, status: 429, detail: "try_later" };
const FAILED: Refused = { ok: false, status: 502, detail: "reset_failed" };
const UNAVAILABLE: Refused = { ok: false, status: 502, detail: "unavailable" };

const REFUSAL_BY_ERROR: Record<string, Refused> = {
  CodeMismatchException: WRONG_CODE,
  EnableSoftwareTokenMFAException: WRONG_CODE,
  NotAuthorizedException: CONFIRM_AGAIN,
  UserNotFoundException: CONFIRM_AGAIN,
  PasswordResetRequiredException: CONFIRM_AGAIN,
  ForbiddenException: CONFIRM_AGAIN,
  LimitExceededException: TRY_LATER,
  TooManyRequestsException: TRY_LATER,
  InvalidParameterException: FAILED,
  ResourceNotFoundException: FAILED,
  SoftwareTokenMFANotFoundException: FAILED,
};

/** Cognito's error type (after any namespace and `#`) mapped to a refusal. */
export function mapResetError(type: string): Refused {
  return REFUSAL_BY_ERROR[type.split("#").pop() ?? ""] ?? UNAVAILABLE;
}

/** A code typed by the person: spaces dropped; null unless it is 6 digits. */
export function parseCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const code = raw.replace(/\s+/g, "");
  return CODE_RE.test(code) ? code : null;
}

/** The otpauth:// key URI of the new secret (the label carries the person's address when the session knows it). */
export function otpauthUri(secret: string, email?: string | null): string {
  const label = encodeURIComponent(email ? `${APP_LABEL}:${email}` : APP_LABEL);
  return `otpauth://totp/${label}?secret=${encodeURIComponent(secret)}&issuer=${encodeURIComponent(APP_LABEL)}`;
}

async function cognito<T>(endpoint: string, target: string, body: unknown, fetchImpl: Fetch): Promise<{ ok: true; body: T } | Refused> {
  let res: Response;
  try {
    res = await fetchImpl(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-amz-json-1.1", "X-Amz-Target": `AWSCognitoIdentityProviderService.${target}` },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch {
    return UNAVAILABLE;
  }
  const answer = ((await res.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  if (res.ok) return { ok: true, body: answer as T };
  return mapResetError(typeof answer.__type === "string" ? answer.__type : "");
}

/** Step 1: a new authenticator secret for the person (nothing changes until it is verified). */
export async function startReplacement(issuer: string, accessToken: string, fetchImpl: Fetch = fetch): Promise<StartResult> {
  const endpoint = cognitoEndpoint(issuer);
  if (!endpoint) return CONFIRM_AGAIN;
  const r = await cognito<{ SecretCode?: unknown }>(endpoint, "AssociateSoftwareToken", { AccessToken: accessToken }, fetchImpl);
  if (!r.ok) return r;
  return typeof r.body.SecretCode === "string" && r.body.SecretCode ? { ok: true, secret: r.body.SecretCode } : FAILED;
}

/**
 * Step 2: verify a code of the new app. On SUCCESS Cognito replaces the old authenticator; TOTP then stays enabled and
 * preferred (a failure of that second call is not a failure: the pool requires MFA, so TOTP is asked anyway).
 */
export async function verifyReplacement(issuer: string, accessToken: string, code: string, fetchImpl: Fetch = fetch): Promise<VerifyResult> {
  const endpoint = cognitoEndpoint(issuer);
  if (!endpoint) return CONFIRM_AGAIN;
  const body = { AccessToken: accessToken, UserCode: code, FriendlyDeviceName: APP_LABEL };
  const r = await cognito<{ Status?: unknown }>(endpoint, "VerifySoftwareToken", body, fetchImpl);
  if (!r.ok) return r;
  if (r.body.Status !== "SUCCESS") return WRONG_CODE;
  const prefer = { AccessToken: accessToken, SoftwareTokenMfaSettings: { Enabled: true, PreferredMfa: true } };
  await cognito(endpoint, "SetUserMFAPreference", prefer, fetchImpl);
  return { ok: true };
}

/** The audit outcome of a verify attempt. */
export function resetAuditOutcome(result: VerifyResult): AuthenticatorResetOutcome {
  return result.ok ? "reset" : result.detail;
}
