// web/app/(crm)/settings/data/page.tsx — A-18 Settings > Data and privacy (AA-942, card CRM-14; design v3 §3.5, §3.6,
// §4.10): the retention rules per data class, the agency's trash window and archive setting, legal holds, the trash,
// clients archived after inactivity, the last lifecycle runs, and leaving AA Partner (export, then erase); AA-967: the
// portability exports and the data-request log (owner); AA-971: AA support access (every role sees it, the owner
// allows or ends it). Every role
// sees the rules; the owner sees and changes the rest (the API decides; other roles get the rules only).
// AA-970: links to the public pages "How we handle your data" and "Sub-processors" (rendered from the root DPA Annex 3).
// AA-1240: the other roles read the page under one kit lock note at its top (the lifecycle settings and support access
// both draw their read-only state below it).
import { ErrorState, RoleLockNote } from "@/app/_kit";
import { ReadSection } from "@/components/ReadSection";
import { DataLifecycleView } from "@/components/settings/DataLifecycleView";
import { DataPortabilityView } from "@/components/settings/DataPortabilityView";
import { SupportAccessView } from "@/components/settings/SupportAccessView";
import { SettingsPage } from "@/components/settings/SettingsPage";
import { crmCall } from "@/lib/crmApi";
import { crmContext } from "@/lib/crmContext";
import { t } from "@/lib/i18n";
import { DATA_PATH, SUBPROCESSORS_PATH } from "@/lib/studio/legal";
import { trashFrom, type LifecycleView, type TrashPage } from "@/lib/lifecycle";
import type { ExportsView, RequestsView } from "@/lib/portability";
import { serverContext } from "@/lib/serverContext";
import type { SupportAccess } from "@/lib/supportAccess";

export const dynamic = "force-dynamic";

export default async function DataSettingsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await crmContext();
  if (ctx.apiDown) return null;
  const { session } = await serverContext();
  const from = trashFrom((await searchParams).trash_from); // AA-1336: a trash longer than one page
  const [view, bin, support] = session
    ? await Promise.all([
        crmCall<LifecycleView>(ctx.cfg, session, "GET", "lifecycle"),
        crmCall<TrashPage>(ctx.cfg, session, "GET", "trash", from ? { query: new URLSearchParams({ offset: String(from) }) } : {}),
        crmCall<SupportAccess>(ctx.cfg, session, "GET", "support-access"),
      ])
    : [null, null, null];
  // AA-967: the owner's exports and data-request log (other roles: the API answers 403, the panels stay hidden).
  const owner = !!view && view.ok && view.data.role === "owner";
  const [exportsView, requestsView] =
    session && owner
      ? await Promise.all([
          crmCall<ExportsView>(ctx.cfg, session, "GET", "data/exports"),
          crmCall<RequestsView>(ctx.cfg, session, "GET", "data/requests"),
        ])
      : [null, null];
  return (
    <SettingsPage testId="crm-data-settings" title={t(ctx.lang, "data.title")} subtitle={t(ctx.lang, "data.subtitle")}>
      <p data-testid="data-public-pages" style={{ margin: 0, fontSize: 13, display: "flex", flexWrap: "wrap", gap: 12 }}>
        <span>{t(ctx.lang, "data.publicPages")}</span>
        <a href={DATA_PATH}>{t(ctx.lang, "help.data.page")}</a>
        <a href={SUBPROCESSORS_PATH}>{t(ctx.lang, "help.data.subprocessors")}</a>
      </p>
      {ctx.role !== "owner" && <RoleLockNote role={t(ctx.lang, "roleGate.agencyOwner")} testId="data-owner-only" />}
      {!view || !view.ok ? (
        <ErrorState message={t(ctx.lang, "data.error")} />
      ) : (
        <DataLifecycleView
          view={view.data}
          trash={bin && bin.ok ? bin.data : null}
          tenantId={ctx.me.tenant_id}
          now={new Date().toISOString()}
          lang={ctx.lang}
          locale={ctx.locale}
        />
      )}
      {/* AA-1221: every role reads support access; a failed read says so instead of hiding the panel. */}
      <ReadSection result={support} what={t(ctx.lang, "loadError.support")} testId="data-support-error">
        {(d) => <SupportAccessView view={d} lang={ctx.lang} locale={ctx.locale} />}
      </ReadSection>
      {owner && (
        <DataPortabilityView
          exportsView={exportsView && exportsView.ok ? exportsView.data : null}
          requestsView={requestsView && requestsView.ok ? requestsView.data : null}
          lang={ctx.lang}
          locale={ctx.locale}
        />
      )}
    </SettingsPage>
  );
}
