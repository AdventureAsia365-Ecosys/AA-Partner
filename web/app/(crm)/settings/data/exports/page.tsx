// web/app/(crm)/settings/data/exports/page.tsx — Settings > Data and privacy > Exports (AA-967; its own page since AA-1336):
// the owner's whole-agency and client exports. Another role gets the kit lock note and no call is made.
import { LoadErrorRefresh } from "@/components/LoadErrorRefresh";
import { DataExportsView } from "@/components/settings/DataExportsView";
import { DataSubPage } from "@/components/settings/DataSubPage";
import { crmCall } from "@/lib/crmApi";
import { crmContext } from "@/lib/crmContext";
import { t } from "@/lib/i18n";
import type { ExportsView } from "@/lib/portability";
import { serverContext } from "@/lib/serverContext";

export const dynamic = "force-dynamic";

export default async function DataExportsPage() {
  const ctx = await crmContext();
  if (ctx.apiDown) return null;
  const { session } = await serverContext();
  if (!session) return null;
  if (ctx.role !== "owner") return <DataSubPage page="exports" locked lang={ctx.lang} />;
  const exports = await crmCall<ExportsView>(ctx.cfg, session, "GET", "data/exports");
  return (
    <DataSubPage page="exports" lang={ctx.lang}>
      {exports.ok ? (
        <DataExportsView view={exports.data} lang={ctx.lang} locale={ctx.locale} />
      ) : (
        <LoadErrorRefresh what={t(ctx.lang, "loadError.dataExports")} testId="data-exports-error" />
      )}
    </DataSubPage>
  );
}
