// web/lib/firstPassword.ts — AA-1276 (root ADR 0006f amendment A1, tech lead decision D10 = a, S311): an invited
// agency member chooses their FIRST password on the join page, and the web refuses one of the 3,000 most common
// passwords before Cognito sees it (OWASP ASVS 5.0 V6.2.4 for invitations; Settings > Your password does the same for
// a change, lib/passwordChange.ts).
//
// How (S311 spike on Dev, E2E invitee only: Cognito stores the chosen password, UserStatus CONFIRMED, before the
// authenticator is set up, and the one-time password stops working):
//   1. InitiateAuth USER_AUTH, PREFERRED_CHALLENGE=PASSWORD, with the sealed one-time password and the SECRET_HASH of
//      the partner-web client (public Cognito API, no AWS credentials, never an Admin* call);
//   2. NEW_PASSWORD_REQUIRED -> RespondToAuthChallenge with the chosen password;
//   3. Cognito answers MFA_SETUP (the partner pool requires MFA): the password is saved. That session is dropped; the
//      web never sets up the authenticator and holds no token. The person then signs in on managed login with the
//      chosen password and sets up the authenticator app there, as before.
// The passwords exist only in this request's memory: never logged, never stored, sent only to Cognito.
import type { WebConfig } from "./config";
import { isCommonPassword } from "./commonPasswords";
import { call, secretHash, type Answer, type CognitoError } from "./cognitoUserPool";
import type { Fetch } from "./oauth";
import { MAX_PASSWORD, POOL_MIN_LENGTH } from "./passwordChange";

export { secretHash, userPoolEndpoint, type CognitoError } from "./cognitoUserPool";

export type FirstPasswordRefusal =
  | "invalid_body" // a field missing, not a string, or longer than Cognito accepts
  | "password_mismatch" // the two fields differ
  | "password_short" // shorter than the pool's minimum
  | "password_common" // on the common-password list (no Cognito call)
  | "password_rejected" // Cognito: the pool's policy refused it
  | "temporary_expired" // Cognito: the one-time password no longer works (one day, or already replaced)
  | "try_later" // Cognito throttled the attempts
  | "unavailable"; // Cognito did not answer, or answered something unknown

/** What the first-password step ended with. `already_set`: the chosen password was already saved (a second submit). */
export type FirstPasswordResult =
  | { ok: true; outcome: "set" | "already_set" }
  | { ok: false; status: 400 | 410 | 422 | 429 | 502; detail: FirstPasswordRefusal };

type Refused = Exclude<FirstPasswordResult, { ok: true }>;

export interface FirstPasswordBody {
  password: string;
  repeat: string;
}

/** The two fields of the request body, or null. Never trimmed: a password is used exactly as typed (V6.2.8). */
export function parseFirstPassword(body: unknown): FirstPasswordBody | null {
  const b = body as { password?: unknown; repeat?: unknown } | null;
  if (!b || typeof b.password !== "string" || typeof b.repeat !== "string") return null;
  if (!b.password || b.password.length > MAX_PASSWORD || b.repeat.length > MAX_PASSWORD) return null;
  return { password: b.password, repeat: b.repeat };
}

/** A refusal decided before Cognito is called (the order the person fixes them in), or null. */
export function localFirstRefusal(body: FirstPasswordBody): Refused | null {
  if (body.password !== body.repeat) return { ok: false, status: 400, detail: "password_mismatch" };
  if (body.password.length < POOL_MIN_LENGTH) return { ok: false, status: 422, detail: "password_short" };
  if (isCommonPassword(body.password)) return { ok: false, status: 422, detail: "password_common" };
  return null;
}

const REJECTED: Refused = { ok: false, status: 422, detail: "password_rejected" };
const EXPIRED: Refused = { ok: false, status: 410, detail: "temporary_expired" };
const TRY_LATER: Refused = { ok: false, status: 429, detail: "try_later" };
const UNAVAILABLE: Refused = { ok: false, status: 502, detail: "unavailable" };

/** Cognito error types (the name after any namespace and `#`) and what they mean here; NotAuthorizedException apart. */
const COGNITO_ERRORS: Readonly<Record<string, Refused>> = {
  InvalidPasswordException: REJECTED,
  PasswordHistoryPolicyViolationException: REJECTED,
  LimitExceededException: TRY_LATER,
  TooManyRequestsException: TRY_LATER,
  TooManyFailedAttemptsException: TRY_LATER,
  // The account is gone (the CRM deletes a never-signed-in account) or must be reset: a new invitation helps.
  UserNotFoundException: EXPIRED,
  PasswordResetRequiredException: EXPIRED,
  UserNotConfirmedException: EXPIRED,
};

/** Cognito's error mapped to a refusal. NotAuthorizedException: throttled sign-in ("attempts exceeded") or a one-time
 *  password that no longer works (expired, or already replaced by a chosen password). */
export function mapFirstPasswordError(err: CognitoError): Refused {
  if (err.type === "NotAuthorizedException") return /attempts exceeded/i.test(err.message) ? TRY_LATER : EXPIRED;
  return Object.hasOwn(COGNITO_ERRORS, err.type) ? COGNITO_ERRORS[err.type] : UNAVAILABLE;
}

/** The challenge Cognito answered (after a SELECT_CHALLENGE, the password one), or the error. */
async function signInChallenge(cfg: WebConfig, email: string, password: string, hash: string, fetchImpl: Fetch): Promise<Answer> {
  const first = await call(
    cfg,
    "InitiateAuth",
    {
      ClientId: cfg.cognitoClientId,
      AuthFlow: "USER_AUTH",
      AuthParameters: { USERNAME: email, PREFERRED_CHALLENGE: "PASSWORD", PASSWORD: password, SECRET_HASH: hash },
    },
    fetchImpl,
  );
  if (!first.ok || first.body.ChallengeName !== "SELECT_CHALLENGE") return first;
  return call(
    cfg,
    "RespondToAuthChallenge",
    {
      ClientId: cfg.cognitoClientId,
      ChallengeName: "SELECT_CHALLENGE",
      Session: first.body.Session,
      ChallengeResponses: { USERNAME: email, ANSWER: "PASSWORD", PASSWORD: password, SECRET_HASH: hash },
    },
    fetchImpl,
  );
}

/**
 * The one-time password was refused. Refused but not as expired (a second submit of this form after the first one
 * saved the chosen password): when the chosen password now leads to the next factor, it is `already_set`.
 */
async function refusedStart(
  cfg: WebConfig, email: string, chosen: string, hash: string, error: CognitoError | null, fetchImpl: Fetch,
): Promise<FirstPasswordResult> {
  if (!error) return UNAVAILABLE;
  const refused = mapFirstPasswordError(error);
  if (refused.detail !== "temporary_expired" || /expired/i.test(error.message)) return refused;
  const again = await signInChallenge(cfg, email, chosen, hash, fetchImpl);
  return again.ok && passwordAccepted(again.body) ? { ok: true, outcome: "already_set" } : refused;
}

/** The chosen password is the account's password: Cognito asks for the next factor (or would sign in). */
function passwordAccepted(body: Record<string, unknown>): boolean {
  const challenge = body.ChallengeName;
  return challenge === "MFA_SETUP" || challenge === "SOFTWARE_TOKEN_MFA" || challenge === "SELECT_MFA_TYPE" || "AuthenticationResult" in body;
}

/**
 * Saves the first password of an invited account: the one-time password, then the chosen one. Returns `set`, or
 * `already_set` when the one-time password no longer works but the chosen one does (a second submit of the same
 * form, sent before the first answer arrived), or the refusal. Never logs or keeps a password; drops every session.
 */
export async function setFirstPassword(
  cfg: WebConfig,
  email: string,
  temporary: string,
  chosen: string,
  fetchImpl: Fetch = fetch,
): Promise<FirstPasswordResult> {
  const hash = secretHash(email, cfg.cognitoClientId, cfg.cognitoClientSecret);
  const started = await signInChallenge(cfg, email, temporary, hash, fetchImpl);
  if (!started.ok) return refusedStart(cfg, email, chosen, hash, started.error, fetchImpl);
  // Any other first challenge: the account already has its own password (the one-time password cannot lead there).
  if (started.body.ChallengeName !== "NEW_PASSWORD_REQUIRED") return EXPIRED;
  const answered = await call(
    cfg,
    "RespondToAuthChallenge",
    {
      ClientId: cfg.cognitoClientId,
      ChallengeName: "NEW_PASSWORD_REQUIRED",
      Session: started.body.Session,
      ChallengeResponses: { USERNAME: email, NEW_PASSWORD: chosen, SECRET_HASH: hash },
    },
    fetchImpl,
  );
  if (!answered.ok) return answered.error ? mapFirstPasswordError(answered.error) : UNAVAILABLE;
  // MFA_SETUP on the partner pool: the password is saved; the session (and any token) is dropped here, unused.
  return passwordAccepted(answered.body) ? { ok: true, outcome: "set" } : UNAVAILABLE;
}

/** The log / audit outcome code of an attempt (never a password). */
export function firstPasswordOutcome(result: FirstPasswordResult): string {
  return result.ok ? result.outcome : result.detail;
}
