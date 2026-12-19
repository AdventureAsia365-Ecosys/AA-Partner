// web/lib/studio/studioChoice.ts
// AA-1453 — the one studio exchange for this sign-in: which agency to ask CIS for, and the exchange itself. Both entries
// to the Content studio session use it: the page gate (proxy.ts studioGate, a /portal page) and the studio BFF
// (lib/studio/auth-server.ts requireStudio, e.g. /api/tenant/me read by the CRM Home's Today card).
//
// Before AA-1453 the BFF asked CIS with no agency when the studio cookies were not bound to this sign-in (a CRM-first
// sign-in has none yet). CIS then answers 409 choose_tenant for a person with several studios, the BFF said 401 and
// the CRM Home's Today card said "Content studio · did not answer" until /portal/dashboard was opened once (the page
// gate asked for the CRM session's agency and set the cookies). Now the first CRM page that reads the studio makes the
// same short studio session the studio would make, for the CRM page's agency: same exchange (the partner access token
// at CIS POST /auth/tenant-session), same cookies, no second sign-in, no new secret. A person without a studio seat in
// that agency gets no studio session (CIS refuses; the caller says so).
//
// A CRM page never makes the studio's choice (AA-1261, lib/openAgency.ts): the BFF marks the cookies it made without a
// studio choice of this sign-in (lib/studioCookies.ts STUDIO_CHOICE_SRC_COOKIE = "crm"), and a studio deep link (a
// review link of another agency) ignores marked cookies, so a person with several studios is still asked once.
//
// Review S316 (2): only a READ of a CRM page (GET/HEAD whose Referer is a CRM page of this host, crmPageRead) asks the
// BFF for the CRM side's agency. A studio page, a write or a page we cannot tell keeps the BFF as it was before AA-1453
// (the studio's own choice, else none, never a second exchange) and never uses cookies a CRM page made: a studio page
// of agency A left open while another tab opens agency B in the CRM then gets 401 and re-enters through the page gate,
// instead of reading or writing B's studio under A's page.
//
// Review S316 (3): the CRM page's agency is the CRM session's agency (session.tid), not the remembered place (which may
// name another studio of the person). A token a CRM page made for another agency (a join or a confirm moved the CRM
// session to agency C while cookies of B were live) is stale on C's CRM pages and is exchanged again for C.

import type { NextRequest } from "next/server";
import type { WebConfig } from "../config";
import { areaOfPath, isStudioDeepLink } from "../landing";
import { readLastPlace } from "../lastPlace";
import type { Session } from "../session";
import { STUDIO_CHOICE_SRC_COOKIE } from "../studioCookies";
import { exchange, type ExchangeResult } from "./studioSession";

/** AA-1261: the agency the studio exchange asks CIS for: the studio's choice of this sign-in (the shared chooser and
 *  the one entry set it too, only when they open the studio area, lib/openAgency.ts); without one, the remembered
 *  place, else the CRM session's agency. A studio page of one agency (a review link) with no choice asks CIS with
 *  none, so a person with several studios picks the agency once (lib/landing.ts isStudioDeepLink). The page gate's
 *  choice only: the BFF asks through bffExchangePlan. */
export function studioChoice(
  cfg: Pick<WebConfig, "secureCookies" | "sessionSecret">,
  request: Pick<NextRequest, "cookies" | "nextUrl">,
  session: Session,
  bound: boolean,
): string | null {
  const deepLink = isStudioDeepLink(request.nextUrl.pathname);
  const own = ownChoice(request, bound, deepLink);
  if (own || deepLink) return own;
  return readLastPlace(cfg, request.cookies, session)?.tenantId ?? session.tid ?? null;
}

/** The studio's choice of this sign-in (bound cookies). AA-1453: cookies a CRM page made are not the studio's choice
 *  where `notCrmMade` (a studio deep link, or a BFF call that is not a CRM page read), which then asks with none. */
function ownChoice(request: Pick<NextRequest, "cookies">, bound: boolean, notCrmMade: boolean): string | null {
  if (!bound || (notCrmMade && madeOnCrmPage(request))) return null;
  return request.cookies.get("cis_tenant_id")?.value ?? null;
}

/** AA-1453: the studio cookies were made by the BFF for a CRM page, without a studio choice of this sign-in. */
export function madeOnCrmPage(request: Pick<NextRequest, "cookies">): boolean {
  return request.cookies.get(STUDIO_CHOICE_SRC_COOKIE)?.value === "crm";
}

/** AA-1453 (review S316 3): the agency of a CRM page: the CRM session's agency, else the remembered place (a session
 *  with no CRM agency yet). The remembered place never overrides session.tid: it may name another studio of the person. */
export function crmPageAgency(
  cfg: Pick<WebConfig, "secureCookies" | "sessionSecret">,
  request: Pick<NextRequest, "cookies">,
  session: Session,
): string | null {
  return session.tid ?? readLastPlace(cfg, request.cookies, session)?.tenantId ?? null;
}

/** AA-1453 (review S316 2): a read of a CRM page of this host: GET or HEAD whose Referer is a CRM page (lib/landing.ts
 *  areaOfPath) on the same host. A write, a studio page, another host or no Referer is not one (fails toward the BFF
 *  before AA-1453: no CRM-side agency). */
export function crmPageRead(request: Pick<NextRequest, "method" | "headers">): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  const referer = request.headers.get("referer");
  if (!referer) return false;
  try {
    const page = new URL(referer);
    return page.host === request.headers.get("host") && areaOfPath(page.pathname) === "crm";
  } catch {
    return false;
  }
}

/** AA-1453: what the studio BFF asks CIS for and how it marks the cookies it makes. A CRM page read asks for the
 *  studio's own choice of this sign-in (bound, not made on a CRM page; the cookies stay unmarked), else the CRM page's
 *  agency (crmPageAgency: session.tid, else the remembered place; the cookies are marked "crm" and never answer a
 *  studio deep link), with no second exchange on a refusal: a person without a seat in that agency gets no studio
 *  session on its CRM pages, never another agency's. Anything else asks as before AA-1453: the studio's own choice,
 *  else none. */
export function bffExchangePlan(
  cfg: Pick<WebConfig, "secureCookies" | "sessionSecret">,
  request: Pick<NextRequest, "cookies" | "nextUrl" | "method" | "headers">,
  session: Session,
  bound: boolean,
): { chosen: string | null; source: "studio" | "crm" } {
  const own = ownChoice(request, bound, true);
  if (own || !crmPageRead(request)) return { chosen: own, source: "studio" };
  return { chosen: crmPageAgency(cfg, request, session), source: "crm" };
}

/** AA-1453: a token a CRM page made is stale for this BFF call, so it is exchanged again: always off a CRM page read
 *  (a studio page or a write never uses it), and on a CRM page read when it names another agency than the CRM page's
 *  (review S316 3: a join or a confirm moved the CRM session to agency C while cookies of B were live). */
export function crmTokenStale(
  cfg: Pick<WebConfig, "secureCookies" | "sessionSecret">,
  request: Pick<NextRequest, "cookies" | "method" | "headers">,
  session: Session,
): boolean {
  if (!madeOnCrmPage(request)) return false;
  if (!crmPageRead(request)) return true;
  const agency = crmPageAgency(cfg, request, session);
  return agency !== null && request.cookies.get("cis_tenant_id")?.value !== agency;
}

/** The page gate's exchange for the chosen agency; when CIS says the person is not a member of it, once more with no choice (CIS
 *  then picks the person's only studio, or answers choose_tenant / no_membership). */
export async function exchangeChosen(
  cisApiUrl: string,
  accessToken: string,
  chosen: string | null,
  fetchImpl: typeof fetch = fetch,
): Promise<ExchangeResult> {
  const result = await exchange(cisApiUrl, accessToken, chosen, fetchImpl);
  if (!result.ok && result.reason === "tenant_not_member" && chosen) return exchange(cisApiUrl, accessToken, null, fetchImpl);
  return result;
}
