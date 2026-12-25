// web/app/(crm)/settings/connections/page.tsx — Settings > Connections and privacy (AA-962, card CRM-31; errata S247
// §2): the status of every connection the agency brings and the controller settings. Every role sees the status; the
// owner changes the privacy settings (the API decides).
import { ErrorState } from "@/app/_kit";
import { ConnectionsView } from "@/components/onboarding/ConnectionsView";
import { SettingsPage } from "@/components/settings/SettingsPage";
import { crmCall } from "@/lib/crmApi";
import { crmContext } from "@/lib/crmContext";
import { t } from "@/lib/i18n";
import type { OnboardingView } from "@/lib/onboarding";
import { serverContext } from "@/lib/serverContext";

export const dynamic = "force-dynamic";

export default async function ConnectionsPage() {
  const ctx = await crmContext();
  if (ctx.apiDown) return null;
  const { session } = await serverContext();
  const view = session ? await crmCall<OnboardingView>(ctx.cfg, session, "GET", "onboarding") : null;
  return (
    <SettingsPage testId="crm-connections" title={t(ctx.lang, "onb.settings.connections")} subtitle={t(ctx.lang, "onb.conn.pageSubtitle")}>
      {!view || !view.ok ? (
        <ErrorState message={t(ctx.lang, "onb.error")} />
      ) : (
        <ConnectionsView view={view.data} owner={ctx.role === "owner"} lang={ctx.lang} />
      )}
    </SettingsPage>
  );
}
