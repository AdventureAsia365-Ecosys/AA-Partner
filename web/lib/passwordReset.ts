// web/lib/passwordReset.ts — AA-1276 slice 2 (root ADR 0006f amendment A2, tech lead S311 "complete it and match
// commercial sites"): the CRM web's own "Forgot password" page, instead of managed login's.
//
//   1. e-mail address -> POST /auth/forgot/code: the CRM API's throttle first (per client address, and per e-mail
//      address digest for this step: settings crm.rate.password_reset_per_*), then Cognito ForgotPassword with the
//      SECRET_HASH of partner-web (public API, no AWS credentials, never an Admin* call). Cognito mails a code to the
//      verified address (one hour). The answer is the SAME whether or not the address has an account: the partner-web
//      client runs PreventUserExistenceErrors, every Cognito refusal of this step answers "sent" like a success, and
//      every path that passes the throttle makes exactly one Cognito call (no account lookup of our own);
//   2. code + new password twice -> POST /auth/forgot/confirm: two different fields, a password under the pool's
//      minimum and one of the 3,000 most common passwords are refused BEFORE anything else (no throttle slot, no
//      Cognito call), then the throttle, then Cognito ConfirmForgotPassword. Friendly refusals: a wrong code (also what
//      Cognito answers for an address without an account), an expired code (send a new one), too many tries;
//   3. "Sign in": managed login as before (password, then the authenticator app: a reset never touches the second
//      factor, so the mailbox alone never signs anyone in).
// The address, the code and the passwords exist only in this request's memory: never logged, never stored; the API
// gets only a SHA-256 of the lower-cased address. One log line per decided attempt, with the step and outcome code.
import { createHash } from "node:crypto";
import { call, secretHash, type CognitoError } from "./cognitoUserPool";
import type { WebConfig } from "./config";
import { isCommonPassword } from "./commonPasswords";
import type { Fetch } from "./oauth";
import { MAX_PASSWORD, POOL_MIN_LENGTH } from "./passwordChange";

const GATE_TIMEOUT_MS = 10_000; // technical-constant: the CRM API answers in milliseconds
const MAX_EMAIL = 254; // technical-constant: RFC 5321 path limit
const CODE = /^\d{6}$/; // Cognito's confirmation codes are six digits

export type ResetStep = "code" | "confirm";

export type ResetRefusal =
  | "invalid_body" // a field missing, not a string, or too long
  | "email_invalid" // not an e-mail address
  | "password_mismatch" // the two fields differ
  | "password_short" // shorter than the pool's minimum
  | "password_common" // on the common-password list (no Cognito call)
  | "password_rejected" // Cognito: the pool's policy refused it
  | "code_wrong" // the code is not right (Cognito answers the same for an address without an account)
  | "code_expired" // the code is older than one hour, or a newer one was sent
  | "try_later" // our throttle, or Cognito's
  | "unavailable"; // Cognito or the CRM API did not answer

export type ResetResult =
  | { ok: true; outcome: "sent" | "reset" }
  | { ok: false; status: 400 | 422 | 429 | 502; detail: ResetRefusal };

type Refused = Exclude<ResetResult, { ok: true }>;

const INVALID: Refused = { ok: false, status: 400, detail: "invalid_body" };
const EMAIL_INVALID: Refused = { ok: false, status: 422, detail: "email_invalid" };
const CODE_WRONG: Refused = { ok: false, status: 422, detail: "code_wrong" };
const CODE_EXPIRED: Refused = { ok: false, status: 422, detail: "code_expired" };
const REJECTED: Refused = { ok: false, status: 422, detail: "password_rejected" };
const TRY_LATER: Refused = { ok: false, status: 429, detail: "try_later" };
const UNAVAILABLE: Refused = { ok: false, status: 502, detail: "unavailable" };

/** The address as typed, trimmed (the pool's usernames are case-insensitive e-mails), or null when it cannot be one. */
export function normaliseEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim();
  if (!email || email.length > MAX_EMAIL || /\s/.test(email)) return null;
  const at = email.indexOf("@");
  return at > 0 && at === email.lastIndexOf("@") && at < email.length - 1 ? email : null;
}

/** The key the CRM API throttles on: SHA-256 (hex) of the lower-cased address. The API never sees the address. */
export function addressKey(email: string): string {
  return createHash("sha256").update(email.toLowerCase()).digest("hex");
}

/** Step 1's body: the address, or a refusal decided without any call. */
export function parseCodeRequest(body: unknown): { email: string } | Refused {
  const b = body as { email?: unknown } | null;
  if (!b || typeof b.email !== "string" || b.email.length > MAX_EMAIL * 2) return INVALID;
  const email = normaliseEmail(b.email);
  return email ? { email } : EMAIL_INVALID;
}

export interface ConfirmBody {
  email: string;
  code: string;
  password: string;
  repeat: string;
}

/** The four strings of step 2's body, untouched, or null (missing, not a string, or longer than Cognito accepts). */
function confirmFields(body: unknown): ConfirmBody | null {
  const b = body as Partial<Record<keyof ConfirmBody, unknown>> | null;
  const fields = [b?.email, b?.code, b?.password, b?.repeat];
  if (!fields.every((f): f is string => typeof f === "string")) return null;
  const [email, code, password, repeat] = fields;
  const tooLong = password.length > MAX_PASSWORD || repeat.length > MAX_PASSWORD || code.length > 32;
  return !password || tooLong ? null : { email, code, password, repeat };
}

/** The new password's refusal (two different fields, too short, on the common list), or null. */
function passwordRefusal(password: string, repeat: string): Refused | null {
  if (password !== repeat) return { ok: false, status: 400, detail: "password_mismatch" };
  if (password.length < POOL_MIN_LENGTH) return { ok: false, status: 422, detail: "password_short" };
  return isCommonPassword(password) ? { ok: false, status: 422, detail: "password_common" } : null;
}

/** Step 2's body, or a refusal decided without any call, in the order the person fixes them. Passwords are never
 *  trimmed (V6.2.8); spaces inside a pasted code are dropped. */
export function parseConfirm(body: unknown): ConfirmBody | Refused {
  const fields = confirmFields(body);
  if (!fields) return INVALID;
  const email = normaliseEmail(fields.email);
  if (!email) return EMAIL_INVALID;
  const code = fields.code.replace(/\s+/g, "");
  if (!CODE.test(code)) return CODE_WRONG;
  return passwordRefusal(fields.password, fields.repeat) ?? { ...fields, email, code };
}

/** The CRM API's answer for this step: may it run? 429 = try later; anything else (an outage) = unavailable. */
export async function gate(
  cfg: WebConfig, step: ResetStep, email: string, viewerAddress: string | null, fetchImpl: Fetch = fetch,
): Promise<"ok" | Refused> {
  const headers: Record<string, string> = { Accept: "application/json", "Content-Type": "application/json" };
  if (viewerAddress) headers["CloudFront-Viewer-Address"] = viewerAddress;
  let res: Response;
  try {
    res = await fetchImpl(`${cfg.crmApiOrigin}/crm/public/v1/password-reset/attempt`, {
      method: "POST",
      headers,
      body: JSON.stringify({ step, address_key: addressKey(email) }),
      cache: "no-store",
      signal: AbortSignal.timeout(GATE_TIMEOUT_MS),
    });
  } catch {
    return UNAVAILABLE;
  }
  if (res.ok) return "ok";
  return res.status === 429 ? TRY_LATER : UNAVAILABLE;
}

/** Step 1: ask Cognito to mail a code. Every Cognito refusal of this step (no such account, an account that never
 *  finished its first sign-in, its per-account limit) answers `sent` like a success, so the page never tells whether
 *  the address has an account; only Cognito's own request quota (not about any account) and no answer at all differ. */
export async function requestResetCode(
  cfg: WebConfig, email: string, viewerAddress: string | null, fetchImpl: Fetch = fetch,
): Promise<{ result: ResetResult; cognito: string | null }> {
  const allowed = await gate(cfg, "code", email, viewerAddress, fetchImpl);
  if (allowed !== "ok") return { result: allowed, cognito: null };
  const answer = await call(
    cfg,
    "ForgotPassword",
    { ClientId: cfg.cognitoClientId, Username: email, SecretHash: secretHash(email, cfg.cognitoClientId, cfg.cognitoClientSecret) },
    fetchImpl,
  );
  if (answer.ok) return { result: { ok: true, outcome: "sent" }, cognito: null };
  if (!answer.error) return { result: UNAVAILABLE, cognito: null };
  if (answer.error.type === "TooManyRequestsException") return { result: TRY_LATER, cognito: answer.error.type };
  return { result: { ok: true, outcome: "sent" }, cognito: answer.error.type };
}

/** Cognito's refusals of step 2 (the error type after any namespace). */
const CONFIRM_ERRORS: Readonly<Record<string, Refused>> = {
  CodeMismatchException: CODE_WRONG,
  ExpiredCodeException: CODE_EXPIRED,
  InvalidPasswordException: REJECTED,
  PasswordHistoryPolicyViolationException: REJECTED,
  LimitExceededException: TRY_LATER,
  TooManyFailedAttemptsException: TRY_LATER,
  TooManyRequestsException: TRY_LATER,
  // No account, or one that cannot be reset: worded as a wrong code, so the page never tells which addresses exist.
  UserNotFoundException: CODE_WRONG,
  NotAuthorizedException: CODE_WRONG,
  UserNotConfirmedException: CODE_WRONG,
  InvalidParameterException: CODE_WRONG,
};

export function mapConfirmError(err: CognitoError | null): Refused {
  if (!err) return UNAVAILABLE;
  return Object.hasOwn(CONFIRM_ERRORS, err.type) ? CONFIRM_ERRORS[err.type] : UNAVAILABLE;
}

/** Step 2: the throttle, then Cognito ConfirmForgotPassword with the code and the new password. */
export async function confirmReset(
  cfg: WebConfig, body: ConfirmBody, viewerAddress: string | null, fetchImpl: Fetch = fetch,
): Promise<ResetResult> {
  const allowed = await gate(cfg, "confirm", body.email, viewerAddress, fetchImpl);
  if (allowed !== "ok") return allowed;
  const answer = await call(
    cfg,
    "ConfirmForgotPassword",
    {
      ClientId: cfg.cognitoClientId,
      Username: body.email,
      ConfirmationCode: body.code,
      Password: body.password,
      SecretHash: secretHash(body.email, cfg.cognitoClientId, cfg.cognitoClientSecret),
    },
    fetchImpl,
  );
  return answer.ok ? { ok: true, outcome: "reset" } : mapConfirmError(answer.error);
}

/** The log outcome code of an attempt (never an address, a code or a password). */
export function resetOutcome(result: ResetResult): string {
  return result.ok ? result.outcome : result.detail;
}

/** One log line per decided attempt: the step, the outcome code and, for a code request Cognito refused but the page
 *  answered as sent, Cognito's error type (no address, no code, no password). */
export function logReset(step: ResetStep, result: ResetResult, cognito: string | null = null): void {
  const line: Record<string, string> = { event: "crm_web_password_reset", step, outcome: resetOutcome(result) };
  if (cognito) line.cognito = cognito;
  console.info(JSON.stringify(line));
}
