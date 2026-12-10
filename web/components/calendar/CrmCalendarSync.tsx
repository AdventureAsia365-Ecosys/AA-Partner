"use client";
// web/components/calendar/CrmCalendarSync.tsx — AA-1011 (S310): the Calendar card on the CRM's Settings > Your
// calendar, for every CRM role (a CRM-only member has no studio role, so the Content studio's Account > Integrations
// card was out of reach). The page reads the member's own connections on the server (GET calendar/connections, a
// server-only line); the card's writes go through the CRM's browser BFF (POST calendar/connections/oauth/start |
// complete, POST calendar/connections/<id>/disconnect: BFF_ROUTES lines of lib/bff.ts) with the agency the CRM session
// picked. The consent comes back here (return_to "crm", state prefix "cal.crm."). Same API, same OAuth flow, same card
// as the studio's (components/calendar/CalendarSyncPanel.tsx).
import { useRouter } from "next/navigation";
import { bffSend } from "@/lib/bffClient";
import { CRM_CALENDAR_RETURN, connectionsPath, type CalendarConnectionsView, type CalendarSend } from "@/lib/calendarSync";
import { CalendarSyncPanel } from "./CalendarSyncPanel";

/** The card's writes through the CRM's browser BFF (exported for the unit test). */
export const crmPost: CalendarSend = <T,>(path: string, body?: unknown) => bffSend<T>("POST", connectionsPath(path), body);

export function CrmCalendarSync({ view }: { view: CalendarConnectionsView }) {
  const router = useRouter();
  return (
    <CalendarSyncPanel
      view={view}
      send={crmPost}
      returnTo="crm"
      returnPath={CRM_CALENDAR_RETURN}
      onChanged={() => router.refresh()}
      testId="crm-calendar-sync"
    />
  );
}
