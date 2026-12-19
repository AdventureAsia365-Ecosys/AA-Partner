// GET /api/studio/apps — AA-1036 (R3, root ADR 0019 d7): the Content studio's app switcher (lib/apps.ts). The studio's
// tenant comes from its own httpOnly cookie cis_tenant_id (set by the server after the CIS exchange), never from the
// browser; the CRM API checks the person's membership in that agency again (tenant_tx). The add-on states (active,
// requested, available) come from CIS GET /v1/account/add-ons with the verified studio token (lib/studio/auth-server.ts
// requireStudio; a renewed token's cookies are set on this answer). Display only, so it ALWAYS answers 200 (a 4xx would
// log a console error on every studio page, AA-1025): {apps: AppEntry[], crm_member: boolean}. crm_member: the person
// holds a CRM membership in the agency (GET /crm/v1/me answered 200); the Add-ons page shows "Open CRM" only then.
// AA-1261: switch_agency: the person can open more than one agency (active CRM agencies and Content studios together,
// each once), so the account menu shows "Switch agency" to the shared chooser (/select-agency).
// AA-1450: crm_role and crm_tabs: the person's CRM role and tabs in the agency when the CRM opens for them (/me
// member_role and tabs; null otherwise), so the one agency menu lists the same CRM tabs on a studio page as on a CRM page.
import type { NextRequest } from "next/server";
import { cisAddOns, crmMember, crmMenuSide, studioApps, UNKNOWN_ADD_ONS, type AddOnStates, type CrmMenuSide } from "@/lib/apps";
import { requestConfig, type WebConfig } from "@/lib/config";
import { fetchMemberships } from "@/lib/crmApi";
import { agencyCount, studioTenantIds } from "@/lib/studioAccess";
import { json } from "@/lib/respond";
import { accessValid, readSession, type Session } from "@/lib/session";
import { requireStudio, withRenewed } from "@/lib/studio/auth-server";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const cfg = requestConfig(request);
  const session = cfg.authConfigured ? readSession(cfg, request.cookies) : null;
  const tenantId = request.cookies.get("cis_tenant_id")?.value ?? null;
  let addOns: AddOnStates = UNKNOWN_ADD_ONS;
  if (!accessValid(session)) {
    return json({ apps: studioApps("unknown", addOns), crm_member: false, switch_agency: false, crm_role: null, crm_tabs: null });
  }
  const [side, studio, many]: [CrmMenuSide, Awaited<ReturnType<typeof requireStudio>>, boolean] = await Promise.all([
    crmMenuSide(cfg, session, tenantId), requireStudio(request), canSwitch(cfg, session),
  ]);
  if (studio.ok) addOns = await cisAddOns(studio.cfg.cisApiUrl, studio.token);
  const res = json({
    apps: studioApps(side.access, addOns), crm_member: crmMember(side.access), switch_agency: many,
    crm_role: side.role, crm_tabs: side.tabs,
  });
  return studio.ok ? withRenewed(res, studio.renewed, studio.cfg) : res;
}

/** AA-1261: more than one agency to open (CRM memberships and Content studios together). Any failure: false. */
async function canSwitch(cfg: WebConfig, session: Session): Promise<boolean> {
  try {
    const [crm, studios] = await Promise.all([fetchMemberships(cfg, session), studioTenantIds(cfg.cisApiUrl, session)]);
    const active = crm.ok ? crm.data.filter((m) => m.tenant_status === "active").map((m) => m.tenant_id) : [];
    return agencyCount(active, studios) > 1;
  } catch {
    return false;
  }
}
