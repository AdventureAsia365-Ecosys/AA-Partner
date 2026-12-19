// web/lib/studio/studioChoice.ts
// AA-1453 — the one studio exchange for this sign-in: which agency to ask CIS for, and the exchange itself. Both entries
// to the Content studio session use it: the page gate (proxy.ts studioGate, a /portal page) and the studio BFF
// (lib/studio/auth-server.ts requireStudio, e.g. /api/tenant/me read by the CRM Home's Today card).
//
// Before AA-1453 the BFF asked CIS with no agency when the studio cookies were not bound to this sign-in (a CRM-first
// sign-in has none yet). CIS then answers 409 choose_tenant for a person with several studios, the BFF said 401 and
// the CRM Home's Today card said "Content studio · did not answer" until /portal/dashboard was opened once (the page
// gate asked for the CRM session's agency and set the cookies). Now both ask for the same agency, so the first CRM page
// that reads the studio makes the same short studio session the studio would make: same exchange (the partner access
// token at CIS POST /auth/tenant-session), same cookies, no second sign-in, no new secret. A person without a studio
// seat in that agency gets no studio session (CIS refuses; the caller says so).
//
// A CRM page never makes the studio's choice (AA-1261, lib/openAgency.ts): the BFF marks the cookies it made without a
// studio choice of this sign-in (lib/studioCookies.ts STUDIO_CHOICE_SRC_COOKIE = "crm"), and a studio deep link (a
// review link of another agency) ignores marked cookies, so a person with several studios is still asked once.

import type { NextRequest } from "next/server";
import type { WebConfig } from "../config";
import { isStudioDeepLink } from "../landing";
import { readLastPlace } from "../lastPlace";
import type { Session } from "../session";
import { STUDIO_CHOICE_SRC_COOKIE } from "../studioCookies";
import { exchange, type ExchangeResult } from "./studioSession";

/** AA-1261: the agency the studio exchange asks CIS for: the studio's choice of this sign-in (the shared chooser and
 *  the one entry set it too, only when they open the studio area, lib/openAgency.ts); without one, the remembered
 *  place, else the CRM session's agency. A studio page of one agency (a review link) with no choice asks CIS with
 *  none, so a person with several studios picks the agency once (lib/landing.ts isStudioDeepLink). A BFF path is never
 *  a studio deep link, so the BFF asks for the place the person works in now (a CRM page remembers its agency). */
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
 *  on a studio deep link, which then asks with none. */
function ownChoice(request: Pick<NextRequest, "cookies">, bound: boolean, deepLink: boolean): string | null {
  if (!bound || (deepLink && madeOnCrmPage(request))) return null;
  return request.cookies.get("cis_tenant_id")?.value ?? null;
}

/** AA-1453: the studio cookies were made by the BFF for a CRM page, without a studio choice of this sign-in. */
export function madeOnCrmPage(request: Pick<NextRequest, "cookies">): boolean {
  return request.cookies.get(STUDIO_CHOICE_SRC_COOKIE)?.value === "crm";
}

/** AA-1453: how the BFF marks the studio cookies it makes: "studio" only when it renews a studio choice of this sign-in
 *  (bound cookies naming an agency, not made on a CRM page); otherwise the agency came from the remembered place or the
 *  CRM session, so the cookies are marked "crm" and never answer a studio deep link. */
export function bffChoiceSource(request: Pick<NextRequest, "cookies">, bound: boolean): "studio" | "crm" {
  return bound && request.cookies.get("cis_tenant_id")?.value && !madeOnCrmPage(request) ? "studio" : "crm";
}

/** The exchange for the chosen agency; when CIS says the person is not a member of it, once more with no choice (CIS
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
