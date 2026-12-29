// web/app/(crm)/settings/access-log/page.tsx — A-18 Settings > Data & privacy > Access log (AA-940, card CRM-12;
// design v3 §4.9 "agency page: 12 months in the app, plus download"; crm-design-final WF-8 and §3.6 "Access log:
// owner yes, agent trip Activity only, assistant no"). Owner only: other roles see the kit lock note (AA-1240), and the page does not call
// the API for them (the API refuses too and logs the refusal). The first page is a server render; filters live in
// the URL; older entries and the download go through the BFF (lib/bff.ts).
import { ErrorState, RoleLockNote } from "@/app/_kit";
import { AccessLogView } from "@/components/settings/AccessLogView";
import { SettingsPage } from "@/components/settings/SettingsPage";
import { type AuditPage, cleanFilter, eventsQuery, filterQuery } from "@/lib/accessLog";
import type { Member } from "@/lib/pipeline";
import { crmCall } from "@/lib/crmApi";
import { crmContext } from "@/lib/crmContext";
import { t } from "@/lib/i18n";
import { serverContext } from "@/lib/serverContext";

export const dynamic = "force-dynamic";

export default async function AccessLogPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await crmContext();
  if (ctx.apiDown) return null;
  const filter = cleanFilter(await searchParams);
  if (ctx.role !== "owner") {
    return (
      <SettingsPage testId="crm-access-log" title={t(ctx.lang, "log.title")}>
        <RoleLockNote need="see" role={t(ctx.lang, "roleGate.agencyOwner")} testId="access-log-owner-only" />
      </SettingsPage>
    );
  }
  const { session } = await serverContext();
  // AA-1129 (S285): the members API names each actor by the member rule ("lan.nguyen · Owner", "Agent 2"); that read
  // is itself one logged list view. Without it the lines fall back to the role alone, never an id.
  const [res, members] = session
    ? await Promise.all([
        crmCall<AuditPage>(ctx.cfg, session, "GET", "audit/events", { query: eventsQuery(filter, { limit: "50" }) }),
        crmCall<{ members: Member[] }>(ctx.cfg, session, "GET", "members"),
      ])
    : [null, null];
  return (
    <SettingsPage testId="crm-access-log" title={t(ctx.lang, "log.title")} subtitle={t(ctx.lang, "log.subtitle")}>
      {!res || !res.ok ? (
        <ErrorState message={t(ctx.lang, "log.error")} />
      ) : (
        <AccessLogView
          key={filterQuery(filter).toString()}
          initial={res.data}
          members={members && members.ok ? members.data.members : null}
          filter={filter}
          lang={ctx.lang}
          locale={ctx.locale}
        />
      )}
    </SettingsPage>
  );
}
