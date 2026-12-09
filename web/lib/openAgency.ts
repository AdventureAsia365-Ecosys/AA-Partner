// web/lib/openAgency.ts
// AA-1261 — the server half of the one entry (lib/landing.ts holds the rule): read the person's agencies from both
// sources, and open one agency in one area for the CRM and the Content studio together. Used by the landing
// (app/start/route.ts) and the shared agency chooser (POST /auth/agency).
//
// Opening an agency:
//   - the CRM session's agency (tid) becomes it when the person holds an active CRM role there (the API checks the
//     membership again on every call); the AA-940 sign-in event is recorded as /auth/agency always did
//   - the studio follows: studio cookies made for another agency (or another sign-in) are cleared, and the remembered
//     place (lib/lastPlace.ts) names this agency, so the studio's exchange (proxy.ts studioGate) asks CIS for it
//     instead of showing the studio chooser
//   - the remembered place is written, so the next sign-in comes back here

import type { WebConfig } from "./config";
import { fetchMemberships, recordSignIn, type Membership } from "./crmApi";
import { mergeAgencies, type AgencyEntry, type Area } from "./landing";
import { lastPlaceCookie } from "./lastPlace";
import { sessionCookie, type CookieReader, type CookieSpec, type Session } from "./session";
import { studioCookiesCleared } from "./studioCookies";
import { memberships as studioMemberships, type Membership as StudioMembership } from "./studio/tenantSession";

export interface AgencyView {
  /** The one list (both sources merged); empty when neither answered. */
  agencies: AgencyEntry[];
  /** The CRM's answer: its memberships, or the status it failed with (0 = unreachable). */
  crm: { ok: true; data: Membership[] } | { ok: false; status: number };
  /** CIS did not answer (no URL, refused, down): only the CRM agencies are known. */
  studioUnknown: boolean;
}

/** Both membership lists of the signed-in person, read in parallel and merged. Never throws. */
export async function loadAgencies(cfg: WebConfig, session: Session, fetchImpl?: typeof fetch): Promise<AgencyView> {
  const [crm, studios] = await Promise.all([
    fetchMemberships(cfg, session, fetchImpl),
    cfg.cisApiUrl ? studioMemberships(cfg.cisApiUrl, session.at, fetchImpl) : Promise.resolve<StudioMembership[] | null>(null),
  ]);
  return {
    agencies: mergeAgencies(crm.ok ? crm.data : [], studios),
    crm: crm.ok ? { ok: true, data: crm.data } : { ok: false, status: crm.status },
    studioUnknown: studios === null,
  };
}

/** What opening an agency changes: the cookies to set and whether the session now works in it in the CRM. */
export interface Opened {
  cookies: CookieSpec[];
  session: Session;
}

/**
 * The cookies that open `entry` in `area` (see the header). `record`: send the AA-940 sign-in event for a CRM agency
 * ("always" for a chooser POST, "first" only right after a Cognito sign-in, the session's one-shot `si` flag).
 */
export async function openAgency(
  cfg: WebConfig,
  jar: CookieReader,
  session: Session,
  entry: AgencyEntry,
  area: Area,
  record: "always" | "first",
  fetchImpl?: typeof fetch,
): Promise<Opened> {
  const cookies: CookieSpec[] = [];
  let next = session;
  if (entry.crmRole && entry.crmStatus === "active") {
    const { v: _v, exp: _exp, si, ...rest } = session;
    next = { ...session, tid: entry.tenantId, si: undefined };
    if (record === "always" || si === 1) await recordSignIn(cfg, next, fetchImpl);
    cookies.push(sessionCookie(cfg, { ...rest, tid: entry.tenantId }));
  }
  if (jar.get("cis_tenant_id")?.value !== entry.tenantId && jar.get("cis_tenant_token")?.value) {
    cookies.push(...studioCookiesCleared(cfg));
  }
  cookies.push(lastPlaceCookie(cfg, session, { tenantId: entry.tenantId, area }));
  return { cookies, session: next };
}
