// web/app/(crm)/settings/access-log/page.tsx — A-18 Settings > Data & privacy > Access log (AA-940, card CRM-12;
// design v3 §4.9 "agency page: 12 months in the app, plus download"; crm-design-final WF-8 and §3.6 "Access log:
// owner yes, agent trip Activity only, assistant no"). Owner only: other roles see the kit lock note (AA-1240), and the page does not call
// the API for them (the API refuses too and logs the refusal). The first page is a server render; filters live in
// the URL; older entries and the download go through the BFF (lib/bff.ts).
import Link from "next/link";
import { ErrorState, RoleLockNote } from "@/app/_kit";
import { PageTitle } from "@/components/PageTitle";
import { AccessLogView } from "@/components/settings/AccessLogView";
import { type AuditPage, cleanFilter, filterQuery } from "@/lib/accessLog";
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
  const back = (
    <Link href="/settings" style={{ fontSize: 13 }}>
      ← {t(ctx.lang, "settings.title")}
    </Link>
  );
  if (ctx.role !== "owner") {
    return (
      <div data-testid="crm-access-log" style={{ display: "grid", gap: 14, maxWidth: 980 }}>
        {back}
        <PageTitle title={t(ctx.lang, "log.title")} />
        <RoleLockNote need="see" role={t(ctx.lang, "roleGate.agencyOwner")} testId="access-log-owner-only" />
      </div>
    );
  }
  const { session } = await serverContext();
  // AA-1129 (S285): the members API names each actor by the member rule ("lan.nguyen · Owner", "Agent 2"); that read
  // is itself one logged list view. Without it the lines fall back to the role alone, never an id.
  const [res, members] = session
    ? await Promise.all([
        crmCall<AuditPage>(ctx.cfg, session, "GET", "audit/events", { query: filterQuery(filter, { limit: "50" }) }),
        crmCall<{ members: Member[] }>(ctx.cfg, session, "GET", "members"),
      ])
    : [null, null];
  return (
    <div data-testid="crm-access-log" style={{ display: "grid", gap: 14, maxWidth: 980 }}>
      {back}
      <PageTitle title={t(ctx.lang, "log.title")} subtitle={t(ctx.lang, "log.subtitle")} />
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
    </div>
  );
}
