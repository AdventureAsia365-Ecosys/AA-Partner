// web/app/_kit/local/studio/studioApps.ts
// AA-1036 (R3) — the one fetch of GET /api/studio/apps (lib/apps.ts) behind the react-query key ["studio-apps"]: the
// sidebar's app switcher reads `apps`, Account › Add-ons reads `crmMember` (show "Open CRM" only to a person who holds a
// CRM role). One key, one shape, so both share one call. The route always answers 200; anything else reads as empty.
import type { AppEntry } from "@/lib/apps";
import { isRole, type Role } from "@/lib/nav";

export const STUDIO_APPS_KEY = ["studio-apps"] as const;

/** AA-1261: the account menu's "Switch agency": the shared chooser with every agency the person can open, the same
 *  link as the CRM's (no page asked for: a studio page would narrow the list to the agencies with a studio, and a
 *  CRM-only agency counted by switch_agency would be missing). */
export const SWITCH_AGENCY_HREF = "/select-agency?manual=1";

/** AA-1261: switchAgency: the person can open more than one agency (the account menu's "Switch agency"). */
/** AA-1450: crmRole / crmTabs: the person's CRM role and tabs when the CRM opens for them (the one agency menu lists
 *  those CRM tabs on studio pages too); crmRole null = no CRM tabs. */
export interface StudioApps {
  apps: AppEntry[];
  crmMember: boolean;
  switchAgency: boolean;
  crmRole: Role | null;
  crmTabs: string[] | null;
}

export async function fetchStudioApps(): Promise<StudioApps> {
  const res = await fetch("/api/studio/apps", { cache: "no-store", headers: { Accept: "application/json" } });
  if (!res.ok) return { apps: [], crmMember: false, switchAgency: false, crmRole: null, crmTabs: null };
  const body = (await res.json()) as {
    apps?: AppEntry[]; crm_member?: unknown; switch_agency?: unknown; crm_role?: unknown; crm_tabs?: unknown;
  };
  const crmRole = isRole(body.crm_role) ? body.crm_role : null;
  const crmTabs = crmRole && Array.isArray(body.crm_tabs) ? body.crm_tabs.filter((t): t is string => typeof t === "string") : null;
  return {
    apps: Array.isArray(body.apps) ? body.apps : [], crmMember: body.crm_member === true,
    switchAgency: body.switch_agency === true, crmRole, crmTabs,
  };
}
