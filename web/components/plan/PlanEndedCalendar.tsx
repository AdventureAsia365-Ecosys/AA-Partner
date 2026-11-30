"use client";
// web/components/plan/PlanEndedCalendar.tsx — AA-1189 D6 (S299 follow-up): on the "plan ended" page, the person's own
// Google / Microsoft 365 calendar connections (the CRM pushed departures and tasks into them) with Disconnect, the exit
// path of a third-party OAuth link. Both routes stay open after the CRM plan ended (app.plan_lapse.EXEMPT_ROUTES):
// GET /calendar/connections (read by the server page) and POST /calendar/connections/{id}/disconnect (the browser,
// through the BFF allow-list, lib/bff.ts). Any member disconnects their own calendar; the API removes the added events
// and the CRM's copy of the token, as on the Content studio's Calendar card. Shown only when the person has one.
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, ConfirmModal, K } from "@/app/_kit";
import { bffSend } from "@/lib/bffClient";
import { type CalendarConnection, disconnectPath } from "@/lib/calendarSync";
import { t, type Lang } from "@/lib/i18n";

const heading: React.CSSProperties = { margin: "8px 0 0", fontSize: 15, color: K.ink };
const small: React.CSSProperties = { margin: 0, fontSize: 13, color: K.muted };

export function PlanEndedCalendar({ connections, lang }: { connections: CalendarConnection[]; lang: Lang }) {
  const router = useRouter();
  const [confirm, setConfirm] = useState<CalendarConnection | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  if (connections.length === 0) return null;

  async function disconnect(c: CalendarConnection) {
    setBusy(true);
    setError(false);
    const res = await bffSend("POST", disconnectPath(c));
    setBusy(false);
    setConfirm(null);
    if (res.ok) router.refresh();
    else if (!("redirecting" in res && res.redirecting)) setError(true);
  }

  return (
    <div data-testid="plan-ended-calendar" style={{ display: "grid", gap: 8 }}>
      <h2 style={heading}>{t(lang, "plan.ended.calendar")}</h2>
      <p style={small}>{t(lang, "plan.ended.calendar.help")}</p>
      {connections.map((c) => (
        <div
          key={c.calendar_connection_id}
          data-testid={`plan-ended-calendar-${c.provider}`}
          style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}
        >
          <span style={{ fontSize: 13, color: K.ink, minWidth: 0, overflowWrap: "anywhere" }}>
            {t(lang, c.provider === "microsoft" ? "plan.ended.calendar.microsoft" : "plan.ended.calendar.google")} · {c.address}
          </span>
          {c.status === "active" ? (
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => setConfirm(c)} testId={`plan-ended-calendar-${c.provider}-disconnect`}>
              {t(lang, "plan.ended.calendar.disconnect")}
            </Button>
          ) : (
            <span style={small}>{t(lang, "plan.ended.calendar.disconnecting")}</span>
          )}
        </div>
      ))}
      {error && (
        <p role="alert" style={{ margin: 0, fontSize: 13, color: K.danger }}>
          {t(lang, "plan.ended.calendar.error")}
        </p>
      )}
      <ConfirmModal
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        onConfirm={() => confirm && void disconnect(confirm)}
        title={t(lang, "plan.ended.calendar.confirmTitle")}
        body={t(lang, "plan.ended.calendar.confirmBody")}
        confirmLabel={t(lang, "plan.ended.calendar.disconnect")}
        destructive
        busy={busy}
        testId="plan-ended-calendar-confirm"
      />
    </div>
  );
}
