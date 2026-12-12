// web/lib/passwordReset.ts — AA-1276 slice 2 (root ADR 0006f amendment A2, tech lead S311 "complete it and match
// commercial sites"): the CRM web's own "Forgot password" page, instead of managed login's.
//
//   1. e-mail address -> POST /auth/forgot/code: the throttle first (per visitor, counted HERE; then per e-mail
//      address digest for this step in the CRM API: settings crm.rate.password_reset_per_*), then Cognito ForgotPassword with the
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
//
// Why the web counts each visitor itself (AA-1276 review): this server calls the CRM API through CloudFront, so every
// visitor reaches the API from the web's one NAT address, and CloudFront sets CloudFront-Viewer-Address on that call
// to the NAT address whatever the web sends. A per-address count in the API would be one bucket for every visitor
// (and anyone could use it up for everybody). So the web keys each visitor on the CloudFront-Viewer-Address of the
// BROWSER's request (CloudFront set it on the way in; the ALB only accepts CloudFront), IPv6 per /64
// (lib/intakeForms.ts viewerKey), before it calls the API:
//   - the per-hour limit is the CRM setting crm.rate.password_reset_per_ip_per_hour, read from the
//     X-CRM-Reset-Visitor-Limit header the API sends on every answer of the throttle route (200 and 429), never a
//     literal or an env var here (0 = off); an administrator's change reaches the web on its next call;
//   - until the API has stated it (the first call of a process), a visitor may have one step in flight at a time (a
//     structural "one until told", not a tunable number), as the academy verify page does (lib/academyVerify.ts);
//   - in memory, per web task (one on Dev; a second task only doubles the allowance, like the API's own limiters).
import { createHash } from "node:crypto";
import { call, secretHash, type CognitoError } from "./cognitoUserPool";
import type { WebConfig } from "./config";
import { isCommonPassword } from "./commonPasswords";
import type { Fetch } from "./oauth";
import { viewerKey } from "./intakeForms";
import { MAX_PASSWORD, POOL_MIN_LENGTH } from "./passwordChange";

const GATE_TIMEOUT_MS = 10_000; // technical-constant: the CRM API answers in milliseconds
const HOUR_MS = 3_600_000; // technical-constant: the unit of the per-hour setting
const MAX_TRACKED_VISITORS = 10_000; // technical-constant: memory bound of the window map (cleared past it)
/** The header of the throttle route's answers that states the per-visitor limit (api/app/routers/password_reset.py). */
export const VISITOR_LIMIT_HEADER = "x-crm-reset-visitor-limit";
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
const MISMATCH: Refused = { ok: false, status: 400, detail: "password_mismatch" };
const SHORT: Refused = { ok: false, status: 422, detail: "password_short" };
const COMMON: Refused = { ok: false, status: 422, detail: "password_common" };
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

/** Step 2's body, or a refusal decided without any call, in the order the person fixes them (two different fields,
 *  too short, on the common list). Passwords are never trimmed (V6.2.8); spaces inside a pasted code are dropped.
 *
 *  Each password check is a plain condition that returns one of the constant refusals above, and the body is a new
 *  object built from the parsed fields only: nothing a password check returns ever becomes part of the body, whose
 *  address later feeds the SECRET_HASH (HMAC) and the throttle's address digest (SHA-256). CodeQL
 *  js/insufficient-password-hash (S312) traced a refusal helper's result, merged into the body with `??`, into those
 *  two digests; keep the checks as conditions, not a helper whose result is merged with the body. */
export function parseConfirm(body: unknown): ConfirmBody | Refused {
  const fields = confirmFields(body);
  if (!fields) return INVALID;
  const email = normaliseEmail(fields.email);
  if (!email) return EMAIL_INVALID;
  const code = fields.code.replace(/\s+/g, "");
  if (!CODE.test(code)) return CODE_WRONG;
  if (fields.password !== fields.repeat) return MISMATCH;
  if (fields.password.length < POOL_MIN_LENGTH) return SHORT;
  if (isCommonPassword(fields.password)) return COMMON;
  return { email, code, password: fields.password, repeat: fields.repeat };
}

/** Each visitor's reset steps per hour (both steps together), counted here; the limit is the CRM setting the API states. */
export class ResetVisitorLimiter {
  /** The per-visitor, per-hour limit last stated by the API (0 = off); null until it stated one. */
  limit: number | null = null;
  private windows = new Map<string, { hour: number; count: number }>();
  private inflight = new Map<string, number>();

  /** Take the limit the API stated (a whole number, raised, lowered or 0); anything else leaves the known limit. */
  learn(headerValue: string | null | undefined): void {
    const raw = (headerValue ?? "").trim();
    if (/^\d{1,6}$/.test(raw)) this.limit = Number(raw);
  }

  private count(visitor: string, hour: number): number {
    const w = this.windows.get(visitor);
    return w && w.hour === hour ? w.count : 0;
  }

  /** Admit one step of `visitor` now (and count it), or refuse. `release()` must be called when the step's call ends. */
  admit(visitor: string, nowMs: number = Date.now()): { ok: true; release: () => void } | { ok: false } {
    const hour = Math.floor(nowMs / HOUR_MS);
    if (this.limit === null && (this.inflight.get(visitor) ?? 0) > 0) return { ok: false };
    if (this.limit !== null && this.limit > 0 && this.count(visitor, hour) >= this.limit) return { ok: false };
    if (this.windows.size > MAX_TRACKED_VISITORS) this.windows.clear();
    this.windows.set(visitor, { hour, count: this.count(visitor, hour) + 1 });
    this.inflight.set(visitor, (this.inflight.get(visitor) ?? 0) + 1);
    let released = false;
    return {
      ok: true,
      release: () => {
        if (released) return;
        released = true;
        const n = (this.inflight.get(visitor) ?? 1) - 1;
        if (n <= 0) this.inflight.delete(visitor);
        else this.inflight.set(visitor, n);
      },
    };
  }
}

/** The process's limiter (tests make their own). */
export const resetVisitorLimiter = new ResetVisitorLimiter();

/** May this step run? The visitor's own limit here first (no API call when refused, so a refused visitor never uses
 *  the address's slot), then the CRM API's per-address answer. 429 = try later; anything else (an outage) =
 *  unavailable. `viewerAddress` is the CloudFront-Viewer-Address of the browser's request; it is never sent on. */
export async function gate(
  cfg: WebConfig,
  step: ResetStep,
  email: string,
  viewerAddress: string | null,
  fetchImpl: Fetch = fetch,
  limiter: ResetVisitorLimiter = resetVisitorLimiter,
  nowMs: number = Date.now(),
): Promise<"ok" | Refused> {
  const admitted = limiter.admit(viewerKey(viewerAddress), nowMs);
  if (!admitted.ok) {
    console.info(JSON.stringify({ event: "crm_web_password_reset_throttled", step, limit: "visitor" }));
    return TRY_LATER;
  }
  let res: Response;
  try {
    res = await fetchImpl(`${cfg.crmApiOrigin}/crm/public/v1/password-reset/attempt`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ step, address_key: addressKey(email) }),
      cache: "no-store",
      signal: AbortSignal.timeout(GATE_TIMEOUT_MS),
    });
  } catch {
    return UNAVAILABLE;
  } finally {
    admitted.release();
  }
  limiter.learn(res.headers.get(VISITOR_LIMIT_HEADER));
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
