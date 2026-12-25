// web/lib/settingsServer.ts — AA-1335: the settings list (lib/settingsNav.ts) for the signed-in member. The settings
// layout and the /settings index both read it here, so they never disagree. Asks nothing new: /me is crmContext's, the
// studio access behind the plan page is the sidebar's memoised answer (lib/planServer.ts).
import { seesAaTariff } from "./aaTariff";
import type { CrmContext } from "./crmContext";
import { tabsOf } from "./nav";
import { agencyPlanHref } from "./planServer";
import { serverContext } from "./serverContext";
import { settingsGroups, type SettingsGroup } from "./settingsNav";

type OpenContext = Pick<Extract<CrmContext, { apiDown: false }>, "cfg" | "role" | "me">;

export async function memberSettings(ctx: OpenContext): Promise<SettingsGroup[]> {
  const { session } = await serverContext();
  // AA prices are a menu tab too: one the owner took out of this role's tabs (AA-1433) opens nothing.
  const tabs = tabsOf(ctx.me);
  return settingsGroups({
    role: ctx.role,
    aaTariff: seesAaTariff(ctx.me) && (tabs === null || tabs.includes("aa-tariff")),
    planHref: ctx.role === "owner" ? await agencyPlanHref(ctx.cfg, session) : null,
  });
}
