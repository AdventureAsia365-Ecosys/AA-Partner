// web/lib/openAgency.ts
// AA-1261 — the server half of the one entry (lib/landing.ts holds the rule): read the person's agencies from both
// sources, and open one agency in one area for the CRM and the Content studio together. Used by the landing
// (app/start/route.ts) and the shared agency chooser (POST /auth/agency).
//
// Opening an agency:
//   - the CRM session's agency (tid) becomes it when the person holds an active CRM role there (the API checks the
//     membership again on every call); the AA-940 sign-in event is recorded as /auth/agency always did
//   - the studio follows: studio cookies made for another agency (or another person) are cleared. Only when the
//     agency is opened IN THE STUDIO (a studio landing, a chooser pick for a studio page, the studio's "Switch
//     agency") does it become the studio's choice of this sign-in (lib/studioCookies.ts studioChoiceCookies), so the
//     studio's exchange (proxy.ts studioGate) asks CIS for it, a studio deep link included, instead of asking which
//     agency again. A CRM open writes no studio choice: the studio's entry pages still follow it through the
//     remembered place, and a studio deep link (a review link of another agency) of someone with several studios
//     still asks once. AA-1453: the studio cookies the studio BFF makes for a CRM page are marked as such
//     (lib/studioCookies.ts STUDIO_CHOICE_SRC_COOKIE) for the same reason; opening the agency in the studio clears it
//   - the remembered place is written, so the next sign-in comes back here

import type { WebConfig } from "./config";
import { fetchMemberships, recordSignIn, type Membership } from "./crmApi";
import { mergeAgencies, type AgencyEntry, type Area } from "./landing";
import { lastPlaceCookie } from "./lastPlace";
import { sessionCookie, type CookieReader, type CookieSpec, type Session } from "./session";
import { STUDIO_CHOICE_COOKIES, STUDIO_CHOICE_SRC_COOKIE, studioChoiceCookies, studioCookiesCleared } from "./studioCookies";
import {
  boundTo,
  memberships as studioMemberships,
  PARTNER_REF_COOKIE,
  partnerRef,
  type Membership as StudioMembership,
} from "./studio/tenantSession";

export interface AgencyView {
  /** The one list (both sources merged); empty when neither answered. */
  agencies: AgencyEntry[];
  /** The CRM's answer: its memberships, or the status it failed with (0 = unreachable) and, AA-1399, its reason code
   *  (`session_revoked`: the person's sessions were ended, lib/reauth.ts). */
  crm: { ok: true; data: Membership[] } | { ok: false; status: number; detail?: string };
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
    crm: crm.ok ? { ok: true, data: crm.data } : { ok: false, status: crm.status, detail: crm.detail },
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
  cookies.push(...(await studioFollows(cfg, jar, session, entry, area)));
  cookies.push(lastPlaceCookie(cfg, session, { tenantId: entry.tenantId, area }));
  return { cookies, session: next };
}

/** The studio cookies that make the studio follow the opened agency (see the header); none when the studio already
 *  has this agency open for this person. The studio's choice is written only for an open in the studio (`area`). */
async function studioFollows(cfg: WebConfig, jar: CookieReader, session: Session, entry: AgencyEntry, area: Area): Promise<CookieSpec[]> {
  const ref = await partnerRef(session.iss, session.sub);
  if (jar.get("cis_tenant_id")?.value === entry.tenantId && boundTo(jar.get(PARTNER_REF_COOKIE)?.value, ref)) {
    return crmMarkCleared(cfg, jar, entry, area);
  }
  if (area !== "studio" || !entry.studioRole) return everyStudioCookieCleared(cfg, jar);
  // Another agency's (or another person's) token, name and plan go; the choice names this agency for this person.
  const cleared = studioCookiesCleared(cfg).filter((c) => !STUDIO_CHOICE_COOKIES.has(c.name));
  return [...cleared, ...studioChoiceCookies(cfg, entry.tenantId, ref)];
}

/** AA-1453: this person's studio cookies of this agency stay. Cookies a CRM page made (lib/studioCookies.ts
 *  STUDIO_CHOICE_SRC_COOKIE) become the studio's choice when the agency is opened in the studio (the chooser a studio
 *  deep link sent the person to): the mark goes, else that deep link would ask again. */
function crmMarkCleared(cfg: WebConfig, jar: CookieReader, entry: AgencyEntry, area: Area): CookieSpec[] {
  return area === "studio" && entry.studioRole && jar.get(STUDIO_CHOICE_SRC_COOKIE)?.value ? [choiceSourceCleared(cfg)] : [];
}

/** AA-1453: the "made on a CRM page" mark cleared. */
function choiceSourceCleared(cfg: WebConfig): CookieSpec {
  return studioCookiesCleared(cfg).find((c) => c.name === STUDIO_CHOICE_SRC_COOKIE) as CookieSpec;
}

/** No studio choice is written (a CRM open, or no studio in this agency): every studio cookie present goes. */
function everyStudioCookieCleared(cfg: WebConfig, jar: CookieReader): CookieSpec[] {
  return jar.get("cis_tenant_token")?.value || jar.get("cis_tenant_id")?.value ? studioCookiesCleared(cfg) : [];
}
