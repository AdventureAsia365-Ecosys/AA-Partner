// web/lib/plan.ts — AA-1437 (step 10b; absorbs the "one Plan and billing page" issue of the S300 audit, row T8): one
// plan name and one plan page for the agency app.
//
// The agency's plan is its Content plan (root ADR 0019: Content is the base product; CRM and Trip planner are
// add-ons). Its name comes from one field, CIS plan_tier (the studio's session and /v1/billing), and every page that
// names the plan formats it with planName() here: the studio's account menu, Dashboard, Settings and Plan and billing.
// The CRM's own Core / Pro is the CRM add-on's level, never called "the plan" (it read "Plan: Core" next to the
// studio's "Growth" for the same agency); the CRM's Team page names it as the add-on and links to the one plan page.
//
// The one plan page is the studio's Account > Plan and billing (it shows the monthly bill line by line, add-ons
// included). A CRM member who cannot open the studio of the agency gets the CRM's Settings > Add-ons instead.
import { CRM_ADD_ONS_PATH } from "./addOns";
import { contentStudioHref } from "./nav";
import type { StudioAccess } from "./studioAccess";

/** The studio's Plan and billing page (portalNav ROUTES.billing). */
export const PLAN_PAGE_PATH = "/portal/account/billing";

/** A plan tier as people read it: "growth" -> "Growth", "business_plus" -> "Business plus"; "" for none. */
export function planName(tier: string | null | undefined): string {
  const s = String(tier ?? "").trim().replace(/_/g, " ");
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
}

/** The CRM add-on levels (crm.tenant plan: free = no paid add-on). */
export type CrmAddOnLevel = "free" | "core" | "pro";

/**
 * Where a CRM page sends "Plan and billing": the studio's plan page when the person may open the agency's studio (or
 * CIS could not say: the studio then says what is wrong, as for the sidebar link), else the CRM's Settings > Add-ons.
 */
export function planPageHref(contentStudioUrl: string, publicOrigin: string, studio: StudioAccess): string {
  const studioPage = studio === "no" ? null : contentStudioHref(contentStudioUrl, publicOrigin, PLAN_PAGE_PATH);
  return studioPage ?? CRM_ADD_ONS_PATH;
}
