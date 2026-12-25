// web/app/(crm)/settings/import/page.tsx — Settings > Import clients (AA-962, card CRM-31 "phased CSV import with dry
// run"): the four phases, preview, import and the recent imports. Owner only (the API answers other roles 403; the
// page shows the kit lock note instead of the wizard, AA-1240).
import { RoleLockNote } from "@/app/_kit";
import { ImportWizard } from "@/components/onboarding/ImportWizard";
import { SettingsPage } from "@/components/settings/SettingsPage";
import { crmCall } from "@/lib/crmApi";
import { crmContext } from "@/lib/crmContext";
import { t } from "@/lib/i18n";
import type { ImportStatus } from "@/lib/onboarding";
import { serverContext } from "@/lib/serverContext";

export const dynamic = "force-dynamic";

export default async function ImportPage() {
  const ctx = await crmContext();
  if (ctx.apiDown) return null;
  const owner = ctx.role === "owner";
  const { session } = await serverContext();
  const recent =
    session && owner ? await crmCall<{ imports: ImportStatus[] }>(ctx.cfg, session, "GET", "client-imports") : null;
  return (
    <SettingsPage testId="crm-import" title={t(ctx.lang, "onb.imp.title")} subtitle={t(ctx.lang, "onb.imp.subtitle")}>
      {owner ? (
        <ImportWizard recent={recent && recent.ok ? recent.data.imports : null} lang={ctx.lang} locale={ctx.locale} />
      ) : (
        <RoleLockNote need="see" role={t(ctx.lang, "roleGate.agencyOwner")} testId="import-owner-only" />
      )}
    </SettingsPage>
  );
}
