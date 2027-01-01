// web/app/(crm)/settings/data/rules/page.tsx — Settings > Data and privacy > Rules (AA-942; its own page since AA-1336): the
// retention rules for every role; the owner also places and releases legal holds and sees the last lifecycle runs.
import { LoadErrorRefresh } from "@/components/LoadErrorRefresh";
import { DataRulesView } from "@/components/settings/DataRulesView";
import { DataSubPage } from "@/components/settings/DataSubPage";
import { crmCall } from "@/lib/crmApi";
import { crmContext } from "@/lib/crmContext";
import { t } from "@/lib/i18n";
import type { LifecycleView } from "@/lib/lifecycle";
import { serverContext } from "@/lib/serverContext";

export const dynamic = "force-dynamic";

export default async function DataRulesPage() {
  const ctx = await crmContext();
  if (ctx.apiDown) return null;
  const { session } = await serverContext();
  if (!session) return null;
  const view = await crmCall<LifecycleView>(ctx.cfg, session, "GET", "lifecycle");
  return (
    <DataSubPage page="rules" lang={ctx.lang}>
      {view.ok ? (
        <DataRulesView view={view.data} lang={ctx.lang} locale={ctx.locale} />
      ) : (
        <LoadErrorRefresh what={t(ctx.lang, "loadError.dataRules")} testId="data-rules-error" />
      )}
    </DataSubPage>
  );
}
