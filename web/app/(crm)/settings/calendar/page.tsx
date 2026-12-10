// web/app/(crm)/settings/calendar/page.tsx — Settings > Your calendar (AA-1011, S310). Every CRM role connects,
// checks and disconnects their own Google or Microsoft 365 calendar here, into which the CRM pushes their departures
// and tasks one way; before, the card lived only on the Content studio's Account > Integrations, which a CRM-only
// member (no studio role) cannot open. The connections are read on the server (GET calendar/connections: the
// member's own; open after the CRM plan ended so a calendar can still be disconnected); the card
// (components/calendar/CrmCalendarSync.tsx) writes through the BFF. ?calendar_code&calendar_state (or
// ?calendar_error) arrive from /connect/mail/callback after the provider's consent; the card completes the connection.
import Link from "next/link";
import { ErrorState, K, TYPE, space } from "@/app/_kit";
import { Panel, PageTitle } from "@/components/PageTitle";
import { CrmCalendarSync } from "@/components/calendar/CrmCalendarSync";
import type { CalendarConnectionsView } from "@/lib/calendarSync";
import { crmCall } from "@/lib/crmApi";
import { crmContext } from "@/lib/crmContext";
import { t } from "@/lib/i18n";
import { serverContext } from "@/lib/serverContext";

export const dynamic = "force-dynamic";

export default async function CalendarSettingsPage() {
  const ctx = await crmContext();
  if (ctx.apiDown) return null;
  const { session } = await serverContext();
  if (!session) return null;
  const view = await crmCall<CalendarConnectionsView>(ctx.cfg, session, "GET", "calendar/connections");
  return (
    <div data-testid="crm-calendar-settings" style={{ display: "grid", gap: space(3), maxWidth: 820, minWidth: 0 }}>
      <Link href="/settings" style={{ fontSize: TYPE.small }}>
        ← {t(ctx.lang, "settings.title")}
      </Link>
      <PageTitle title={t(ctx.lang, "calSync.title")} subtitle={t(ctx.lang, "calSync.subtitle")} />
      {view.ok ? (
        <Panel testId="crm-calendar-panel">
          <CrmCalendarSync view={view.data} />
        </Panel>
      ) : (
        <ErrorState message={t(ctx.lang, "error.api")} />
      )}
      <p style={{ margin: 0, fontSize: TYPE.small, color: K.muted }}>
        <Link href="/calendar" data-testid="crm-calendar-feed-link">
          {t(ctx.lang, "calSync.feed")}
        </Link>
      </p>
    </div>
  );
}
