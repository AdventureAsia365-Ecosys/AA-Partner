"use client";
// web/components/mail/MailboxSettings.tsx — Settings > Mailbox (AA-945; errata S247 §2 "Mailbox" connection): the
// member's own mailbox and (owner) the agency's: Gmail / Microsoft 365 by OAuth, SMTP with an app password; health,
// Test, Disconnect, who pays; the forward-in address with the Gmail forwarding code and the Microsoft 365 BCC help;
// the sender table. After the provider's consent, /connect/mail/callback brings code + state back here and this
// view posts them to the API (same-origin BFF write). S252: the mail history import section (MailImport.tsx).
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button, Field, Input, K, LoadError, Select, SettingsSection, SPACE, useHydrated, useKitForm } from "@/app/_kit";
import { MailImport } from "@/components/mail/MailImport";
import { useConfirm } from "@/components/useConfirm";
import { bffSend } from "@/lib/bffClient";
import { formatDate, type DateLocale } from "@/lib/dates";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import {
  mailErrorKey,
  senderLabel,
  SMTP_PORTS,
  smtpErrorField,
  type IngestAddress,
  type Mailbox,
  type MailboxView,
  type SenderRow,
} from "@/lib/mail";
import type { Role } from "@/lib/nav";

type Scope = "own" | "agency";

type Message = { ok: boolean; text: string };

const SMTP_START = { host: "", username: "", address: "", password: "", port: "587", security: "starttls" };
type SmtpValues = typeof SMTP_START;

/** The SMTP server's settings, under the mailbox they connect. AA-1238: saved by the page's one Save; the API signs in once
 *  before it stores them, and a refusal of one field shows at that field (lib/mail.ts smtpErrorField). */
function SmtpSection({ scope, title, tr, save }: {
  scope: Scope;
  title: string;
  tr: (key: string) => string;
  /** null when saved, else the API's refusal. */
  save: (body: Record<string, unknown>) => Promise<string | null>;
}) {
  const need = (ok: boolean, key: string) => (ok ? undefined : tr(`mail.error.${key}`));
  const form = useKitForm<SmtpValues>({
    initial: SMTP_START,
    validate: (v) => ({
      host: need(v.host.trim() !== "", "smtp_invalid_host"),
      username: need(v.username !== "", "smtp_missing_username"),
      address: need(v.address.trim() !== "", "smtp_missing_address"),
      password: need(v.password !== "", "smtp_missing_password"),
    }),
    onSubmit: async (v) => {
      const refusal = await save({
        scope, host: v.host.trim(), port: Number(v.port), security: v.security, username: v.username, password: v.password,
        address: v.address.trim(),
      });
      if (refusal === null) return { ok: true };
      const at = smtpErrorField(refusal);
      const text = tr(mailErrorKey(refusal));
      return at ? { ok: false, errors: { [at]: text } } : { ok: false, message: text };
    },
  });
  return (
    <SettingsSection title={title} description={tr("mail.smtp.help")} form={form} testId={`mailbox-${scope}-smtp`}>
      {(["host", "username", "address"] as const).map((name) => (
        <Field key={name} label={tr(`mail.smtp.${name}`)} required error={form.errors[name]}>
          <Input {...form.field(name)} autoComplete="off" />
        </Field>
      ))}
      <Field label={tr("mail.smtp.password")} required error={form.errors.password}>
        <Input {...form.field("password")} type="password" autoComplete="new-password" />
      </Field>
      <Field label={tr("mail.smtp.port")} error={form.errors.port}>
        <Select {...form.field("port")} options={SMTP_PORTS.map((port) => ({ value: String(port), label: port }))} />
      </Field>
      <Field label={tr("mail.smtp.security")} error={form.errors.security}>
        <Select
          {...form.field("security")}
          options={[{ value: "starttls", label: tr("mail.smtp.starttls") }, { value: "tls", label: tr("mail.smtp.tls") }]}
        />
      </Field>
    </SettingsSection>
  );
}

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

  async function saveSmtp(body: Record<string, unknown>): Promise<string | null> {
    setBusy(true);
    setMessage(null);
    const res = await bffSend("PUT", "mailbox/smtp", body);
    setBusy(false);
    if (!res.ok) return res.detail; // AA-1335: said beside its own fields, not above the page
    setMessage({ ok: true, text: tr("mail.connected") });
    setSmtpFor(null);
    router.refresh();
    return null;
  }

  function smtp(scope: Scope) {
    if (smtpFor !== scope) return null;
    const title = `${tr("mail.connectSmtp")}: ${tr(scope === "own" ? "mail.own" : "mail.agency")}`;
    return <SmtpSection key={scope} scope={scope} title={title} tr={tr} save={saveSmtp} />;
  }

  function card(scope: Scope, box: Mailbox | undefined) {
    const allowed = scope === "own" || role === "owner";
    return (
      <SettingsSection title={tr(scope === "own" ? "mail.own" : "mail.agency")} testId={`mailbox-${scope}`}>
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
              <Button size="sm" disabled={!hydrated || busy} aria-expanded={smtpFor === scope} onClick={() => setSmtpFor(smtpFor === scope ? null : scope)}>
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
          </div>
        )}
      </SettingsSection>
    );
  }

  const own = view.mailboxes.find((m) => m.scope === "own");
  const agency = view.mailboxes.find((m) => m.scope === "agency");
  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: SPACE.md }} data-testid="mailbox-settings">
      {message && (
        <p role="status" style={{ margin: 0, fontSize: 13, color: message.ok ? K.ink : K.danger }} data-testid="mailbox-message">
          {message.text}
        </p>
      )}
      <p style={{ margin: 0, fontSize: 12.5, color: K.muted }} data-testid="mailbox-billing">
        {tr("mail.billing")}
      </p>
      {card("own", own)}
      {smtp("own")}
      {card("agency", agency)}
      {smtp("agency")}
      <SettingsSection title={tr("mail.forward.title")} testId="mailbox-forward">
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
      </SettingsSection>
      <MailImport lang={lang} />
      <SettingsSection title={tr("mail.senders.title")} testId="mailbox-senders">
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
      </SettingsSection>
      {dialog}
    </div>
  );
}
