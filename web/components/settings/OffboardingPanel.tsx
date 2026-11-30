"use client";
// web/components/settings/OffboardingPanel.tsx — leaving AA Partner (AA-942, card CRM-14): the owner requests the
// agency's export and erasure, downloads the export, types the agency id to erase, or cancels; an export or deletion
// request AA raised shows with Confirm / Decline (AA-941, crm-011). Taken out of DataLifecycleView (Settings > Data and
// privacy) in S299 so the "plan ended" page (app/plan-ended, AA-1189 D6) shows the same panel: every route it calls
// (/lifecycle/offboarding*) stays open after the CRM plan ended, while GET /lifecycle does not, so the page passes the
// values from GET /lifecycle/offboarding. Writes go through the BFF allow-list (lib/bff.ts).
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, K } from "@/app/_kit";
import { Panel } from "@/components/PageTitle";
import { bffDownload, bffSend } from "@/lib/bffClient";
import { formatDate, type DateLocale } from "@/lib/dates";
import { fmt, t, type Lang } from "@/lib/i18n";
import { aaRequestKey, confirmsErase, deletionReport, offboardingStep, totalCount, type Offboarding } from "@/lib/lifecycle";

const field: React.CSSProperties = {
  font: "inherit",
  fontSize: 13,
  padding: "7px 9px",
  borderRadius: 8,
  border: `1px solid ${K.line2}`,
  background: K.card,
  color: K.ink,
  boxSizing: "border-box",
};

/** GET /crm/v1/lifecycle/offboarding (owner only): the latest request and the values the panel words its steps with. */
export interface OffboardingAnswer {
  offboarding: Offboarding | null;
  backup_purge_days?: number;
  offboarding_cool_off_hours?: number;
  deletion_dry_run?: boolean;
}

export function OffboardingPanel({
  offboarding: off,
  backupPurgeDays,
  coolOffHours,
  tenantId,
  lang,
  locale,
}: {
  offboarding: Offboarding | null;
  backupPurgeDays: number;
  coolOffHours: number;
  tenantId: string;
  lang: Lang;
  locale: DateLocale;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState("");
  const step = offboardingStep(off);

  async function send(method: "POST", path: string, body?: unknown) {
    setError(null);
    setBusy(true);
    const res = await bffSend(method, path, body);
    setBusy(false);
    if (!res.ok) setError(res.detail === "deletion_dry_run" ? t(lang, "data.dryRun") : t(lang, "data.error"));
    else router.refresh();
    return res.ok;
  }

  async function download(requestId: string) {
    setError(null);
    const res = await bffDownload(`lifecycle/offboarding/${requestId}/export`, { filename: `agency-export-${requestId}.jsonl` });
    if (res.ok) router.refresh();
    else if (!res.redirecting) setError(t(lang, "data.error"));
  }

  return (
    <Panel title={t(lang, "data.off")} testId="data-offboarding">
      <p style={{ margin: "0 0 10px", fontSize: 13, color: K.muted }}>{fmt(t(lang, "data.off.help"), { n: backupPurgeDays })}</p>
      {error && (
        <p role="alert" style={{ margin: "0 0 10px", fontSize: 13, color: K.danger }}>
          {error}
        </p>
      )}
      {off && !["request", "done", "aa_request", "export_ready"].includes(step) && off.purpose !== "export_only" && (
        <div style={{ margin: "0 0 10px", display: "grid", gap: 4 }}>
          <p style={{ margin: 0, fontSize: 13 }}>{fmt(t(lang, "data.off.counts"), { n: totalCount(off.dry_run_counts) })}</p>
          {deletionReport(off.dry_run_counts).length > 0 && (
            <details data-testid="data-offboarding-report" style={{ fontSize: 13 }}>
              <summary style={{ cursor: "pointer", color: K.muted }}>{t(lang, "data.off.report")}</summary>
              <ul style={{ margin: "6px 0 0", paddingLeft: 18, color: K.muted }}>
                {deletionReport(off.dry_run_counts).map((r) => (
                  <li key={r.table}>
                    <code style={{ fontSize: 12 }}>{r.table}</code> · {r.n}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
      {step === "aa_request" && off && (
        <div data-testid="data-aa-request" style={{ display: "grid", gap: 8 }}>
          <strong style={{ fontSize: 14, color: K.ink }}>{t(lang, aaRequestKey(off))}</strong>
          <span style={{ fontSize: 13, color: K.muted }}>{t(lang, "data.aa.help")}</span>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Button
              variant={off.purpose === "export_only" ? "primary" : "danger"}
              disabled={busy}
              onClick={() => send("POST", `lifecycle/offboarding/${off.request_id}/accept`, { export_waived: false })}
            >
              {t(lang, "data.aa.confirm")}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => send("POST", `lifecycle/offboarding/${off.request_id}/cancel`)}>
              {t(lang, "data.aa.decline")}
            </Button>
          </div>
        </div>
      )}
      {step === "export_ready" && off && (
        <div style={{ display: "grid", gap: 8 }}>
          <span style={{ fontSize: 13 }}>{t(lang, "data.aa.exportReady")}</span>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            {off.export_ready && <Button onClick={() => download(off.request_id)}>{t(lang, "data.off.download")}</Button>}
            {off.export_expires_at && (
              <span style={{ fontSize: 13, color: K.muted }}>
                {fmt(t(lang, "data.off.expires"), { date: formatDate(off.export_expires_at, locale, { year: true }) })}
              </span>
            )}
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => send("POST", `lifecycle/offboarding/${off.request_id}/cancel`)}>
              {t(lang, "data.aa.close")}
            </Button>
          </div>
        </div>
      )}
      {step === "request" && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Button disabled={busy} onClick={() => send("POST", "lifecycle/offboarding", { export_waived: false })}>
            {t(lang, "data.off.request")}
          </Button>
          <Button variant="ghost" disabled={busy} onClick={() => send("POST", "lifecycle/offboarding", { export_waived: true })}>
            {t(lang, "data.off.requestWaive")}
          </Button>
        </div>
      )}
      {step === "wait_export" && off && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <span style={{ fontSize: 13 }}>{t(lang, "data.off.waiting")}</span>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => send("POST", `lifecycle/offboarding/${off.request_id}/cancel`)}>
            {t(lang, "data.off.cancel")}
          </Button>
        </div>
      )}
      {step === "confirm" && off && (
        <div style={{ display: "grid", gap: 10 }}>
          {off.export_ready && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <Button onClick={() => download(off.request_id)}>{t(lang, "data.off.download")}</Button>
              {off.export_expires_at && (
                <span style={{ fontSize: 13, color: K.muted }}>
                  {fmt(t(lang, "data.off.expires"), { date: formatDate(off.export_expires_at, locale, { year: true }) })}
                </span>
              )}
            </div>
          )}
          {coolOffHours > 0 && (
            <p style={{ margin: 0, fontSize: 13, color: K.muted }}>{fmt(t(lang, "data.off.coolOff"), { n: coolOffHours })}</p>
          )}
          <label style={{ display: "grid", gap: 4, fontSize: 13, maxWidth: 520 }}>
            {fmt(t(lang, "data.off.confirmLabel"), { id: tenantId })}
            <input value={typed} onChange={(e) => setTyped(e.target.value)} style={field} data-testid="data-erase-confirm" autoComplete="off" />
          </label>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Button
              variant="danger"
              disabled={busy || !confirmsErase(typed, tenantId)}
              onClick={() => send("POST", `lifecycle/offboarding/${off.request_id}/erase`, { confirm_tenant_id: tenantId })}
            >
              {t(lang, "data.off.erase")}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => send("POST", `lifecycle/offboarding/${off.request_id}/cancel`)}>
              {t(lang, "data.off.cancel")}
            </Button>
          </div>
        </div>
      )}
      {step === "scheduled" && off && (
        <div data-testid="data-offboarding-scheduled" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <span style={{ fontSize: 13, color: K.amber }}>
            {fmt(t(lang, "data.off.scheduled"), { date: formatDate(off.erase_not_before ?? null, locale, { year: true }) })}
          </span>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => send("POST", `lifecycle/offboarding/${off.request_id}/cancel`)}>
            {t(lang, "data.off.cancel")}
          </Button>
        </div>
      )}
      {step === "running" && off && <p style={{ margin: 0, fontSize: 13 }}>{t(lang, "data.off.running")}</p>}
      {step === "failed" && off && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <span style={{ fontSize: 13, color: K.danger }} data-testid="data-offboarding-failed">
            {fmt(t(lang, "data.off.failed"), { code: off.failure_class ?? "error" })}
          </span>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => send("POST", `lifecycle/offboarding/${off.request_id}/cancel`)}>
            {t(lang, "data.off.cancel")}
          </Button>
        </div>
      )}
      {step === "done" && off && (
        <p style={{ margin: 0, fontSize: 13 }}>
          {fmt(t(lang, "data.off.done"), {
            date: formatDate(off.executed_at, locale, { year: true }),
            purge: formatDate(off.backup_purge_by, locale, { year: true }),
          })}
          {off.verified_at && ` ${t(lang, "data.off.verified")}`}
        </p>
      )}
    </Panel>
  );
}
