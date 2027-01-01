// web/app/(crm)/settings/data/page.tsx — A-18 Settings > Data and privacy (AA-942, card CRM-14; design v3 §3.5, §3.6,
// §4.10). AA-1336: a hub. One card per page under it (requests, trash, exports, rules) with its number or state; then the
// agency's two windows, AA support access (AA-971: every role sees it, the owner allows or ends it), leaving AA Partner
// (owner: export, then erase) and the public pages "How we handle your data" and "Sub-processors" (AA-970). The e-mails
// of members/mail.py link here for support access and leaving, so both stay on this page.
// AA-1240: the other roles read the page under one kit lock note at its top; no call is made for what only the owner
// reads (the requests and the exports).
import { KitLink, RoleLockNote, SPACE, TYPE } from "@/app/_kit";
import { ReadSection } from "@/components/ReadSection";
import { DataHubCards } from "@/components/settings/DataHubCards";
import { DryRunLine } from "@/components/settings/DataSend";
import { DataWindowsForm } from "@/components/settings/DataWindowsForm";
import { OffboardingPanel } from "@/components/settings/OffboardingPanel";
import { SettingsPage } from "@/components/settings/SettingsPage";
import { SupportAccessView } from "@/components/settings/SupportAccessView";
import { crmCall } from "@/lib/crmApi";
import { crmContext } from "@/lib/crmContext";
import type { DateLocale } from "@/lib/dates";
import { t, type Lang } from "@/lib/i18n";
import { accountingYears, type LifecycleView, type TrashPage } from "@/lib/lifecycle";
import type { ExportsView, RequestsView } from "@/lib/portability";
import { serverContext } from "@/lib/serverContext";
import { DATA_PATH, SUBPROCESSORS_PATH } from "@/lib/studio/legal";
import type { SupportAccess } from "@/lib/supportAccess";

export const dynamic = "force-dynamic";

function Leaving({ view, tenantId, lang, locale }: { view: LifecycleView; tenantId: string; lang: Lang; locale: DateLocale }) {
  return (
    <OffboardingPanel
      offboarding={view.offboarding ?? null}
      backupPurgeDays={view.backup_purge_days}
      coolOffHours={view.offboarding_cool_off_hours ?? 0}
      accountingRecords={view.accounting_records ?? []}
      accountingYears={accountingYears(view)}
      tenantId={tenantId}
      lang={lang}
      locale={locale}
    />
  );
}

export default async function DataSettingsPage() {
  const ctx = await crmContext();
  if (ctx.apiDown) return null;
  const { session } = await serverContext();
  if (!session) return null;
  const owner = ctx.role === "owner";
  const [lifecycle, trash, support, requests, exports] = await Promise.all([
    crmCall<LifecycleView>(ctx.cfg, session, "GET", "lifecycle"),
    crmCall<TrashPage>(ctx.cfg, session, "GET", "trash"),
    crmCall<SupportAccess>(ctx.cfg, session, "GET", "support-access"),
    owner ? crmCall<RequestsView>(ctx.cfg, session, "GET", "data/requests") : null,
    owner ? crmCall<ExportsView>(ctx.cfg, session, "GET", "data/exports") : null,
  ]);
  const view = lifecycle.ok ? lifecycle.data : null;
  return (
    <SettingsPage testId="crm-data-settings" title={t(ctx.lang, "data.title")} subtitle={t(ctx.lang, "data.subtitle")}>
      {!owner && <RoleLockNote role={t(ctx.lang, "roleGate.agencyOwner")} testId="data-owner-only" />}
      <DryRunLine on={!!view?.deletion_dry_run} lang={ctx.lang} />
      <DataHubCards reads={{ lifecycle, trash, requests, exports }} now={new Date().toISOString()} lang={ctx.lang} locale={ctx.locale} />
      {view && <DataWindowsForm view={view} lang={ctx.lang} />}
      {/* AA-1221: every role reads support access; a failed read says so instead of hiding the panel. */}
      <ReadSection result={support} what={t(ctx.lang, "loadError.support")} testId="data-support-error">
        {(d) => <SupportAccessView view={d} lang={ctx.lang} locale={ctx.locale} />}
      </ReadSection>
      {view && owner && <Leaving view={view} tenantId={ctx.me.tenant_id} lang={ctx.lang} locale={ctx.locale} />}
      <p data-testid="data-public-pages" style={{ margin: 0, fontSize: TYPE.small, display: "flex", flexWrap: "wrap", gap: SPACE.md }}>
        <span>{t(ctx.lang, "data.publicPages")}</span>
        <KitLink look="inline" href={DATA_PATH}>{t(ctx.lang, "help.data.page")}</KitLink>
        <KitLink look="inline" href={SUBPROCESSORS_PATH}>{t(ctx.lang, "help.data.subprocessors")}</KitLink>
      </p>
    </SettingsPage>
  );
}
