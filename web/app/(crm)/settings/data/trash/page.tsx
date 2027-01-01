// web/app/(crm)/settings/data/trash/page.tsx — Settings > Data and privacy > Trash (AA-942; its own page since AA-1336): every
// role sees and restores what they deleted, the owner everything, plus the clients archived after inactivity. A trash
// longer than one page is read from `?trash_from=`.
import { LoadErrorRefresh } from "@/components/LoadErrorRefresh";
import { DataSubPage } from "@/components/settings/DataSubPage";
import { DataTrashView } from "@/components/settings/DataTrashView";
import { crmCall } from "@/lib/crmApi";
import { crmContext } from "@/lib/crmContext";
import { t } from "@/lib/i18n";
import { trashFrom, type LifecycleView, type TrashPage } from "@/lib/lifecycle";
import { serverContext } from "@/lib/serverContext";

export const dynamic = "force-dynamic";

export default async function DataTrashPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await crmContext();
  if (ctx.apiDown) return null;
  const { session } = await serverContext();
  if (!session) return null;
  const from = trashFrom((await searchParams).trash_from);
  const [view, trash] = await Promise.all([
    crmCall<LifecycleView>(ctx.cfg, session, "GET", "lifecycle"),
    crmCall<TrashPage>(ctx.cfg, session, "GET", "trash", from ? { query: new URLSearchParams({ offset: String(from) }) } : {}),
  ]);
  return (
    <DataSubPage page="trash" lang={ctx.lang}>
      {view.ok ? (
        <DataTrashView view={view.data} trash={trash.ok ? trash.data : null} now={new Date().toISOString()} lang={ctx.lang} locale={ctx.locale} />
      ) : (
        <LoadErrorRefresh what={t(ctx.lang, "loadError.dataRules")} testId="data-rules-error" />
      )}
    </DataSubPage>
  );
}
