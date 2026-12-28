// web/lib/crmApi.ts
// AA-935 — server-side calls to the CRM API (/crm/v1) for server components and route handlers. Only (method, path)
// pairs on the BFF allow-list or the server-only list (lib/bff.ts) can be called, with the session's access token and agency; the API checks
// the token class and the membership (tenant_tx(), ADR 0006b decision 6).

import { randomUUID } from "node:crypto";
import type { PasswordAuditOutcome } from "./passwordChange";
import type { AuthenticatorResetOutcome } from "./authenticatorReset";
import { BFF_ROUTES, matchBff, SERVER_ONLY_ROUTES, upstreamHeaders, type Method } from "./bff";
import type { WebConfig } from "./config";
import type { DateLocale } from "./dates";
import type { Role } from "./nav";
import type { PlanLapse } from "./planLapse";
import { serverRetryAfter } from "./retryAfter";
import type { Session } from "./session";

const API_TIMEOUT_MS = 10_000;
const SERVER_ROUTES = [...BFF_ROUTES, ...SERVER_ONLY_ROUTES];

/** `retryAfter` (AA-704): the seconds of the API's Retry-After on a 429 / 503; absent when it sent none. */
export type ApiResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; detail: string; retryAfter?: number };

export interface Membership {
  tenant_id: string;
  member_id: string;
  member_role: Role;
  display_name: string;
  default_locale: DateLocale;
  tenant_status: "active" | "locked" | "offboarding" | "offboarded";
}

export interface Me {
  tenant_id: string;
  member_id: string;
  member_role: Role;
  display_name: string | null;
  default_locale: DateLocale | null;
  /** AA-1036: the agency holds the CRM add-on (the API's projection of tenant.entitlements.v1); absent on an older API. */
  crm_entitled?: boolean;
  /** AA-1036 (R3): Adventure Asia paused AI in the CRM for the whole app (crm.llm_app_profile); absent on an older API. */
  ai_paused?: boolean;
  /** AA-1030: the permission matrix's answers the web hides links by (absent on an older API). AA-1395: aa_tariff_view
   *  is also true for the assistant while the owner's "AA prices for every member" switch is on; aa_tariff_download
   *  (the CSV file) stays owner and agent. */
  permissions?: { aa_tariff_view?: boolean; aa_tariff_download?: boolean };
  /** AA-1433: the agency app tabs the member sees (every tab for the owner, else the owner's choice for the role or its
   *  standard tabs; lib/nav.ts); absent on an older API = the role's matrix ceiling only. */
  tabs?: string[];
  /** AA-970 (R42): the agency is on preview (crm.release.preview); absent on an older API = not on preview. */
  preview?: boolean;
  /** AA-1189 D6: the agency's CRM plan ended (grace / ended, lib/planLapse.ts); null or absent while the plan is live. */
  plan_lapse?: PlanLapse | null;
}

/** The API's refusal: its status, its code, and its Retry-After when it sent one. */
function failure(res: Response, json: unknown): Extract<ApiResult<never>, { ok: false }> {
  const detail = typeof (json as { detail?: unknown })?.detail === "string" ? (json as { detail: string }).detail : "error";
  const retryAfter = serverRetryAfter(res);
  return { ok: false, status: res.status, detail, ...(retryAfter === null ? {} : { retryAfter }) };
}

export async function crmCall<T>(
  cfg: WebConfig,
  session: Session,
  method: Method,
  subPath: string,
  opts: { body?: unknown; fetchImpl?: typeof fetch; requestId?: string; query?: URLSearchParams; timeoutMs?: number } = {},
): Promise<ApiResult<T>> {
  const route = matchBff(method, subPath, SERVER_ROUTES);
  if (!route) throw new Error(`not on the BFF allow-list: ${method} ${subPath}`);
  if (route.tenant && !session.tid) return { ok: false, status: 409, detail: "no_agency_selected" };
  const headers = upstreamHeaders(
    session.at,
    route.tenant ? session.tid : null,
    opts.body === undefined ? null : "application/json",
    opts.requestId ?? randomUUID(),
  );
  let res: Response;
  try {
    const qs = opts.query && opts.query.toString() ? `?${opts.query.toString()}` : "";
    res = await (opts.fetchImpl ?? fetch)(`${cfg.crmApiOrigin}/crm/v1/${subPath}${qs}`, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      cache: "no-store",
      // AA-1030: a page may wait longer for a read that is one whole list (the AA prices: up to 25 s at Booking).
      signal: AbortSignal.timeout(opts.timeoutMs ?? API_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, status: 0, detail: "api_unreachable" };
  }
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  if (!res.ok) return failure(res, json);
  return { ok: true, status: res.status, data: json as T };
}

export async function fetchMemberships(cfg: WebConfig, session: Session, fetchImpl?: typeof fetch) {
  const r = await crmCall<{ memberships: Membership[] }>(cfg, session, "GET", "memberships", { fetchImpl });
  return r.ok ? ({ ok: true, status: r.status, data: r.data.memberships } as const) : r;
}

export function fetchMe(cfg: WebConfig, session: Session, fetchImpl?: typeof fetch) {
  return crmCall<Me>(cfg, session, "GET", "me", { fetchImpl });
}

/** The membership a session may switch to: one of the caller's own, in an active agency. */
export function selectable(memberships: Membership[], tenantId: string): Membership | null {
  return memberships.find((m) => m.tenant_id === tenantId && m.tenant_status === "active") ?? null;
}

/** AA-941: show "This agency is locked by AA" on the chooser — the agency the session had open answered 403
 * tenant_locked (``?locked=1``), or the session's agency is listed as locked. */
export function lockedNotice(memberships: Membership[], tenantId: string | null | undefined, lockedParam?: string): boolean {
  if (lockedParam === "1") return true;
  return !!tenantId && memberships.some((m) => m.tenant_id === tenantId && m.tenant_status === "locked");
}

/** AA-940 (design §4.9 "sign-ins"): record that this session opened ``session.tid`` (best effort: a failed call never
 * blocks the sign-in; the API logs its own failures). Called by /auth/agency after the agency is picked. */
export async function recordSignIn(cfg: WebConfig, session: Session, fetchImpl?: typeof fetch): Promise<boolean> {
  if (!session.tid) return false;
  const r = await crmCall<{ recorded: boolean }>(cfg, session, "POST", "audit/sign-in", { fetchImpl });
  return r.ok;
}

/**
 * AA-1397: one agency audit row per own authenticator reset attempt (POST /crm/v1/audit/authenticator-reset), sent
 * server side with the everyday session for the agency picked, best effort. Outcome code only.
 */
export async function recordAuthenticatorReset(
  cfg: WebConfig,
  session: Session,
  outcome: AuthenticatorResetOutcome,
  fetchImpl?: typeof fetch,
): Promise<boolean> {
  if (!session.tid) return false;
  const r = await crmCall<{ recorded: boolean }>(cfg, session, "POST", "audit/authenticator-reset", { fetchImpl, body: { outcome } });
  return r.ok;
}

/**
 * AA-1276: one agency audit row per password change attempt (POST /crm/v1/audit/password-change), sent server side
 * with the everyday session for the agency picked, best effort. Outcome code only: never a password.
 */
export async function recordPasswordChange(
  cfg: WebConfig,
  session: Session,
  outcome: PasswordAuditOutcome,
  fetchImpl?: typeof fetch,
): Promise<boolean> {
  if (!session.tid) return false;
  const r = await crmCall<{ recorded: boolean }>(cfg, session, "POST", "audit/password-change", { fetchImpl, body: { outcome } });
  return r.ok;
}
