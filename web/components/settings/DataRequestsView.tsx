"use client";
// web/components/settings/DataRequestsView.tsx — Settings > Data and privacy > Requests, owner only (AA-967, card CRM-35,
// Module 18; its own page since AA-1336, before: DataPortabilityView.tsx): the agency's log of data requests from its
// clients: log a request, export one client's data, check then erase a client with the receipt, extend, close with an
// outcome. The API decides who may. The "plan ended" page shows the same panel, without `exportsHref`: the exports are on
// that page itself.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge, Button, DateField, Field, Input, K, Select, SPACE, TYPE } from "@/app/_kit";
import { FoldToggle } from "@/components/FoldToggle";
import { Panel } from "@/components/PageTitle";
import { type PortabilitySend, SendError, usePortabilitySend } from "@/components/settings/DataSend";
import { useUnsaved } from "@/components/settings/UnsavedGuard";
import { formatDate, type DateLocale } from "@/lib/dates";
import { fold } from "@/lib/fold";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import {
  addDays,
  erasureLines,
  isOpenRequest,
  outcomesFor,
  statusTone,
  type DataRequest,
  type ErasureAnswer,
  type RequestsView,
} from "@/lib/portability";

const row: React.CSSProperties = { display: "flex", gap: SPACE.sm, alignItems: "center", flexWrap: "wrap", fontSize: TYPE.small };
const muted: React.CSSProperties = { color: K.muted, fontSize: TYPE.small };
const item: React.CSSProperties = { display: "grid", gap: SPACE.sm, padding: `${SPACE.sm} 0`, borderTop: `1px solid ${K.line}` };

export function DataRequestsView({ view, lang, locale, exportsHref }: { view: RequestsView; lang: Lang; locale: DateLocale; exportsHref?: string }) {
  const router = useRouter();
  const { send, busy, error } = usePortabilitySend(lang);
  const onDone = () => router.refresh();
  const tr = (key: string) => t(lang, key as MessageKey);
  const [kind, setKind] = useState(view.kinds[0] ?? "access");
  const [channel, setChannel] = useState(view.channels[0] ?? "email");
  const [received, setReceived] = useState(view.today);
  const [due, setDue] = useState(addDays(view.today, view.default_due_days));
  const [client, setClient] = useState("");
  const { markSaved } = useUnsaved({ kind, channel, received, due, client });
  const [all, setAll] = useState(false); // AA-1129 (S283 row 14): the first rows, then "Show all n"

  return (
    <Panel title={t(lang, "data.req.title")} testId="data-requests">
      <SendError text={error} />
      <p style={{ ...muted, margin: `0 0 ${SPACE.sm}` }}>{t(lang, "data.req.help")}</p>
      {view.requests.length === 0 ? (
        <p style={{ ...muted, margin: `0 0 ${SPACE.sm}` }}>{t(lang, "data.req.none")}</p>
      ) : (
        <div style={{ margin: `0 0 ${SPACE.sm}` }}>
          <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
            {fold(view.requests, all).shown.map((r) => (
              <RequestItem key={r.data_request_id} r={r} view={view} lang={lang} locale={locale} busy={busy} send={send} onDone={onDone} exportsHref={exportsHref} />
            ))}
          </ul>
          <FoldToggle total={view.requests.length} open={all} onToggle={() => setAll(!all)} lang={lang} testId="data-requests-fold" />
        </div>
      )}
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const ok = await send("POST", "data/requests", {
            kind,
            channel,
            received_on: received,
            due_on: due || null,
            traveler_id: client.trim() || null,
          });
          if (ok) {
            setClient("");
            markSaved({ kind, channel, received, due, client: "" });
            onDone();
          }
        }}
        style={{ display: "flex", gap: SPACE.sm, flexWrap: "wrap", alignItems: "flex-end" }}
      >
        <Field label={t(lang, "data.req.kind")}>
          <Select value={kind} onChange={(e) => setKind(e.target.value)} options={view.kinds.map((k) => ({ value: k, label: tr(`data.req.kind.${k}`) }))} />
        </Field>
        <Field label={t(lang, "data.req.channel")}>
          <Select
            value={channel}
            onChange={(e) => setChannel(e.target.value)}
            options={view.channels.map((c) => ({ value: c, label: tr(`data.req.channel.${c}`) }))}
          />
        </Field>
        <Field label={t(lang, "data.req.received")}>
          <DateField
            value={received}
            max={view.today}
            onChange={(v) => {
              setReceived(v);
              if (v) setDue(addDays(v, view.default_due_days));
            }}
          />
        </Field>
        <Field label={t(lang, "data.req.due")}>
          <DateField value={due} min={received} max={addDays(received, view.max_due_days)} onChange={setDue} />
        </Field>
        <Field label={t(lang, "data.req.client")}>
          <Input value={client} onChange={(e) => setClient(e.target.value)} style={{ minWidth: 280 }} autoComplete="off" />
        </Field>
        <Button type="submit" disabled={busy || !received}>
          {t(lang, "data.req.add")}
        </Button>
      </form>
    </Panel>
  );
}

/** The state of the request's last export (the API lists the newest first) and where its file is. */
function RequestExport({ r, lang, href }: { r: DataRequest; lang: Lang; href?: string }) {
  const last = r.exports[0];
  if (!last) return null;
  return (
    <div data-testid="data-request-export" role="status" style={row}>
      <span style={muted}>{t(lang, "dataHub.requests.export")}</span>
      <Badge tone={statusTone(last.status)}>{t(lang, `data.exp.status.${last.status}` as MessageKey)}</Badge>
      {href && <Link href={href}>{t(lang, "dataHub.requests.exportLink")}</Link>}
    </div>
  );
}

function RequestItem({
  r,
  view,
  lang,
  locale,
  busy,
  send,
  onDone,
  exportsHref,
}: {
  r: DataRequest;
  view: RequestsView;
  lang: Lang;
  locale: DateLocale;
  busy: boolean;
  send: PortabilitySend;
  onDone: () => void;
  exportsHref?: string;
}) {
  const tr = (key: string) => t(lang, key as MessageKey);
  const closing = (["done", "refused", "withdrawn"] as const).flatMap((s) => outcomesFor(view, s).map((o) => ({ value: `${s}:${o}`, label: `${tr(`data.req.status.${s}`)} · ${tr(`data.req.outcome.${o}`)}` })));
  const [close, setClose] = useState(closing[0]?.value ?? "");
  const [extendTo, setExtendTo] = useState(r.max_due_on);
  const [preview, setPreview] = useState<ErasureAnswer | null>(null);
  const [erased, setErased] = useState<ErasureAnswer | null>(null);
  const open = isOpenRequest(r);
  const canExport = open && r.traveler_id && (r.kind === "access" || r.kind === "portability");
  const canErase = open && r.traveler_id && r.kind === "erasure";

  return (
    <li data-testid="data-request" style={item}>
      <div style={row}>
        <Badge tone={statusTone(r.status, r.overdue)}>{r.overdue ? t(lang, "data.req.overdue") : tr(`data.req.status.${r.status}`)}</Badge>
        <span style={{ color: K.ink }}>{tr(`data.req.kind.${r.kind}`)}</span>
        <span style={muted}>{tr(`data.req.channel.${r.channel}`)}</span>
        <span style={muted}>
          {formatDate(r.received_on, locale, { year: true })} → {formatDate(r.due_on, locale, { year: true })}
        </span>
        {r.traveler_id && (
          <a href={`/clients/${r.traveler_id}`} style={{ fontSize: TYPE.caption }}>
            <code>{r.traveler_id.slice(0, 8)}</code>
          </a>
        )}
        {r.outcome && <span style={muted}>{tr(`data.req.outcome.${r.outcome}`)}</span>}
      </div>
      <RequestExport r={r} lang={lang} href={exportsHref} />
      {open && (
        <div style={row}>
          {canExport && (
            <Button
              size="sm"
              disabled={busy}
              onClick={async () =>
                (await send("POST", "data/exports", { scope: "traveler", traveler_id: r.traveler_id, data_request_id: r.data_request_id })) && onDone()
              }
            >
              {t(lang, "data.req.exportClient")}
            </Button>
          )}
          {canErase && !preview && (
            <Button size="sm" disabled={busy} onClick={async () => setPreview(await send<ErasureAnswer>("POST", `travelers/${r.traveler_id}/erasure`, { dry_run: true }))}>
              {t(lang, "data.req.checkErase")}
            </Button>
          )}
          <DateField size="sm" value={extendTo} min={r.due_on} max={r.max_due_on} onChange={setExtendTo} aria-label={t(lang, "data.req.extend")} />
          <Button size="sm" variant="ghost" disabled={busy || extendTo <= r.due_on} onClick={async () => (await send("POST", `data/requests/${r.data_request_id}/extend`, { due_on: extendTo })) && onDone()}>
            {t(lang, "data.req.extend")}
          </Button>
          <Select size="sm" value={close} onChange={(e) => setClose(e.target.value)} options={closing} aria-label={t(lang, "data.req.close")} />
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || !close}
            onClick={async () => {
              const [status, outcome] = close.split(":");
              if (await send("POST", `data/requests/${r.data_request_id}/close`, { status, outcome })) onDone();
            }}
          >
            {t(lang, "data.req.close")}
          </Button>
        </div>
      )}
      {preview && !erased && (
        <div data-testid="data-erasure-preview" style={{ display: "grid", gap: SPACE.sm, maxWidth: 640 }}>
          {erasureLines(preview, lang).map((line) => (
            <span key={line} style={{ fontSize: TYPE.small }}>
              {line}
            </span>
          ))}
          <div style={row}>
            <Button
              size="sm"
              variant="danger"
              disabled={busy}
              onClick={async () => {
                const done = await send<ErasureAnswer>("POST", `travelers/${r.traveler_id}/erasure`, {
                  dry_run: false,
                  data_request_id: r.data_request_id,
                });
                if (done) setErased(done);
              }}
            >
              {t(lang, "data.era.confirm")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPreview(null)}>
              {t(lang, "data.off.cancel")}
            </Button>
          </div>
        </div>
      )}
      {erased && (
        <p data-testid="data-erasure-done" style={{ margin: 0, fontSize: TYPE.small }}>
          {fmt(t(lang, "data.era.done"), {
            id: (erased.request_id ?? "").slice(0, 8),
            date: formatDate(erased.backup_purge_by ?? null, locale, { year: true }),
          })}
        </p>
      )}
    </li>
  );
}
