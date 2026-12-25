"use client";
// web/components/settings/ScheduleTemplateForm.tsx — Settings > Invoices and payment schedule, "Payment schedule template" (AA-1067,
// crm-050): the lines a new proposal starts with: the deposit (a share at acceptance), instalments (a share N days
// before departure) and the balance (the rest N days before). Agents change them on each proposal before publishing.
// "Use the Adventure Asia default" fills in the default lines (30 % now, 40 % at T-60, the rest at T-30); the one Save then
// clears the template, so the agency keeps following the default (AA-1335; the button used to save at once). Owner only.
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Field, Input, K, SPACE, TYPE, useHydrated } from "@/app/_kit";
import { SettingsSection, type SectionMessage } from "@/components/settings/SettingsSection";
import { useUnsaved } from "@/components/settings/UnsavedGuard";
import { bffSend } from "@/lib/bffClient";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import { paymentsErrorKey, templateBody, templateLineText, templateRows, type ScheduleKind, type ScheduleSettings } from "@/lib/retailPayments";

type Row = { kind: ScheduleKind; percent: string; days: string };

export function ScheduleTemplateForm({ view, lang }: { view: ScheduleSettings; lang: Lang }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const tr = (key: string) => t(lang, key as MessageKey);
  const [rows, setRowsState] = useState<Row[]>(() => templateRows(view.template));
  // The lines are the AA default, untouched: Save clears the template instead of storing a copy of it.
  const [asDefault, setAsDefault] = useState(view.is_default);
  const { markSaved } = useUnsaved({ rows, asDefault });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<SectionMessage>(null);
  const hasBalance = rows.some((r) => r.kind === "balance");

  function setRows(next: Row[]) {
    setRowsState(next);
    setAsDefault(false);
  }

  function pickDefault() {
    setRowsState(templateRows(view.aa_default));
    setAsDefault(true);
    setMessage({ tone: "success", text: tr("schedule.settings.defaultPicked") });
  }

  function set(i: number, patch: Partial<Row>) {
    setRows(rows.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  }

  function addInstalment() {
    const at = rows.findIndex((r) => r.kind === "balance");
    const line: Row = { kind: "instalment", percent: "10", days: "45" };
    setRows(at < 0 ? [...rows, line] : [...rows.slice(0, at), line, ...rows.slice(at)]);
  }

  async function save() {
    const template = asDefault ? null : templateBody(rows);
    if (!asDefault && !template) {
      setMessage({ tone: "danger", text: tr("schedule.invalid") });
      return;
    }
    setBusy(true);
    setMessage(null);
    const res = await bffSend<ScheduleSettings>("PUT", "settings/payment-schedule", { template });
    setBusy(false);
    if (!res.ok) {
      const key = paymentsErrorKey(res.detail);
      setMessage({ tone: "danger", text: key ? tr(key) : tr("schedule.invalid") });
      return;
    }
    const saved = { rows: templateRows(res.data.template), asDefault: res.data.is_default };
    setRowsState(saved.rows);
    setAsDefault(saved.asDefault);
    markSaved(saved);
    setMessage({ tone: "success", text: tr("schedule.settings.saved") });
    router.refresh();
  }

  return (
    <SettingsSection
      title={tr("schedule.settings.title")}
      help={tr("schedule.settings.hint")}
      testId="schedule-template"
      saveLabel={tr("schedule.settings.save")}
      busy={busy}
      message={message}
      onSave={save}
      footer={
        <ul style={{ margin: 0, paddingLeft: SPACE.lg, fontSize: TYPE.caption, color: K.muted }}>
          {view.aa_default.map((l) => (
            <li key={`${l.kind}-${l.due.days ?? 0}`}>{templateLineText(l, tr)}</li>
          ))}
        </ul>
      }
    >
      {view.is_default && (
        <p style={{ margin: 0, fontSize: TYPE.small }} data-testid="schedule-template-default">
          {tr("schedule.settings.isDefault")}
        </p>
      )}
      {rows.map((r, i) => {
        const n = rows.slice(0, i + 1).filter((x) => x.kind === "instalment").length;
        const label = r.kind === "instalment" ? fmt(tr("schedule.kind.instalment"), { n }) : tr(`schedule.kind.${r.kind}`);
        return (
          <div key={`${r.kind}-${i}`} data-testid="schedule-template-line" data-kind={r.kind} style={{ display: "flex", gap: 8, alignItems: "end", flexWrap: "wrap" }}>
            <span style={{ fontSize: 13, minWidth: 110 }}>{label}</span>
            {r.kind !== "balance" && (
              <Field label={tr("schedule.percent")}>
                <Input size="sm" inputMode="decimal" value={r.percent} onChange={(e) => set(i, { percent: e.target.value })} style={{ width: 90 }} />
              </Field>
            )}
            {r.kind === "deposit" ? (
              <span style={{ fontSize: 12.5, color: K.muted }}>{tr("schedule.atAccept")}</span>
            ) : (
              <Field label={tr("schedule.settings.days")}>
                <Input size="sm" inputMode="numeric" value={r.days} onChange={(e) => set(i, { days: e.target.value })} style={{ width: 90 }} />
              </Field>
            )}
            {r.kind !== "deposit" && (
              <Button type="button" size="sm" variant="ghost" onClick={() => setRows(rows.filter((_, n) => n !== i))}>
                {tr("schedule.remove")}
              </Button>
            )}
          </div>
        );
      })}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <Button type="button" size="sm" variant="secondary" onClick={addInstalment} disabled={rows.filter((r) => r.kind === "instalment").length >= 10}>
          {tr("schedule.add")}
        </Button>
        {!hasBalance && (
          <Button type="button" size="sm" variant="secondary" onClick={() => setRows([...rows, { kind: "balance", percent: "", days: "30" }])}>
            {tr("schedule.settings.addBalance")}
          </Button>
        )}
        <Button type="button" size="sm" variant="ghost" disabled={!hydrated || busy || asDefault} onClick={pickDefault} testId="schedule-template-use-default">
          {tr("schedule.settings.useDefault")}
        </Button>
      </div>
    </SettingsSection>
  );
}
