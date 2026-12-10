"use client";
// web/app/(studio)/portal/_components/CalendarSyncCard.tsx — AA-1011 part 3: Account > Integrations > Calendar. The
// card itself is components/calendar/CalendarSyncPanel.tsx (shared with the CRM's Settings > Your calendar since S310);
// this file is the studio's transport. S294: every call goes through the studio's own route handler
// (/api/studio/calendar, lib/studio/calendar.ts) with the studio's tenant, never the CRM's /bff (a studio session picks
// no CRM agency, so /bff answered 409 on page load); a person with no CRM role in this agency sees why and no connect
// button (the read answers 200 with available: false).
import { useQuery } from "@tanstack/react-query";
import { useT } from "@/app/_kit";
import { CalendarSyncPanel } from "@/components/calendar/CalendarSyncPanel";
import { CALENDAR_SYNC_MESSAGES } from "@/components/calendar/calendarSync.messages";
import { CALENDAR_RETURN, type CalendarConnectionsView, type CalendarSend, type CalendarSent } from "@/lib/calendarSync";
import { studioCalendarUrl } from "@/lib/studio/calendar";
import { SectionSkeleton } from "./SectionSkeleton";

/** A JSON call to the studio's calendar handler. A 401 (the partner session ran out) reloads through /auth/refresh,
 *  like the CRM's bffSend; the caller then shows no error. */
async function studioSend<T>(method: "GET" | "POST", rest: string, body?: unknown): Promise<CalendarSent<T>> {
  let res: Response;
  try {
    res = await fetch(studioCalendarUrl(rest), {
      method,
      headers: body === undefined ? { Accept: "application/json" } : { Accept: "application/json", "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "same-origin",
    });
  } catch {
    return { ok: false, detail: "network" };
  }
  if (res.status === 401) {
    window.location.assign(`/auth/refresh?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
    return { ok: false, detail: "session_expired", redirecting: true };
  }
  const json = (await res.json().catch(() => null)) as unknown;
  if (!res.ok) {
    const detail = (json as { detail?: unknown } | null)?.detail;
    return { ok: false, detail: typeof detail === "string" ? detail : "error" };
  }
  return { ok: true, data: json as T };
}

const studioPost: CalendarSend = <T,>(path: string, body?: unknown) => studioSend<T>("POST", path, body);

export function useCalendarConnections() {
  const q = useQuery({
    queryKey: ["integration", "calendar"],
    queryFn: async () => {
      const res = await studioSend<CalendarConnectionsView>("GET", "");
      return res.ok ? res.data : null;
    },
  });
  return { view: q.data ?? null, loading: q.isLoading, refresh: q.refetch };
}

export function CalendarSyncCard() {
  const t = useT(CALENDAR_SYNC_MESSAGES);
  const { view, loading, refresh } = useCalendarConnections();
  if (loading && !view) return <SectionSkeleton label={t("loading")} />;
  return (
    <CalendarSyncPanel
      view={view}
      send={studioPost}
      returnTo="studio"
      returnPath={CALENDAR_RETURN}
      onChanged={() => void refresh()}
    />
  );
}
