// web/app/(crm)/settings/team/page.tsx — A-18 Settings > Team & roles (AA-939, card CRM-11; design v3 §4.6). Owner
// only (the permission matrix: team_view / team_manage / reassign are the owner's); an agent or assistant sees the kit
// lock note (AA-1240) instead of the page. Members, invitations, the plan and the reassign queue come from /crm/v1.
// AA-1395: the owner's "AA prices for every member" switch (components/team/AaPricesSwitch.tsx) under the members.
// AA-1433: the owner's "Tabs by role" (components/team/RoleTabsMatrix.tsx): which tabs the agent and the assistant see.
import Link from "next/link";
import { ErrorState, RoleLockNote } from "@/app/_kit";
import { PageTitle } from "@/components/PageTitle";
import { ReadSection } from "@/components/ReadSection";
import { AaPricesSwitch } from "@/components/team/AaPricesSwitch";
import { RoleTabsMatrix } from "@/components/team/RoleTabsMatrix";
import { TeamAdmin } from "@/components/team/TeamAdmin";
import { AA_PRICES_SETTING_PATH } from "@/lib/agencyToday";
import { crmCall } from "@/lib/crmApi";
import { crmContext } from "@/lib/crmContext";
import { t } from "@/lib/i18n";
import { serverContext } from "@/lib/serverContext";
import { agencyPlanHref } from "@/lib/planServer";
import type { ReassignQueue, TeamPage } from "@/lib/team";
import { ROLE_TABS_PATH, type RoleTabsView } from "@/lib/roleTabs";

export const dynamic = "force-dynamic";

export default async function TeamSettingsPage() {
  const ctx = await crmContext();
  if (ctx.apiDown) return null;
  const back = (
    <Link href="/settings" style={{ fontSize: 13 }}>
      ← {t(ctx.lang, "settings.title")}
    </Link>
  );
  if (ctx.role !== "owner") {
    return (
      <div data-testid="crm-settings-team" style={{ display: "grid", gap: 14, maxWidth: 900 }}>
        {back}
        <PageTitle title={t(ctx.lang, "team.title")} />
        <RoleLockNote need="see" role={t(ctx.lang, "roleGate.agencyOwner")} testId="team-owner-only" />
      </div>
    );
  }
  const { session } = await serverContext();
  const [page, queue, prices, tabs] = session
    ? await Promise.all([
        crmCall<TeamPage>(ctx.cfg, session, "GET", "team"),
        crmCall<ReassignQueue>(ctx.cfg, session, "GET", "team/reassign-queue"),
        crmCall<{ aa_prices_all_members: boolean }>(ctx.cfg, session, "GET", AA_PRICES_SETTING_PATH),
        crmCall<RoleTabsView>(ctx.cfg, session, "GET", ROLE_TABS_PATH),
      ])
    : [null, null, null, null];
  const planHref = await agencyPlanHref(ctx.cfg, session);
  return (
    <div data-testid="crm-settings-team" style={{ display: "grid", gap: 14, maxWidth: 980 }}>
      {back}
      <PageTitle title={t(ctx.lang, "team.title")} subtitle={t(ctx.lang, "team.subtitle")} />
      {!page || !page.ok ? (
        <ErrorState message={t(ctx.lang, "error.api")} />
      ) : (
        <TeamAdmin page={page.data} queue={queue && queue.ok ? queue.data : null} lang={ctx.lang} locale={ctx.locale} planHref={planHref} />
      )}
      <ReadSection result={prices} what={t(ctx.lang, "loadError.aaPricesSetting")} testId="aa-prices-setting-error">
        {(data) => <AaPricesSwitch on={data.aa_prices_all_members} lang={ctx.lang} />}
      </ReadSection>
      <ReadSection result={tabs} what={t(ctx.lang, "loadError.roleTabs")} testId="role-tabs-setting-error">
        {(data) => <RoleTabsMatrix view={data} lang={ctx.lang} />}
      </ReadSection>
    </div>
  );
}
