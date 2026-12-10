"use client";
// web/components/settings/OffboardingPanel.tsx — leaving AA Partner (AA-942, card CRM-14): the owner requests the
// agency's export and erasure, downloads the export, types the agency id to erase, or cancels; an export or deletion
// request AA raised shows with Confirm / Decline (AA-941, crm-011). Taken out of DataLifecycleView (Settings > Data and
// privacy) in S299 so the "plan ended" page (app/plan-ended, AA-1189 D6) shows the same panel: every route it calls
// (/lifecycle/offboarding*) stays open after the CRM plan ended, while GET /lifecycle does not, so the page passes the
// values from GET /lifecycle/offboarding. Writes go through the BFF allow-list (lib/bff.ts).
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, K, SPACE, TYPE } from "@/app/_kit";
import { Panel } from "@/components/PageTitle";
import { bffDownload, bffSend } from "@/lib/bffClient";
import { formatDate, type DateLocale } from "@/lib/dates";
import { fmt, t, type Lang } from "@/lib/i18n";
import {
  aaRequestKey,
  confirmsErase,
  deletionReport,
  accountingYears,
  offboardingRefusal,
  offboardingStep,
  totalCount,
  type Offboarding,
} from "@/lib/lifecycle";

type Step = ReturnType<typeof offboardingStep>;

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
  /** AA-1398: the agency's accounting records (the export is required and theirs to keep). */
  accounting_records?: string[];
  /** AA-1398: how many years they keep it (the CRM setting crm.retention.accounting_years). */
  accounting_retention_years?: number;
}

const row: React.CSSProperties = { display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" };
const small: React.CSSProperties = { fontSize: 13 };

/** What every step gets: the request, the person's language, and the two actions (a write, the export download). */
interface StepProps {
  off: Offboarding;
  lang: Lang;
  locale: DateLocale;
  busy: boolean;
  send: (path: string, body?: unknown) => void;
  download: (requestId: string) => void;
  tenantId: string;
  coolOffHours: number;
  /** AA-1398: the years the agency keeps its accounting export (accountingYears of the API answer). */
  years: number;
}

function CancelButton({ off, lang, busy, send, label = "data.off.cancel" }: StepProps & { label?: "data.off.cancel" | "data.aa.close" | "data.aa.decline" }) {
  return (
    <Button size="sm" variant="ghost" disabled={busy} onClick={() => send(`lifecycle/offboarding/${off.request_id}/cancel`)}>
      {t(lang, label)}
    </Button>
  );
}

function ExportDownload(p: StepProps) {
  const { off, lang, locale, download } = p;
  return (
    <div style={row}>
      {off.export_ready && <Button onClick={() => download(off.request_id)}>{t(lang, "data.off.download")}</Button>}
      {off.export_expires_at && (
        <span style={{ fontSize: 13, color: K.muted }}>
          {fmt(t(lang, "data.off.expires"), { date: formatDate(off.export_expires_at, locale, { year: true }) })}
        </span>
      )}
    </div>
  );
}

/** The dry run's counts of an agency deletion still on its way (not for an export only). */
function DryRunReport({ off, lang }: { off: Offboarding; lang: Lang }) {
  const report = deletionReport(off.dry_run_counts);
  return (
    <div style={{ margin: "0 0 10px", display: "grid", gap: 4 }}>
      <p style={{ margin: 0, fontSize: 13 }}>{fmt(t(lang, "data.off.counts"), { n: totalCount(off.dry_run_counts) })}</p>
      {report.length > 0 && (
        <details data-testid="data-offboarding-report" style={{ fontSize: 13 }}>
          <summary style={{ cursor: "pointer", color: K.muted }}>{t(lang, "data.off.report")}</summary>
          <ul style={{ margin: "6px 0 0", paddingLeft: 18, color: K.muted }}>
            {report.map((r) => (
              <li key={r.table}>
                <code style={{ fontSize: 12 }}>{r.table}</code> · {r.n}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

const QUIET_STEPS: readonly Step[] = ["request", "done", "aa_request", "export_ready"];

function showsReport(off: Offboarding | null, step: Step): off is Offboarding {
  return !!off && !QUIET_STEPS.includes(step) && off.purpose !== "export_only";
}

function AaRequestStep(p: StepProps) {
  const { off, lang, busy, send } = p;
  return (
    <div data-testid="data-aa-request" style={{ display: "grid", gap: 8 }}>
      <strong style={{ fontSize: 14, color: K.ink }}>{t(lang, aaRequestKey(off))}</strong>
      <span style={{ fontSize: 13, color: K.muted }}>{t(lang, "data.aa.help")}</span>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <Button
          variant={off.purpose === "export_only" ? "primary" : "danger"}
          disabled={busy}
          onClick={() => send(`lifecycle/offboarding/${off.request_id}/accept`, { export_waived: false })}
        >
          {t(lang, "data.aa.confirm")}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => send(`lifecycle/offboarding/${off.request_id}/cancel`)}>
          {t(lang, "data.aa.decline")}
        </Button>
      </div>
    </div>
  );
}

function ExportReadyStep(p: StepProps) {
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <span style={small}>{t(p.lang, "data.aa.exportReady")}</span>
      <div style={row}>
        <ExportDownload {...p} />
        <CancelButton {...p} label="data.aa.close" />
      </div>
    </div>
  );
}

function WaitExportStep(p: StepProps) {
  return (
    <div style={row}>
      <span style={small}>{t(p.lang, "data.off.waiting")}</span>
      <CancelButton {...p} />
    </div>
  );
}

function ConfirmStep(p: StepProps) {
  const { off, lang, busy, send, tenantId, coolOffHours } = p;
  const [typed, setTyped] = useState("");
  return (
    <div style={{ display: "grid", gap: 10 }}>
      {off.export_ready && <ExportDownload {...p} />}
      {coolOffHours > 0 && <p style={{ margin: 0, fontSize: 13, color: K.muted }}>{fmt(t(lang, "data.off.coolOff"), { n: coolOffHours })}</p>}
      <label style={{ display: "grid", gap: 4, fontSize: 13, maxWidth: 520 }}>
        {fmt(t(lang, "data.off.confirmLabel"), { id: tenantId })}
        <input value={typed} onChange={(e) => setTyped(e.target.value)} style={field} data-testid="data-erase-confirm" autoComplete="off" />
      </label>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <Button
          variant="danger"
          disabled={busy || !confirmsErase(typed, tenantId)}
          onClick={() => send(`lifecycle/offboarding/${off.request_id}/erase`, { confirm_tenant_id: tenantId })}
        >
          {t(lang, "data.off.erase")}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => send(`lifecycle/offboarding/${off.request_id}/cancel`)}>
          {t(lang, "data.off.cancel")}
        </Button>
      </div>
    </div>
  );
}

function ScheduledStep(p: StepProps) {
  return (
    <div data-testid="data-offboarding-scheduled" style={row}>
      <span style={{ fontSize: 13, color: K.amber }}>
        {fmt(t(p.lang, "data.off.scheduled"), { date: formatDate(p.off.erase_not_before ?? null, p.locale, { year: true }) })}
      </span>
      <CancelButton {...p} />
    </div>
  );
}

function RunningStep({ lang }: StepProps) {
  return <p style={{ margin: 0, fontSize: 13 }}>{t(lang, "data.off.running")}</p>;
}

function FailedStep(p: StepProps) {
  return (
    <div style={row}>
      <span style={{ fontSize: 13, color: K.danger }} data-testid="data-offboarding-failed">
        {fmt(t(p.lang, "data.off.failed"), { code: p.off.failure_class ?? "error" })}
      </span>
      <CancelButton {...p} />
    </div>
  );
}

function DoneStep({ off, lang, locale, years }: StepProps) {
  const kept = off.receipt?.accounting;
  return (
    <p style={{ margin: 0, fontSize: 13 }}>
      {fmt(t(lang, "data.off.done"), {
        date: formatDate(off.executed_at, locale, { year: true }),
        purge: formatDate(off.backup_purge_by, locale, { year: true }),
      })}
      {off.verified_at && ` ${t(lang, "data.off.verified")}`}
      {kept && (
        <span data-testid="data-offboarding-accounting-kept">
          {` ${fmt(t(lang, "data.off.accountingKept"), {
            date: formatDate(kept.export_downloaded_at, locale, { year: true }),
            years: kept.years ?? years, // the years the receipt recorded at the erase
          })}`}
        </span>
      )}
    </p>
  );
}

/** The step a request is at ("request": no open request, shown by the panel itself). */
const STEPS: Record<Exclude<Step, "request">, (p: StepProps) => React.ReactNode> = {
  aa_request: AaRequestStep,
  export_ready: ExportReadyStep,
  wait_export: WaitExportStep,
  confirm: ConfirmStep,
  scheduled: ScheduledStep,
  running: RunningStep,
  failed: FailedStep,
  done: DoneStep,
};

function RequestStep({ lang, busy, send, accounting }: { lang: Lang; busy: boolean; send: StepProps["send"]; accounting: boolean }) {
  return (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
      <Button disabled={busy} onClick={() => send("lifecycle/offboarding", { export_waived: false })}>
        {t(lang, "data.off.request")}
      </Button>
      {/* AA-1398: an agency with accounting records takes the export (the API refuses a waiver too). */}
      {!accounting && (
        <Button variant="ghost" disabled={busy} onClick={() => send("lifecycle/offboarding", { export_waived: true })}>
          {t(lang, "data.off.requestWaive")}
        </Button>
      )}
    </div>
  );
}

export function OffboardingPanel({
  offboarding: off,
  backupPurgeDays,
  coolOffHours,
  tenantId,
  lang,
  locale,
  accountingRecords = [],
  accountingYears: years,
}: {
  offboarding: Offboarding | null;
  backupPurgeDays: number;
  coolOffHours: number;
  tenantId: string;
  lang: Lang;
  locale: DateLocale;
  accountingRecords?: string[];
  /** AA-1398: accountingYears of the API answer (the CRM setting crm.retention.accounting_years). */
  accountingYears: number;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const step = offboardingStep(off);

  async function send(path: string, body?: unknown) {
    setError(null);
    setBusy(true);
    const res = await bffSend("POST", path, body);
    setBusy(false);
    if (!res.ok) setError(fmt(t(lang, offboardingRefusal(res.detail)), { years: accountingYears(res.body ?? { accounting_retention_years: years }) }));
    else router.refresh();
  }

  async function download(requestId: string) {
    setError(null);
    const res = await bffDownload(`lifecycle/offboarding/${requestId}/export`, { filename: `agency-export-${requestId}.jsonl` });
    if (res.ok) router.refresh();
    else if (!res.redirecting) setError(t(lang, "data.error"));
  }

  const act = (path: string, body?: unknown) => void send(path, body);
  const fetchExport = (requestId: string) => void download(requestId);
  const Current = off && step !== "request" ? STEPS[step] : null;
  return (
    <Panel title={t(lang, "data.off")} testId="data-offboarding">
      <p style={{ margin: "0 0 10px", fontSize: 13, color: K.muted }}>{fmt(t(lang, "data.off.help"), { n: backupPurgeDays })}</p>
      {accountingRecords.length > 0 && (
        // AA-1398: the written notice (Accounting Law 88/2015 Art. 41(5)): the agency keeps its records, not AA.
        <p data-testid="data-offboarding-accounting" style={{ margin: `0 0 ${SPACE.md}`, fontSize: TYPE.small, color: K.amber }}>
          {fmt(t(lang, "data.off.accounting"), { years })}
        </p>
      )}
      {error && (
        <p role="alert" style={{ margin: "0 0 10px", fontSize: 13, color: K.danger }}>
          {error}
        </p>
      )}
      {showsReport(off, step) && <DryRunReport off={off} lang={lang} />}
      {Current && off ? (
        <Current off={off} lang={lang} locale={locale} busy={busy} send={act} download={fetchExport} tenantId={tenantId} coolOffHours={coolOffHours} years={years} />
      ) : (
        <RequestStep lang={lang} busy={busy} send={act} accounting={accountingRecords.length > 0} />
      )}
    </Panel>
  );
}
