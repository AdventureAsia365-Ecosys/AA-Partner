"use client";
// web/components/calendar/CalendarSyncPanel.tsx — AA-1011: the Calendar card, one component for its two homes. The
// member connects their own Google or Microsoft 365 calendar (OAuth through AA's client; the consent comes back through
// /connect/mail/callback, which sends it to the page that started it as ?calendar_code&calendar_state), and the CRM
// pushes their departures and tasks one way. Disconnect asks first; the API then removes the pushed events and the
// token (no revoke at the provider: the OAuth client is the mailbox's, the dialog says how to remove access). A
// provider AA has no client for (Microsoft until the Entra values exist) shows "Not available yet".
//
// Where it sits and how it reaches the CRM API is the caller's (`send`, `returnTo`, `returnPath`):
// - the Content studio's Account > Integrations (app/(studio)/portal/_components/CalendarSyncCard.tsx): the studio's
//   own route handler, never the CRM's /bff (a studio session picks no CRM agency, S294);
// - the CRM's Settings > Your calendar (components/calendar/CrmCalendarSync.tsx, S310): the CRM's browser BFF, for a
//   CRM-only member who has no studio role.
// The connections listed are always the person's own (the API reads them by member). This file imports neither
// transport, so a studio page never pulls in the CRM's bffClient.
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, ConfirmModal, Field, K, Select, TYPE, space, useFormat, useT } from "@/app/_kit";
import {
  CALENDAR_PROVIDERS,
  HEALTH_TONE,
  calendarReturn,
  connectionHealth,
  connectionOf,
  errorKey,
  type CalendarConnection,
  type CalendarConnectionsView,
  type CalendarProvider,
  type CalendarReturnTo,
  type CalendarScope,
  type CalendarSend,
} from "@/lib/calendarSync";
import { CALENDAR_SYNC_MESSAGES } from "./calendarSync.messages";

type Key = keyof typeof CALENDAR_SYNC_MESSAGES.en;
type Message = { ok: boolean; key: Key };
const HEALTH_KEY = {
  syncing: "health_syncing",
  needs_reconnect: "health_needs_reconnect",
  aa_setup: "health_aa_setup",
  disconnecting: "health_disconnecting",
  waiting: "health_waiting",
} as const satisfies Record<string, Key>;

function errKey(detail: string | null | undefined): Key {
  return `err_${errorKey(detail)}` as Key;
}

const text = { margin: 0, fontSize: TYPE.small, color: K.body } as const;

export interface CalendarSyncPanelProps {
  /** The person's own connections (null: the read failed; every provider then reads "not available"). */
  view: CalendarConnectionsView | null;
  /** One write to the CRM API (path after calendar/connections). */
  send: CalendarSend;
  /** Which page the consent comes back to (the API picks the state prefix from it). */
  returnTo: CalendarReturnTo;
  /** This page's path, to drop the OAuth code from the address bar once handled. */
  returnPath: string;
  /** Read the connections again after a change. */
  onChanged: () => void;
  testId?: string;
}

export function CalendarSyncPanel({ view, send, returnTo, returnPath, onChanged, testId = "calendar-sync" }: CalendarSyncPanelProps) {
  const t = useT(CALENDAR_SYNC_MESSAGES);
  const { formatDateTime } = useFormat();
  const router = useRouter();
  const [message, setMessage] = useState<Message | null>(null);
  const [busy, setBusy] = useState(false);
  const [scope, setScope] = useState<CalendarScope>("mine");
  const [confirm, setConfirm] = useState<CalendarConnection | null>(null);
  const handled = useRef(false);

  async function call<T>(path: string, body?: unknown): Promise<T | null> {
    setBusy(true);
    setMessage(null);
    const res = await send<T>(path, body);
    setBusy(false);
    if (!res.ok) {
      if (!res.redirecting) setMessage({ ok: false, key: errKey(res.detail) });
      return null;
    }
    return res.data;
  }

  // The OAuth return: complete once, then drop the code from the address bar.
  useEffect(() => {
    if (handled.current) return;
    handled.current = true;
    const back = calendarReturn(new URLSearchParams(window.location.search));
    if (!back) return;
    void (async () => {
      if ("error" in back) {
        await Promise.resolve();
        setMessage({ ok: false, key: back.error === "denied" ? "err_denied" : "err_generic" });
      } else if (await call("oauth/complete", back)) {
        setMessage({ ok: true, key: "connected" });
        onChanged();
      }
      router.replace(returnPath);
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function connect(provider: CalendarProvider) {
    const data = await call<{ authorize_url?: string }>("oauth/start", { provider, scope, return_to: returnTo });
    if (data?.authorize_url) window.location.assign(data.authorize_url);
  }

  async function disconnect(c: CalendarConnection) {
    const done = await call(`${c.calendar_connection_id}/disconnect`);
    setConfirm(null);
    if (done) {
      setMessage({ ok: true, key: "disconnected" });
      onChanged();
    }
  }

  const status = message && (
    <p role="status" data-testid="calendar-message" style={{ ...text, color: message.ok ? K.ink : K.danger }}>
      {t(message.key)}
    </p>
  );

  // No CRM role in the studio's agency (or no CRM there): nothing to connect; say why. A finished OAuth return still
  // shows its message.
  if (view?.available === false) {
    return (
      <div style={{ display: "grid", gap: space(2), minWidth: 0 }} data-testid={testId}>
        <p style={text} data-testid="calendar-no-crm">{t("noCrm")}</p>
        {status}
      </div>
    );
  }

  const row = (label: string, value: React.ReactNode, rowTestId?: string) => (
    <>
      <dt style={{ color: K.muted }}>{label}</dt>
      <dd style={{ margin: 0, overflowWrap: "anywhere", minWidth: 0 }} data-testid={rowTestId}>{value}</dd>
    </>
  );

  function providerBlock(provider: CalendarProvider) {
    const c = connectionOf(view, provider);
    const available = !!view?.providers[provider];
    if (!c) {
      return (
        <div key={provider} style={{ display: "flex", alignItems: "center", gap: space(3), flexWrap: "wrap" }}
          data-testid={`calendar-${provider}`}>
          <strong style={{ fontSize: TYPE.small, minWidth: 180 }}>{t(provider)}</strong>
          {available ? (
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void connect(provider)}
              testId={`calendar-${provider}-connect`}>{t("connect")}</Button>
          ) : (
            <span style={{ fontSize: TYPE.caption, color: K.muted }} data-testid={`calendar-${provider}-unavailable`}>
              {t("notAvailable")}
            </span>
          )}
        </div>
      );
    }
    const health = connectionHealth(c);
    return (
      <div key={provider} style={{ display: "grid", gap: space(2), minWidth: 0 }} data-testid={`calendar-${provider}`}>
        <strong style={{ fontSize: TYPE.small }}>{t(provider)}</strong>
        <dl style={{ display: "grid", gridTemplateColumns: "max-content minmax(0, 1fr)", gap: `${space(1)} ${space(3)}`, margin: 0, fontSize: TYPE.small }}>
          {row(t("connectedAs"), c.address, `calendar-${provider}-address`)}
          {row(t("status"), <Badge tone={HEALTH_TONE[health]}>{t(HEALTH_KEY[health])}</Badge>, `calendar-${provider}-status`)}
          {row(t("scope"), t(c.scope === "agency" ? "scopeAgency" : "scopeMine"))}
          {row(t("lastPush"), c.last_ok_at ? formatDateTime(c.last_ok_at) : t("never"))}
          {row(t("events"), String(c.event_count))}
        </dl>
        {health === "aa_setup" && (
          <p style={{ ...text, color: K.muted }} data-testid={`calendar-${provider}-aa-setup`}>{t("aaSetupHint")}</p>
        )}
        {c.status === "active" && (
          <div style={{ display: "flex", gap: space(2), flexWrap: "wrap" }}>
            {health === "needs_reconnect" && available && (
              <Button size="sm" variant="primary" disabled={busy} onClick={() => void connect(provider)}
                testId={`calendar-${provider}-reconnect`}>{t("reconnect")}</Button>
            )}
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => setConfirm(c)}
              testId={`calendar-${provider}-disconnect`}>{t("disconnect")}</Button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div style={{ display: "grid", gap: space(3), minWidth: 0 }} data-testid={testId}>
      <p style={text}>{t("intro")}</p>
      <Field label={t("scope")}>
        <Select value={scope} onChange={(e) => setScope(e.target.value as CalendarScope)} disabled={busy}
          options={[{ value: "mine", label: t("scopeMine") }, { value: "agency", label: t("scopeAgency") }]} />
      </Field>
      {CALENDAR_PROVIDERS.map(providerBlock)}
      {status}
      <ConfirmModal
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        onConfirm={() => confirm && void disconnect(confirm)}
        title={t("confirmTitle")}
        body={t("confirmBody")}
        confirmLabel={t("confirmLabel")}
        destructive
        busy={busy}
        testId="calendar-disconnect-confirm"
      />
    </div>
  );
}
