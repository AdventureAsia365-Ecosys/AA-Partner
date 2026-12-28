// web/app/(crm)/settings/templates/page.tsx — Settings > Message templates (AA-951, card CRM-22, R9): the agency's
// template library and the AA starter templates not added yet.
import { ErrorState } from "@/app/_kit";
import { MessageTemplates } from "@/components/settings/MessageTemplates";
import { SettingsPage } from "@/components/settings/SettingsPage";
import { crmCall } from "@/lib/crmApi";
import { crmContext } from "@/lib/crmContext";
import { t } from "@/lib/i18n";
import { serverContext } from "@/lib/serverContext";
import type { TemplateLibrary } from "@/lib/textProposal";

export const dynamic = "force-dynamic";

export default async function TemplatesPage() {
  const ctx = await crmContext();
  if (ctx.apiDown) return null;
  const { session } = await serverContext();
  if (!session) return null;
  const library = await crmCall<TemplateLibrary>(ctx.cfg, session, "GET", "message-templates");
  return (
    <SettingsPage testId="crm-templates" title={t(ctx.lang, "templates.title")} subtitle={t(ctx.lang, "templates.subtitle")}>
      {!library.ok ? <ErrorState message={t(ctx.lang, "error.api")} /> : <MessageTemplates library={library.data} role={ctx.role} lang={ctx.lang} />}
    </SettingsPage>
  );
}
