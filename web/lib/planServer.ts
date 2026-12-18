// web/lib/planServer.ts — AA-1437: the server side of lib/plan.ts for CRM pages: where "Plan and billing" goes for the
// signed-in person. The studio access answer is the sidebar's (lib/studioAccess.ts, memoised per person and agency), so
// a page asks CIS no more than the layout already does.
import type { WebConfig } from "./config";
import { planPageHref } from "./plan";
import type { Session } from "./session";
import { studioAccess, type StudioAccess } from "./studioAccess";

/** The one plan page for this session's agency; null without a session (the page then shows no link). */
export async function agencyPlanHref(
  cfg: Pick<WebConfig, "cisApiUrl" | "contentStudioUrl" | "publicOrigin">,
  session: Session | null,
  access: (cisApiUrl: string, session: Session) => Promise<StudioAccess> = studioAccess,
): Promise<string | null> {
  if (!session) return null;
  const studio = cfg.contentStudioUrl ? await access(cfg.cisApiUrl, session) : "no";
  return planPageHref(cfg.contentStudioUrl, cfg.publicOrigin, studio);
}
