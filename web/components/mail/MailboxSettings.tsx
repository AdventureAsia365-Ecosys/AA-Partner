"use client";
// web/components/mail/MailboxSettings.tsx — Settings > Mailbox (AA-945; errata S247 §2 "Mailbox" connection): the
// member's own mailbox and (owner) the agency's: Gmail / Microsoft 365 by OAuth, SMTP with an app password; health,
// Test, Disconnect, who pays; the forward-in address with the Gmail forwarding code and the Microsoft 365 BCC help;
// the sender table. After the provider's consent, /connect/mail/callback brings code + state back here and this
// view posts them to the API (same-origin BFF write). S252: the mail history import section (MailImport.tsx).
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button, K, LoadError, useHydrated } from "@/app/_kit";
import { MailImport } from "@/components/mail/MailImport";
import { Panel } from "@/components/PageTitle";
import { useConfirm } from "@/components/useConfirm";
import { SectionResult, type SectionMessage } from "@/components/settings/SettingsSection";
import { useTouched } from "@/components/settings/UnsavedGuard";
import { bffSend } from "@/lib/bffClient";
import { formatDate, type DateLocale } from "@/lib/dates";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import {
  mailErrorKey,
  senderLabel,
  SMTP_PORTS,
  type IngestAddress,
  type Mailbox,
  type MailboxView,
  type SenderRow,
} from "@/lib/mail";
import type { Role } from "@/lib/nav";

const field: React.CSSProperties = {
  font: "inherit",
  fontSize: 13,
  padding: "6px 8px",
  borderRadius: 8,
  border: `1px solid ${K.line2}`,
  background: K.card,
  color: K.ink,
  boxSizing: "border-box",
};

type Scope = "own" | "agency";

type Message = { ok: boolean; text: string; /** The SMTP form's own refusal. */ smtp?: true };
const smtpRefusal = (m: Message | null): SectionMessage => (m?.smtp ? { tone: "danger", text: m.text } : null);

export function MailboxSettings({
  view,
  ingest,
  senders,
  role,
  lang,
  locale,
  oauth,
}: {
  view: MailboxView;
  /** AA-1221: null when the read failed (a successful read without an address is "not configured"). */
  ingest: IngestAddress | null;
  /** AA-1221: null when the read failed (never an empty list). */
  senders: SenderRow[] | null;
  role: Role;
  lang: Lang;
  locale: DateLocale;
  oauth: { code: string; state: string } | { error: string } | null;
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  const tr = (key: string) => t(lang, key as MessageKey);
  // A provider error on the OAuth return is known at the first render: the initial message, not an effect's setState.
  const [message, setMessage] = useState<Message | null>(() =>
    oauth && "error" in oauth ? { ok: false, text: tr(`mail.oauthError.${oauth.error}`) } : null,
  );
  const [busy, setBusy] = useState(false);
  const smtp = useTouched();
  const { confirm, dialog } = useConfirm();
  const [smtpFor, setSmtpFor] = useState<Scope | null>(null);
  const completed = useRef(false);

  async function call(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown, ok?: string): Promise<unknown> {
    setBusy(true);
    setMessage(null);
    const res = await bffSend<Record<string, unknown>>(method, path, body);
    setBusy(false);
    if (!res.ok) {
      setMessage({ ok: false, text: tr(mailErrorKey(res.detail)) });
      return null;
    }
    if (ok) setMessage({ ok: true, text: tr(ok) });
    return res.data;
  }

  useEffect(() => {
    if (!oauth || "error" in oauth || completed.current) return;
    completed.current = true;
    void call("POST", "mailbox/oauth/complete", oauth, "mail.connected").then(() => {
      router.replace("/settings/mailbox");
      router.refresh();
    });
  }, [oauth]);

  async function connect(provider: "google" | "microsoft", scope: Scope) {
    const data = (await call("POST", "mailbox/oauth/start", { provider, scope })) as { authorize_url?: string } | null;
    if (data?.authorize_url) window.location.assign(data.authorize_url);
  }

  async function test(scope: Scope) {
    const data = (await call("POST", "mailbox/test", { scope })) as { result?: string } | null;
    if (data) setMessage({ ok: data.result === "ok", text: tr(data.result === "ok" ? "mail.testOk" : "mail.testFailed") });
    router.refresh();
  }

  async function disconnect(scope: Scope, address: string) {
    // AA-1218: disconnecting stops the mail this mailbox sends to clients; say so and wait for a confirm.
    const ok = await confirm({
      title: fmt(tr("mail.confirm.disconnectTitle"), { address }),
      body: tr(scope === "own" ? "mail.confirm.disconnectOwnBody" : "mail.confirm.disconnectAgencyBody"),
      confirmLabel: tr("mail.disconnect"),
      destructive: true,
      testId: "mailbox-disconnect-confirm",
    });
    if (ok === null) return;
    if (await call("DELETE", `mailbox?scope=${scope}`, undefined, "mail.disconnected")) router.refresh();
  }

  function card(scope: Scope, box: Mailbox | undefined) {
    const allowed = scope === "own" || role === "owner";
    return (
      <Panel title={tr(scope === "own" ? "mail.own" : "mail.agency")} testId={`mailbox-${scope}`}>
        {!allowed ? (
          <p style={{ margin: 0, fontSize: 13, color: K.muted }}>{tr("mail.agencyOwnerOnly")}</p>
        ) : (
          <div style={{ display: "grid", gap: 10 }}>
            {box ? (
              <dl style={{ display: "grid", gridTemplateColumns: "max-content 1fr", gap: "4px 14px", margin: 0, fontSize: 13 }}>
                <dt style={{ color: K.muted }}>{tr(`mail.kind.${box.kind}`)}</dt>
                <dd style={{ margin: 0, overflowWrap: "anywhere" }} data-testid={`mailbox-${scope}-address`}>
                  {box.address}
                </dd>
                <dt style={{ color: K.muted }}>{tr("mail.status")}</dt>
                <dd
                  style={{ margin: 0, color: box.status === "connected" ? K.ink : K.danger }}
                  data-testid={`mailbox-${scope}-status`}
                >
                  {tr(`mail.status.${box.status}`)}
                  {box.failure_class ? ` — ${tr(`mail.failure.${box.failure_class}`)}` : ""}
                </dd>
                {box.last_ok_at && (
                  <>
                    <dt style={{ color: K.muted }}>{tr("mail.lastOk")}</dt>
                    <dd style={{ margin: 0 }}>{formatDate(box.last_ok_at.slice(0, 10), locale)}</dd>
                  </>
                )}
              </dl>
            ) : (
              <p style={{ margin: 0, fontSize: 13, color: K.muted }}>{tr("mail.none")}</p>
            )}
            {box && box.held_count > 0 && (
              <p style={{ margin: 0, fontSize: 13, color: K.danger }} data-testid={`mailbox-${scope}-held`}>
                {fmt(tr("mail.held"), { n: box.held_count })}
              </p>
            )}
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <Button size="sm" variant="primary" disabled={!hydrated || busy || !view.providers.google} onClick={() => connect("google", scope)}>
                {tr("mail.connectGmail")}
              </Button>
              <Button size="sm" disabled={!hydrated || busy || !view.providers.microsoft} onClick={() => connect("microsoft", scope)}>
                {tr("mail.connectMicrosoft")}
              </Button>
              <Button size="sm" disabled={!hydrated || busy} onClick={() => { smtp.clear(); setSmtpFor(smtpFor === scope ? null : scope); }}>
                {tr("mail.connectSmtp")}
              </Button>
              {box && box.status !== "disconnected" && (
                <>
                  <Button size="sm" disabled={!hydrated || busy} onClick={() => test(scope)}>
                    {tr("mail.test")}
                  </Button>
                  <Button size="sm" variant="danger" disabled={!hydrated || busy} onClick={() => void disconnect(scope, box.address)}>
                    {tr("mail.disconnect")}
                  </Button>
                </>
              )}
            </div>
            {(!view.providers.google || !view.providers.microsoft) && (
              <p style={{ margin: 0, fontSize: 12, color: K.muted }}>{tr("mail.providerOff")}</p>
            )}
            {smtpFor === scope && (
              <form
                data-testid={`mailbox-${scope}-smtp`}
                onChange={smtp.onChange}
                action={async (data) => {
                  const ok = await call(
                    "PUT",
                    "mailbox/smtp",
                    {
                      scope,
                      host: String(data.get("host") ?? "").trim(),
                      port: Number(data.get("port") ?? 0),
                      security: String(data.get("security") ?? "starttls"),
                      username: String(data.get("username") ?? ""),
                      password: String(data.get("password") ?? ""),
                      address: String(data.get("address") ?? "").trim(),
                    },
                    "mail.connected",
                  );
                  smtp.clear(); // the fields are empty again either way (React resets an action's form)
                  if (!ok) return setMessage((m) => m && { ...m, smtp: true }); // AA-1335: said beside its own Save
                  setSmtpFor(null);
                  router.refresh();
                }}
                style={{ display: "grid", gap: 8, maxWidth: 460 }}
              >
                <p style={{ margin: 0, fontSize: 12, color: K.muted }}>{tr("mail.smtp.help")}</p>
                {(["host", "username", "address"] as const).map((name) => (
                  <label key={name} style={{ display: "grid", gap: 2, fontSize: 12.5 }}>
                    {tr(`mail.smtp.${name}`)}
                    <input name={name} required style={field} autoComplete="off" />
                  </label>
                ))}
                <label style={{ display: "grid", gap: 2, fontSize: 12.5 }}>
                  {tr("mail.smtp.password")}
                  <input name="password" type="password" required style={field} autoComplete="new-password" />
                </label>
                <label style={{ display: "grid", gap: 2, fontSize: 12.5 }}>
                  {tr("mail.smtp.port")}
                  <select name="port" defaultValue={587} style={field}>
                    {SMTP_PORTS.map((port) => (
                      <option key={port} value={port}>
                        {port}
                      </option>
                    ))}
                  </select>
                </label>
                <label style={{ display: "grid", gap: 2, fontSize: 12.5 }}>
                  {tr("mail.smtp.security")}
                  <select name="security" defaultValue="starttls" style={field}>
                    <option value="starttls">{tr("mail.smtp.starttls")}</option>
                    <option value="tls">{tr("mail.smtp.tls")}</option>
                  </select>
                </label>
                <SectionResult message={smtpRefusal(message)} />
                <div>
                  <Button type="submit" size="sm" variant="primary" disabled={!hydrated || busy}>
                    {tr("mail.save")}
                  </Button>
                </div>
              </form>
            )}
          </div>
        )}
      </Panel>
    );
  }

  const own = view.mailboxes.find((m) => m.scope === "own");
  const agency = view.mailboxes.find((m) => m.scope === "agency");
  return (
    <div style={{ display: "grid", gap: 14 }} data-testid="mailbox-settings">
      {message && !message.smtp && (
        <p role="status" style={{ margin: 0, fontSize: 13, color: message.ok ? K.ink : K.danger }} data-testid="mailbox-message">
          {message.text}
        </p>
      )}
      <p style={{ margin: 0, fontSize: 12.5, color: K.muted }} data-testid="mailbox-billing">
        {tr("mail.billing")}
      </p>
      {card("own", own)}
      {card("agency", agency)}
      <Panel title={tr("mail.forward.title")} testId="mailbox-forward">
        {ingest === null ? (
          <LoadError bare what={tr("loadError.forward")} onRetry={() => router.refresh()} testId="mailbox-forward-error" />
        ) : ingest.address ? (
          <div style={{ display: "grid", gap: 8, fontSize: 13 }}>
            <p style={{ margin: 0, color: K.muted }}>{tr("mail.forward.help")}</p>
            <code style={{ fontSize: 13.5, overflowWrap: "anywhere" }} data-testid="mailbox-forward-address">
              {ingest.address}
            </code>
            <p style={{ margin: 0 }}>
              <strong>{tr("mail.forward.code")}:</strong>{" "}
              <span data-testid="mailbox-forward-code">{ingest.forwarding_code ?? tr("mail.forward.noCode")}</span>
            </p>
            <p style={{ margin: 0, color: K.muted, fontSize: 12.5 }}>{tr("mail.forward.m365")}</p>
          </div>
        ) : (
          <p style={{ margin: 0, fontSize: 13, color: K.muted }}>{tr("mail.forward.notConfigured")}</p>
        )}
      </Panel>
      <MailImport lang={lang} />
      <Panel title={tr("mail.senders.title")} testId="mailbox-senders">
        <p style={{ margin: "0 0 8px", fontSize: 12.5, color: K.muted }}>{tr("mail.senders.help")}</p>
        {/* AA-1008 (S6f): one line a sending path (what, to whom, through which mailbox): a list, not a table. */}
        {senders === null ? (
          <LoadError bare what={tr("loadError.senders")} onRetry={() => router.refresh()} testId="mailbox-senders-error" />
        ) : (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 2, fontSize: 13 }}>
          {senders.map((s) => (
            <li
              key={s.path}
              data-testid={`sender-${s.path}`}
              style={{ display: "flex", flexWrap: "wrap", gap: "0 12px", padding: "4px 0", minWidth: 0 }}
            >
              <span>{senderLabel(lang, "path", s.path)}</span>
              <span style={{ color: K.muted }}>{senderLabel(lang, "to", s.recipient)}</span>
              <span>{senderLabel(lang, "via", s.via)}</span>
            </li>
          ))}
        </ul>
        )}
      </Panel>
      {dialog}
    </div>
  );
}
