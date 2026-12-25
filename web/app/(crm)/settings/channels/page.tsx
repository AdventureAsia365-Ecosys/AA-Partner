// web/app/(crm)/settings/channels/page.tsx — Settings > SMS and WhatsApp (AA-958, card CRM-28): the agency's own Twilio
// connection, its webhook addresses, the test and the approved WhatsApp templates. Every role sees the status; the
// owner connects and changes it (the API decides); the others read it under the kit lock note (AA-1240).
import { ErrorState } from "@/app/_kit";
import { ChannelsSettings } from "@/components/messaging/ChannelsSettings";
import { SettingsPage } from "@/components/settings/SettingsPage";
import { crmCall } from "@/lib/crmApi";
import { crmContext } from "@/lib/crmContext";
import { t } from "@/lib/i18n";
import type { MessagingView } from "@/lib/messaging";
import { serverContext } from "@/lib/serverContext";

export const dynamic = "force-dynamic";

export default async function ChannelsPage() {
  const ctx = await crmContext();
  if (ctx.apiDown) return null;
  const { session } = await serverContext();
  if (!session) return null;
  const view = await crmCall<MessagingView>(ctx.cfg, session, "GET", "messaging");
  return (
    <SettingsPage testId="crm-channels" title={t(ctx.lang, "msg.title")} subtitle={t(ctx.lang, "msg.subtitle")}>
      {!view.ok ? (
        <ErrorState message={t(ctx.lang, "error.api")} />
      ) : (
        <ChannelsSettings view={view.data} owner={ctx.role === "owner"} lang={ctx.lang} locale={ctx.locale} />
      )}
    </SettingsPage>
  );
}
