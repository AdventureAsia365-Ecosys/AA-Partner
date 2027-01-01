// web/app/(crm)/settings/data/requests/page.tsx — Settings > Data and privacy > Data requests (AA-967; its own page since
// AA-1336): the owner's log of what clients asked about their data. Another role gets the kit lock note and no call is made.
// GET lifecycle/offboarding only says whether deletion is a dry run here (an erasure would be refused).
import { LoadErrorRefresh } from "@/components/LoadErrorRefresh";
import { DataRequestsView } from "@/components/settings/DataRequestsView";
import { DryRunLine } from "@/components/settings/DataSend";
import { DataSubPage } from "@/components/settings/DataSubPage";
import { crmCall } from "@/lib/crmApi";
import { crmContext } from "@/lib/crmContext";
import { DATA_PAGES } from "@/lib/dataHub";
import { t } from "@/lib/i18n";
import type { RequestsView } from "@/lib/portability";
import { serverContext } from "@/lib/serverContext";

export const dynamic = "force-dynamic";

export default async function DataRequestsPage() {
  const ctx = await crmContext();
  if (ctx.apiDown) return null;
  const { session } = await serverContext();
  if (!session) return null;
  if (ctx.role !== "owner") return <DataSubPage page="requests" locked lang={ctx.lang} />;
  const [requests, leaving] = await Promise.all([
    crmCall<RequestsView>(ctx.cfg, session, "GET", "data/requests"),
    crmCall<{ deletion_dry_run?: boolean }>(ctx.cfg, session, "GET", "lifecycle/offboarding"),
  ]);
  return (
    <DataSubPage page="requests" lang={ctx.lang}>
      <DryRunLine on={leaving.ok && !!leaving.data.deletion_dry_run} lang={ctx.lang} />
      {requests.ok ? (
        <DataRequestsView view={requests.data} lang={ctx.lang} locale={ctx.locale} exportsHref={DATA_PAGES.exports} />
      ) : (
        <LoadErrorRefresh what={t(ctx.lang, "loadError.dataRequests")} testId="data-requests-error" />
      )}
    </DataSubPage>
  );
}
