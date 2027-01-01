"use client";
// web/components/settings/DataExportsView.tsx — Settings > Data and privacy > Exports, owner only (AA-967, card CRM-35,
// Module 18; its own page since AA-1336): a whole-agency ZIP (JSON + CSV per table, documents, manifest, SHA-256
// checksums), the progress while it builds, the download through a single-use link and the checksum to compare. The
// "plan ended" page shows the same panel.
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge, Button, K, SPACE, TYPE } from "@/app/_kit";
import { FoldToggle } from "@/components/FoldToggle";
import { Panel } from "@/components/PageTitle";
import { SendError, usePortabilitySend } from "@/components/settings/DataSend";
import { bffDownload } from "@/lib/bffClient";
import { formatDate, type DateLocale } from "@/lib/dates";
import { fold } from "@/lib/fold";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import {
  exportFileName,
  formatBytes,
  OPEN_EXPORT,
  progressPercent,
  shortDigest,
  statusTone,
  type DataExport,
  type ExportLink,
  type ExportsView,
} from "@/lib/portability";

const row: React.CSSProperties = { display: "flex", gap: SPACE.sm, alignItems: "center", flexWrap: "wrap", fontSize: TYPE.small };
const muted: React.CSSProperties = { color: K.muted, fontSize: TYPE.small };
const item: React.CSSProperties = { display: "grid", gap: SPACE.sm, padding: `${SPACE.sm} 0`, borderTop: `1px solid ${K.line}` };

export function DataExportsView({ view, lang, locale }: { view: ExportsView; lang: Lang; locale: DateLocale }) {
  const router = useRouter();
  const { send, busy, error, setError } = usePortabilitySend(lang);
  const [allExports, setAllExports] = useState(false); // AA-1129 (S283 row 14): the first rows, then "Show all n"

  async function download(e: DataExport) {
    // AA-1014: the link POST renews an expired token in the background too (its body is the JSON string "{}", safe to
    // send twice, and a 401 means the API minted nothing), so the download does not reload the page on the first 401.
    const link = await send<ExportLink>("POST", `data/exports/${e.export_id}/link`, {}, { renew: true });
    if (!link) return;
    const res = await bffDownload(link.path, { filename: exportFileName(e) });
    if (res.ok) router.refresh();
    else if (!res.redirecting) setError(t(lang, "data.error"));
  }

  const tr = (key: string) => t(lang, key as MessageKey);
  const exportsList = view.exports;
  const building = exportsList.some((e) => OPEN_EXPORT.includes(e.status));

  return (
      <Panel title={t(lang, "data.exp.title")} testId="data-exports">
      <SendError text={error} />
        <p style={{ ...muted, margin: `0 0 ${SPACE.sm}` }}>
          {fmt(t(lang, "data.exp.help"), { minutes: view.link_minutes, days: view.file_days })}
        </p>
        <div style={row}>
          <Button variant="primary" disabled={busy} onClick={async () => (await send("POST", "data/exports", { scope: "tenant" })) && router.refresh()}>
            {t(lang, "data.exp.agency")}
          </Button>
          {building && (
            <Button size="sm" variant="ghost" onClick={() => router.refresh()}>
              {t(lang, "data.exp.refresh")}
            </Button>
          )}
        </div>
        {exportsList.length === 0 ? (
          <p style={{ ...muted, margin: `${SPACE.sm} 0 0` }}>{t(lang, "data.exp.none")}</p>
        ) : (
          <>
            <ul style={{ listStyle: "none", padding: 0, margin: `${SPACE.sm} 0 0` }}>
              {fold(exportsList, allExports).shown.map((e) => (
                <li key={e.export_id} data-testid="data-export" style={item}>
                  <div style={row}>
                    <Badge tone={statusTone(e.status)}>{tr(`data.exp.status.${e.status}`)}</Badge>
                    <span style={{ color: K.ink }}>{tr(`data.exp.scope.${e.scope}`)}</span>
                    <span style={muted}>{formatDate(e.created_at, locale, { year: true })}</span>
                    {e.status === "ready" && (
                      <Button size="sm" disabled={busy} onClick={() => download(e)}>
                        {t(lang, "data.exp.download")}
                      </Button>
                    )}
                  </div>
                  {OPEN_EXPORT.includes(e.status) && (
                    <div style={{ display: "grid", gap: SPACE.xs, maxWidth: 420 }}>
                      <div
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={progressPercent(e)}
                        style={{ height: 6, borderRadius: 3, background: K.line, overflow: "hidden" }}
                      >
                        <div style={{ width: `${progressPercent(e)}%`, height: "100%", background: K.accent }} />
                      </div>
                      <span style={muted}>{fmt(t(lang, "data.exp.progress"), { done: e.progress.done, total: e.progress.total })}</span>
                    </div>
                  )}
                  {e.status === "ready" && (
                    <>
                      <span style={muted}>
                        {fmt(t(lang, "data.exp.summary"), {
                          rows: e.rows,
                          tables: e.tables,
                          docs: e.documents_included,
                          size: formatBytes(e.size_bytes),
                        })}
                      </span>
                      {e.documents_skipped > 0 && <span style={muted}>{fmt(t(lang, "data.exp.skipped"), { n: e.documents_skipped })}</span>}
                      <span style={muted} title={e.content_sha256 ?? undefined}>
                        {t(lang, "data.exp.checksum")} <code style={{ fontSize: TYPE.caption }}>{shortDigest(e.content_sha256)}…</code>
                      </span>
                      <span style={muted}>
                        {e.expires_at && fmt(t(lang, "data.exp.expires"), { date: formatDate(e.expires_at, locale, { year: true }) })}
                        {e.downloaded_at && ` · ${fmt(t(lang, "data.exp.downloaded"), { date: formatDate(e.downloaded_at, locale, { year: true }) })}`}
                      </span>
                    </>
                  )}
                  {e.status === "failed" && (
                    <span style={{ fontSize: TYPE.small, color: K.danger }}>{fmt(t(lang, "data.exp.failed"), { code: e.failure_class ?? "error" })}</span>
                  )}
                </li>
              ))}
            </ul>
            <FoldToggle total={exportsList.length} open={allExports} onToggle={() => setAllExports(!allExports)} lang={lang} testId="data-exports-fold" />
          </>
        )}
      </Panel>
  );
}
