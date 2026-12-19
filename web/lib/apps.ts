// web/lib/apps.ts
// AA-1036 (R3, root ADR 0019 d7) — the agency app's app switcher: Content (the base product, the tenant's home) and the
// add-ons (CRM, Trip planner). An add-on the tenant holds opens; any other leads to the studio's Add-ons page
// (Account › Add-ons, ADD_ONS_PATH), where the workspace owner sends a request that Adventure Asia staff approve or
// decline in Tenant 360 (CIS GET /v1/account/add-ons, POST /v1/account/add-on-requests; add-ons open per entitlement
// or after a request to the account manager, never by a second invite). Until R3 the request was a mailto: link.
//
// Where each entry's state comes from:
//   Content       the person's Content studio access (CIS memberships: lib/studioAccess.ts in the CRM; inside the
//                 studio the person is already in it)
//   CRM           the CRM API's GET /crm/v1/me for the studio's tenant: 200 with crm_entitled (the projection of the
//                 tenant's crm.core entitlement, tenant.entitlements.v1) -> open; 403 / 409 / 400 (the person is no
//                 CRM member of that agency, or it has no CRM agency) or not entitled -> the CIS add-on state
//                 (requested / active / request); anything else -> unknown, and the entry stays a link (the CRM says
//                 what is wrong), as the studio link does
//   Trip planner  the CIS add-on state only (no tp.* entitlement reaches this app): active / requested / request
// Inside the CRM the Trip planner entry is the CRM's own Settings > Add-ons page (lib/addOns.ts, owner only): a CRM-only
// owner has no studio to ask from (S269).
// Pure functions here; the fetches are crmAccess() and cisAddOns(). Links between apps are plain <a> (a full page load:
// the studio's stylesheet never stays on a CRM page).

import { CRM_ADD_ONS_PATH } from "./addOns";
import type { WebConfig } from "./config";
import { crmCall, fetchMe } from "./crmApi";
import { CONTENT_STUDIO_PATH, CRM_HOME_PATH, isRole, tabsOf, type Role } from "./nav";
import type { Session } from "./session";

export type AppKey = "content" | "crm" | "planner";
export type CrmAccess = "entitled" | "not_entitled" | "not_member" | "unknown";
/** The CIS add-on state of one product (GET /v1/account/add-ons), or unknown when CIS did not answer. */
export type AddOnState = "active" | "requested" | "available" | "unknown";
export interface AddOnStates { crm: AddOnState; planner: AddOnState }
export const UNKNOWN_ADD_ONS: AddOnStates = { crm: "unknown", planner: "unknown" };

/** The studio page where the owner asks for an add-on and everyone sees its state. */
export const ADD_ONS_PATH = "/portal/account/add-ons";
/** AA-1126 L1: where a used-up AI writing allowance points ("Upgrade plan"): the studio's plan and billing page. */
export const PLAN_PATH = "/portal/account/billing";

export interface AppEntry {
  key: AppKey;
  label: string;
  /** open: a link to the app; current: the app the person is in; request: not on yet (the Add-ons page asks for it);
   *  requested: a request waits for Adventure Asia; active: on for the agency, nothing to open here (the Add-ons page). */
  state: "open" | "request" | "requested" | "active" | "current";
  href: string;
}

export const APP_LABELS: Record<AppKey, string> = { content: "Content studio", crm: "CRM", planner: "Trip planner" };

/** Does the person hold a CRM membership (a crm.member role) in the studio's agency? GET /crm/v1/me answered 200
 *  (entitled or not); not_member and unknown say no (the Add-ons page then offers no "Open CRM" link). */
export function crmMember(access: CrmAccess): boolean {
  return access === "entitled" || access === "not_entitled";
}

/** The CRM entry's state from the API's answer to GET /crm/v1/me (status + body). */
export function crmAccessFrom(status: number, body: { crm_entitled?: unknown } | null): CrmAccess {
  if (status === 200) return body && body.crm_entitled === false ? "not_entitled" : "entitled";
  if (status === 403 || status === 409 || status === 400) return "not_member";
  return "unknown";
}

/** The add-on states from CIS GET /v1/account/add-ons (status + body); anything unexpected is unknown. */
export function addOnStatesFrom(status: number, body: unknown): AddOnStates {
  if (status !== 200 || !body || typeof body !== "object") return UNKNOWN_ADD_ONS;
  const list = (body as { add_ons?: unknown }).add_ons;
  if (!Array.isArray(list)) return UNKNOWN_ADD_ONS;
  const of = (product: string): AddOnState => {
    const hit = list.find((a) => a && typeof a === "object" && (a as { product?: unknown }).product === product) as
      | { state?: unknown }
      | undefined;
    const s = hit?.state;
    return s === "active" || s === "requested" || s === "available" ? s : "unknown";
  };
  return { crm: of("crm"), planner: of("tripplanner") };
}

/** A not-open add-on's entry: active, requested, or "request" (available or unknown), always to the Add-ons page. */
function addOnEntry(key: "crm" | "planner", state: AddOnState): AppEntry {
  const shown = state === "active" ? "active" : state === "requested" ? "requested" : "request";
  return { key, label: APP_LABELS[key], state: shown, href: ADD_ONS_PATH };
}

/** The switcher as the Content studio shows it (the person is in the studio). */
export function studioApps(crm: CrmAccess, addOns: AddOnStates = UNKNOWN_ADD_ONS): AppEntry[] {
  const crmOpen = crm === "entitled" || crm === "unknown";
  return [
    { key: "content", label: APP_LABELS.content, state: "current", href: CONTENT_STUDIO_PATH },
    crmOpen ? { key: "crm", label: APP_LABELS.crm, state: "open", href: CRM_HOME_PATH } : addOnEntry("crm", addOns.crm),
    addOnEntry("planner", addOns.planner),
  ];
}

/** AA-1450 (S316 live check): what the CRM knows of the add-ons beyond its own side. `planner`: the Trip planner's
 *  add-on state (GET /crm/v1/add-ons, the owner's; unknown otherwise); `studioOffer`: CIS answered that the person
 *  cannot open the agency's Content studio (lib/studioAccess.ts "no"), so the switcher offers it, as the studio offers
 *  the CRM. */
export interface CrmAppsOptions {
  planner?: AddOnState;
  studioOffer?: boolean;
}

/** The switcher as the CRM shows it: Content when the person may open it (null = no studio link; with `studioOffer`
 *  the offer to ask for it on the CRM's Add-ons page), the CRM itself, and for the agency owner the Trip planner in its
 *  real add-on state through the CRM's own Settings > Add-ons page (plannerHref; S269). */
export function crmApps(contentHref: string | null, role?: string | null, opts: CrmAppsOptions = {}): AppEntry[] {
  const apps: AppEntry[] = [];
  if (contentHref) apps.push({ key: "content", label: APP_LABELS.content, state: "open", href: contentHref });
  else if (opts.studioOffer) apps.push({ key: "content", label: APP_LABELS.content, state: "request", href: CRM_ADD_ONS_PATH });
  apps.push({ key: "crm", label: APP_LABELS.crm, state: "current", href: CRM_HOME_PATH });
  const planner = plannerHref(role);
  if (planner) apps.push({ ...addOnEntry("planner", opts.planner ?? "unknown"), href: planner });
  return apps;
}

/** AA-1450 (S316): the add-on states as the CRM reads them (GET /crm/v1/add-ons, which relays CIS tenant.addons.v1,
 *  the same store the studio reads), for the agency owner only (the API refuses the others, so nobody else asks).
 *  Never throws: no session or any failure is unknown, and the entry then offers the request as before. */
export async function crmAddOns(
  cfg: WebConfig, session: Session | null, role: string | null | undefined, fetchImpl?: typeof fetch,
): Promise<AddOnStates> {
  if (!session || !plannerHref(role)) return UNKNOWN_ADD_ONS;
  try {
    const res = await crmCall<unknown>(cfg, session, "GET", "add-ons", { fetchImpl });
    return res.ok ? addOnStatesFrom(200, res.data) : UNKNOWN_ADD_ONS;
  } catch {
    return UNKNOWN_ADD_ONS;
  }
}

/** The CRM's link to the Trip planner entry: the CRM's own Add-ons page (CRM_ADD_ONS_PATH), for the agency owner only
 *  (the one who may ask; the API refuses the others). Until S269 it led to the studio's Add-ons page, which a CRM-only
 *  owner (no Content studio membership) cannot open: they landed on "No Content studio access". null = no entry. */
export function plannerHref(role: string | null | undefined): string | null {
  return role === "owner" ? CRM_ADD_ONS_PATH : null;
}

/** AA-1450: the CRM side of the one agency menu as the studio learns it: the CRM entry's state and, when the CRM opens
 *  for the person (entitled), their CRM role and tabs (/me `member_role`, `tabs`), so the studio sidebar lists the same
 *  CRM tabs as the CRM's. role null: no CRM tabs (not a member, the add-on is off, or the CRM did not answer). */
export interface CrmMenuSide {
  access: CrmAccess;
  role: Role | null;
  tabs: string[] | null;
}

/** The CRM side from the CRM API's answer to GET /crm/v1/me (status + body). */
export function crmMenuSideFrom(status: number, body: { crm_entitled?: unknown; member_role?: unknown; tabs?: unknown } | null): CrmMenuSide {
  const access = crmAccessFrom(status, body);
  if (access !== "entitled" || !body || !isRole(body.member_role)) return { access, role: null, tabs: null };
  return { access, role: body.member_role, tabs: tabsOf(body) };
}

/** The CRM side for one tenant (the studio's): GET /crm/v1/me with that tenant as the agency. Never throws. */
export async function crmMenuSide(cfg: WebConfig, session: Session, tenantId: string | null, fetchImpl?: typeof fetch): Promise<CrmMenuSide> {
  const unknown: CrmMenuSide = { access: "unknown", role: null, tabs: null };
  if (!tenantId || !cfg.crmApiOrigin) return unknown;
  try {
    const me = await fetchMe(cfg, { ...session, tid: tenantId }, fetchImpl);
    return me.ok ? crmMenuSideFrom(200, me.data) : crmMenuSideFrom(me.status, null);
  } catch {
    return unknown;
  }
}

/** The CRM entry for one tenant (the studio's): GET /crm/v1/me with that tenant as the agency. Never throws. */
export async function crmAccess(cfg: WebConfig, session: Session, tenantId: string | null, fetchImpl?: typeof fetch): Promise<CrmAccess> {
  return (await crmMenuSide(cfg, session, tenantId, fetchImpl)).access;
}

/** The add-on states of the studio's tenant: CIS GET /v1/account/add-ons with the verified studio token. Never throws. */
export async function cisAddOns(cisApiUrl: string, token: string, fetchImpl: typeof fetch = fetch): Promise<AddOnStates> {
  if (!cisApiUrl || !token) return UNKNOWN_ADD_ONS;
  try {
    const res = await fetchImpl(`${cisApiUrl}/v1/account/add-ons`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    return addOnStatesFrom(res.status, res.ok ? await res.json() : null);
  } catch {
    return UNKNOWN_ADD_ONS;
  }
}
