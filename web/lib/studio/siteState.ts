// web/lib/studio/siteState.ts
// AA-1372 (root ADR 0019 d10, S303 amendment) — where a tour version stands on the agency's TripPlanner site, and
// which decisions My Tours offers. CIS computes the state per version (GET /v1/tours/my-versions and
// /v1/tours/versions/{id}: `site_state` + `site_reason`, CIS services/tenant_account/site_state.py) with the same rule
// the database applies to the site (CIS 521): AI text goes live only after the agency approves it, unless its
// administrator switched agency approval off. The studio only reads that state; it never infers it.
//
//   live             — this version is the text the agency's site shows for the tour
//   waiting_approval — a finished AI rewrite AA's checks cleared that the site does not show; "Show on my site" puts
//                      it there (within 30 minutes: TripPlanner caches its catalogue reads)
//   not_shown        — anything else, with a reason (no site, tour paused by AA, rejected, replaced, not ready: still
//                      being written, failed, or held by Adventure Asia's checks; CIS never says which)
//
// Decisions (PATCH /v1/tours/versions/{id} action approve | reject) belong to the Content studio owner and editors; CIS
// answers a viewer 403 studio_role_forbidden, so the buttons are not offered to a viewer (role from /api/tenant/me,
// display only).

export type SiteState = "live" | "waiting_approval" | "not_shown";
export type SiteReason = "no_site" | "tour_not_live" | "rejected" | "replaced" | "not_ready";
export type SiteDecision = "approve" | "reject";

export interface SiteFields {
  /** Absent or null when CIS could not read it (or before the CIS change is deployed): the studio then shows the work
   *  status alone and offers no decision. */
  site_state?: SiteState | null;
  site_reason?: SiteReason | null;
}

const STATES: readonly string[] = ["live", "waiting_approval", "not_shown"];

/** The version's site state, or null when CIS sent none (or an unknown value). */
export function siteStateOf(v: SiteFields): SiteState | null {
  return v.site_state && STATES.includes(v.site_state) ? v.site_state : null;
}

/** Kit StatusBadge vocabulary per state: live is green, waiting amber, not shown grey. */
export const SITE_BADGE: Record<SiteState, string> = {
  live: "approved",
  waiting_approval: "pending",
  not_shown: "dismissed",
};

/** The Content studio roles that may approve or reject (CIS api/middleware/tenant_role.py). */
export function canDecide(role: string | null | undefined): boolean {
  return role === "owner" || role === "editor";
}

/** Which decisions the drawer offers for this version and person. "Show on my site" for a version waiting for approval
 *  or one the agency rejected before; "Reject" for one waiting or live. Nothing for a viewer or an unknown state. */
export function siteActions(v: SiteFields, role: string | null | undefined): { show: boolean; reject: boolean } {
  const state = siteStateOf(v);
  if (!canDecide(role) || !state) return { show: false, reject: false };
  return {
    show: state === "waiting_approval" || (state === "not_shown" && v.site_reason === "rejected"),
    reject: state === "waiting_approval" || state === "live",
  };
}

/** The message key (errors.messages.ts) of a refused decision: 403 = not the owner or an editor, 409 = the version is
 *  not ready for the site (CIS version_not_ready: not written yet, or held by AA's checks; CIS never says which),
 *  anything else = the decision was not saved. */
export function decisionErrorCode(status: number): "decisionForbidden" | "versionNotReady" | "decisionFailed" {
  if (status === 403) return "decisionForbidden";
  if (status === 409) return "versionNotReady";
  return "decisionFailed";
}

/** The explanation key (siteState.messages.ts) under the badge: the reason when not shown, else the state. */
export function siteExplainKey(v: SiteFields):
  | "explainLive" | "explainWaiting" | "explainNoSite" | "explainTourNotLive" | "explainRejected" | "explainReplaced"
  | "explainNotReady" | null {
  const state = siteStateOf(v);
  if (state === "live") return "explainLive";
  if (state === "waiting_approval") return "explainWaiting";
  if (state !== "not_shown") return null;
  return REASON_EXPLAIN[v.site_reason ?? "not_ready"] ?? "explainNotReady";
}

const REASON_EXPLAIN = {
  no_site: "explainNoSite",
  tour_not_live: "explainTourNotLive",
  rejected: "explainRejected",
  replaced: "explainReplaced",
  not_ready: "explainNotReady",
} as const satisfies Record<SiteReason, string>;

/** How many tours (latest version each) wait for the agency's approval: the dashboard's My Tours line. */
export function waitingCount(latest: Iterable<SiteFields>): number {
  let n = 0;
  for (const v of latest) if (siteStateOf(v) === "waiting_approval") n += 1;
  return n;
}
