// web/lib/invite.ts — the invitation join flow on the partner host (AA-939, card CRM-11; root ADR 0006b decision 5).
// Server-only (node:crypto).
//
//   1. The AA invitation mail links to /join?t=<token>. app/join/route.ts seals the token into a cookie (purpose
//      "invite", path /join, 2 hours) and redirects to /join/invite, so the token leaves the address bar and the
//      browser history at once and is never sent to any other path.
//   2. /join/invite shows "Open invitation"; the form POSTs /join/claim, which calls the API's public claim
//      (POST /crm/public/v1/invitations/claim, server to server). The API creates the partner-pool account (or finds
//      the existing one) and answers the one-time temporary password. The web keeps that answer only in a second
//      sealed cookie (purpose "invite-claim", path /join, 15 minutes) and shows it on /join/invite: never in a URL,
//      never in page JavaScript beyond the rendered text, never logged. Both answer cookies name the invitation they
//      answer (a fingerprint of the token), so the answer of another invitation never shows on this one, and GET /join
//      with a new link drops them. S263, found live: a second "Open invitation" POST got already_claimed and
//      overwrote the cookie that held the one-time password, which nobody then saw. Now an "already_claimed" answer
//      goes into its own cookie (purpose "invite-notice"), never over the claim cookie, so even two POSTs that race
//      (the second sent before the first answer's cookie arrived) leave the password in place; and
//      app/join/claim/route.ts does not ask the API again while the claim cookie holds a password.
//   AA-1397: the claim answer also names the agency and the invited role, and an "already_claimed" answer says
//      whether the account finished its first sign-in; both pages word the case that is true (new account, existing
//      account, opened before and set up, opened before and never set up) and link to Forgot your password
//      (/auth/sign-in?forgot=1).
//   AA-1276 (root ADR 0006f amendment A1; WEB_FIRST_PASSWORD_CHECK, lib/config.ts): for a new account the page no longer
//      shows the one-time password: it asks "Choose your password" (twice); POST /join/password refuses a common one
//      before Cognito is called, then saves it with the sealed one-time password (lib/firstPassword.ts) and reseals the
//      claim answer WITHOUT the one-time password and marked "password set" (`f`), so the page offers "Continue to
//      sign in" (app/join/sign-in/route.ts: managed login with the address prefilled, `login_hint`), where the person
//      types the password they chose and sets up the authenticator app. With the setting off: the flow below, as before.
//   3. "Continue to sign in" -> managed login (temporary password -> own password -> authenticator app; the partner
//      pool requires MFA) -> back to /join/accept (session required), whose form POSTs /join/confirm: the API's
//      POST /crm/v1/invitations/accept with the session's token and the sealed invitation token. The membership binds
//      to the token's (iss, sub); both invitation cookies are cleared and the person lands on their agency.
import { createHash } from "node:crypto";
import type { WebConfig } from "./config";
import { fmt, t, type Lang, type MessageKey } from "./i18n";
import { nowSeconds, open, seal } from "./seal";
import type { CookieSpec } from "./session";

export const INVITE_TTL_S = 2 * 60 * 60;
export const CLAIM_TTL_S = 15 * 60;
const API_TIMEOUT_MS = 10_000;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export type ClaimState = "created" | "existing" | "already_claimed";

/** AA-1397: whether the account of an already-claimed invitation finished its first sign-in (null = unknown). */
export type ClaimAccount = "set_up" | "not_set_up";

export interface ClaimResult {
  state: ClaimState;
  email: string;
  temporaryPassword: string | null;
  /** AA-1397: the agency's name and the invited role, for the join pages (absent for a Content studio invitation). */
  agency?: string | null;
  role?: string | null;
  account?: ClaimAccount | null;
  /** AA-1276: the person chose their first password on the join page (the one-time password is gone). */
  passwordSet?: boolean;
}

const ROLES = ["owner", "agent", "assistant"] as const;
export type InvitedRole = (typeof ROLES)[number];

/** The invited role when it is one the pages can word, else null. */
export function invitedRole(value: unknown): InvitedRole | null {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value) ? (value as InvitedRole) : null;
}

function agencyName(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 200) : null;
}

function claimAccount(value: unknown): ClaimAccount | null {
  return value === "set_up" || value === "not_set_up" ? value : null;
}

export type ClaimOutcome = { ok: true; claim: ClaimResult } | { ok: false; status: number; detail: string };

export function isInviteToken(value: string | null | undefined): value is string {
  return typeof value === "string" && TOKEN.test(value);
}

export function inviteCookieNames(cfg: Pick<WebConfig, "secureCookies">): { token: string; claim: string; notice: string } {
  return cfg.secureCookies
    ? { token: "__Secure-aa_crm_inv", claim: "__Secure-aa_crm_invc", notice: "__Secure-aa_crm_invn" }
    : { token: "aa_crm_inv", claim: "aa_crm_invc", notice: "aa_crm_invn" };
}

function cookie(cfg: WebConfig, name: string, value: string, maxAge: number): CookieSpec {
  return { name, value, httpOnly: true, secure: cfg.secureCookies, sameSite: "lax", path: "/join", maxAge };
}

export function inviteCookie(cfg: WebConfig, token: string, now: number = nowSeconds()): CookieSpec {
  return cookie(cfg, inviteCookieNames(cfg).token, seal(cfg.sessionSecret, "invite", { t: token, exp: now + INVITE_TTL_S }), INVITE_TTL_S);
}

export function openInvite(cfg: WebConfig, sealed: string | undefined, now: number = nowSeconds()): string | null {
  const v = open<{ t: string; exp: number }>(cfg.sessionSecret, "invite", sealed, now);
  return v && isInviteToken(v.t) ? v.t : null;
}

/** Which invitation a claim answer belongs to (inside the sealed value; never the token itself). */
function tokenFingerprint(token: string): string {
  return createHash("sha256").update(`aa-crm-invite-claim:${token}`).digest("base64url").slice(0, 22);
}

type SealedClaim = {
  s: ClaimState;
  e: string;
  p: string | null;
  t: string;
  exp: number;
  /** AA-1397: agency name, role, account state (optional: cookies sealed before them still open). */
  g?: string | null;
  r?: string | null;
  a?: ClaimAccount | null;
  /** AA-1276: the first password was chosen on the join page (then `p` is null). */
  f?: boolean;
};

/** The cookie that keeps a claim answer: "created" / "existing" in the claim cookie, "already_claimed" in the notice
 * cookie (purpose "invite-notice"), so an "already_claimed" answer can never overwrite a one-time password. */
export function claimCookie(cfg: WebConfig, claim: ClaimResult, token: string, now: number = nowSeconds()): CookieSpec {
  const notice = claim.state === "already_claimed";
  const value = seal(cfg.sessionSecret, notice ? "invite-notice" : "invite-claim", sealedClaim(claim, token, notice, now));
  const names = inviteCookieNames(cfg);
  return cookie(cfg, notice ? names.notice : names.claim, value, CLAIM_TTL_S);
}

/** What the cookie seals: a notice never holds a password (nor, AA-1276, the "password set" mark). */
function sealedClaim(claim: ClaimResult, token: string, notice: boolean, now: number): SealedClaim {
  const sealed: SealedClaim = {
    s: claim.state,
    e: claim.email,
    p: notice ? null : claim.temporaryPassword,
    t: tokenFingerprint(token),
    exp: now + CLAIM_TTL_S,
    g: claim.agency ?? null,
    r: claim.role ?? null,
    a: notice ? (claim.account ?? null) : null,
  };
  if (!notice && claim.passwordSet === true) sealed.f = true;
  return sealed;
}

/** The answer a sealed value holds (its purpose decides whether it may carry a password or the "password set" mark). */
function claimFromSealed(v: SealedClaim, purpose: "invite-claim" | "invite-notice"): ClaimResult {
  const claim = purpose === "invite-claim";
  return {
    state: v.s,
    email: v.e,
    temporaryPassword: claim && typeof v.p === "string" ? v.p : null,
    agency: agencyName(v.g),
    role: invitedRole(v.r),
    account: claimAccount(v.a),
    // AA-1276: only when set, so an answer without it reads exactly as before.
    ...(claim && v.f === true ? { passwordSet: true } : {}),
  };
}

function openSealed(cfg: WebConfig, purpose: "invite-claim" | "invite-notice", sealed: string | undefined, token: string | null, now: number): ClaimResult | null {
  if (!token) return null;
  const v = open<SealedClaim>(cfg.sessionSecret, purpose, sealed, now);
  if (!v || typeof v.e !== "string" || v.t !== tokenFingerprint(token)) return null;
  const states: ClaimState[] = purpose === "invite-notice" ? ["already_claimed"] : ["created", "existing"];
  if (!states.includes(v.s)) return null;
  return claimFromSealed(v, purpose);
}

/** The claim answer ("created" / "existing") of the invitation `token`; null when absent, expired, tampered with or of
 * another invitation. */
export function openClaim(cfg: WebConfig, sealed: string | undefined, token: string | null, now: number = nowSeconds()): ClaimResult | null {
  return openSealed(cfg, "invite-claim", sealed, token, now);
}

/** The "already_claimed" answer of the invitation `token` (notice cookie); null otherwise. */
export function openNotice(cfg: WebConfig, sealed: string | undefined, token: string | null, now: number = nowSeconds()): ClaimResult | null {
  return openSealed(cfg, "invite-notice", sealed, token, now);
}

/** What /join/invite shows: the claim answer of this invitation first (it holds the password), else its notice. */
export function shownAnswer(cfg: WebConfig, jar: { get(name: string): { value: string } | undefined }, token: string | null, now: number = nowSeconds()): ClaimResult | null {
  const names = inviteCookieNames(cfg);
  return openClaim(cfg, jar.get(names.claim)?.value, token, now) ?? openNotice(cfg, jar.get(names.notice)?.value, token, now);
}

/**
 * What POST /join/claim does with a claim answer already in the browser (S263):
 * - "keep": the cookie already holds this invitation's one-time password, so the person is shown it again and the
 *   API is not asked (an answer can only say "already_claimed" now, and showing the password again is the point);
 * - "ask": anything else (no answer yet, or one without a password).
 */
export function claimStep(prior: ClaimResult | null): "keep" | "ask" {
  // AA-1276: also once the first password was chosen here (asking again could only answer "already_claimed").
  return prior?.temporaryPassword || prior?.passwordSet ? "keep" : "ask";
}

/** AA-1276: the claim cookie once the first password is saved: the same answer without the one-time password, marked
 *  "password set" (POST /join/password). */
export function passwordSetCookie(cfg: WebConfig, claim: ClaimResult, token: string, now: number = nowSeconds()): CookieSpec {
  return claimCookie(cfg, { ...claim, temporaryPassword: null, passwordSet: true }, token, now);
}

/** GET /join with a link: drop the answer cookies that belong to another invitation (or to none), so a stale answer
 * of an earlier link (another address, "opened before") never meets the new one. Answers of this link stay. */
export function staleAnswerCookies(cfg: WebConfig, jar: { get(name: string): { value: string } | undefined }, token: string | null, now: number = nowSeconds()): CookieSpec[] {
  const names = inviteCookieNames(cfg);
  const stale: CookieSpec[] = [];
  const claim = jar.get(names.claim)?.value;
  if (claim !== undefined && !openClaim(cfg, claim, token, now)) stale.push(cookie(cfg, names.claim, "", 0));
  const notice = jar.get(names.notice)?.value;
  if (notice !== undefined && !openNotice(cfg, notice, token, now)) stale.push(cookie(cfg, names.notice, "", 0));
  return stale;
}

export function clearedInviteCookies(cfg: WebConfig): CookieSpec[] {
  const names = inviteCookieNames(cfg);
  return [cookie(cfg, names.token, "", 0), cookie(cfg, names.claim, "", 0), cookie(cfg, names.notice, "", 0)];
}

/** The API's public claim (server to server; the person has no account yet, so no bearer). */
export async function claimInvitation(cfg: WebConfig, token: string, fetchImpl: typeof fetch = fetch): Promise<ClaimOutcome> {
  let res: Response;
  try {
    res = await fetchImpl(`${cfg.crmApiOrigin}/crm/public/v1/invitations/claim`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
      cache: "no-store",
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, status: 0, detail: "api_unreachable" };
  }
  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !json) {
    return { ok: false, status: res.status, detail: typeof json?.detail === "string" ? json.detail : "error" };
  }
  const state = json.state as ClaimState;
  if (!["created", "existing", "already_claimed"].includes(state) || typeof json.email !== "string") {
    return { ok: false, status: 502, detail: "bad_claim_answer" };
  }
  return {
    ok: true,
    claim: {
      state,
      email: json.email,
      temporaryPassword: typeof json.temporary_password === "string" ? json.temporary_password : null,
      agency: agencyName(json.agency),
      role: invitedRole(json.role),
      account: claimAccount(json.account),
    },
  };
}

/** AA-1399: what the invitation page names before "Open invitation" (nothing is claimed by reading it). */
export type InvitePreview =
  | { ok: true; agency: string | null; role: InvitedRole | null; opened: boolean }
  | { ok: false; detail: JoinError | null };

/**
 * AA-1399: the API's public preview (server to server): the agency's name and the invited role, read only. A used or
 * expired invitation comes back as its join error (the page says so at once); anything else (unknown token, which is
 * also how a Content studio invitation answers, an outage) is `detail: null` and the page stays as it was.
 */
export async function previewInvitation(
  cfg: WebConfig, token: string, fetchImpl: typeof fetch = fetch, viewerAddress: string | null = null,
): Promise<InvitePreview> {
  let res: Response;
  try {
    res = await fetchImpl(`${cfg.crmApiOrigin}/crm/public/v1/invitations/preview`, {
      method: "POST",
      headers: previewHeaders(viewerAddress),
      body: JSON.stringify({ token }),
      cache: "no-store",
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, detail: null };
  }
  return previewAnswer(res.ok, (await res.json().catch(() => null)) as Record<string, unknown> | null);
}

/** The API's public limit keys on CloudFront-Viewer-Address; without it every join-page view would share the web
 * task's own egress address (one bucket for every visitor). CloudFront sets the header on the page request. */
function previewHeaders(viewerAddress: string | null): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/json", "Content-Type": "application/json" };
  if (viewerAddress) headers["CloudFront-Viewer-Address"] = viewerAddress;
  return headers;
}

/** The preview answer as the page reads it: a used or expired invitation as its join error, anything else unknown. */
function previewAnswer(ok: boolean, json: Record<string, unknown> | null): InvitePreview {
  if (!ok || !json) {
    const detail = typeof json?.detail === "string" ? json.detail : "";
    return { ok: false, detail: detail === "invitation_expired" || detail === "invitation_used" ? detail : null };
  }
  return { ok: true, agency: agencyName(json.agency), role: invitedRole(json.role), opened: json.state === "claimed" };
}

/** AA-1397: managed login's reset page, then back to accepting the invitation. AA-1276 slice 2: the fallback when the
 *  CRM's own reset page is off (lib/resetLink.ts forgotPasswordHref; the join page uses that). */
export const FORGOT_PASSWORD_HREF = `/auth/sign-in?forgot=1&next=${encodeURIComponent("/join/accept")}`;

/** Which help text the invitation page shows under the address (AA-1397: the one that is true for this claim). */
export type ClaimHelp = "temporary" | "passwordSet" | "existing" | "claimedSetUp" | "claimedNotSetUp" | "claimedUnknown";

export function claimHelp(claim: ClaimResult): ClaimHelp {
  if (claim.temporaryPassword) return "temporary";
  if (claim.passwordSet) return "passwordSet";
  if (claim.state === "existing") return "existing";
  if (claim.account === "set_up") return "claimedSetUp";
  if (claim.account === "not_set_up") return "claimedNotSetUp";
  return "claimedUnknown";
}

/** "{agency} invites you to join as {role}." (AA-1397), or null when the answer names no role (Content studio). */
export function invitedLine(lang: Lang, claim: Pick<ClaimResult, "agency" | "role">): string | null {
  if (!claim.role) return null;
  const role = t(lang, `role.${claim.role}` as MessageKey);
  return claim.agency ? fmt(t(lang, "join.invitedAs"), { agency: claim.agency, role }) : fmt(t(lang, "join.invitedRole"), { role });
}

/** Error codes the join pages word (anything else reads as a generic failure). */
export const JOIN_ERRORS = [
  "invitation_not_found",
  "invitation_expired",
  "invitation_used",
  "invitation_not_claimed",
  "invitation_identity_mismatch",
  "account_setup_pending",
  "already_member",
  "invitation_race",
  "no_invitation",
] as const;
export type JoinError = (typeof JOIN_ERRORS)[number] | "failed";

export function joinError(detail: string | null | undefined): JoinError {
  return (JOIN_ERRORS as readonly string[]).includes(detail ?? "") ? (detail as JoinError) : "failed";
}
