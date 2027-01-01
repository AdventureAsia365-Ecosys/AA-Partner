"use client";
// web/components/settings/DataRulesView.tsx — Settings > Data and privacy > Rules (AA-942, card CRM-14; its own page since
// AA-1336): the retention rules for everyone; for the owner also the legal holds and the last lifecycle runs.
import { useState } from "react";
import { Badge, Button, DataTable, Input, K, Select, SPACE, TYPE } from "@/app/_kit";
import { Panel } from "@/components/PageTitle";
import { DryRunLine, SendError, useLifecycleSend } from "@/components/settings/DataSend";
import { useUnsavedFlag } from "@/components/settings/UnsavedGuard";
import { useConfirm } from "@/components/useConfirm";
import { formatDate, type DateLocale } from "@/lib/dates";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import { accountingYears, ruleWindow, totalCount, type Hold, type LifecycleView, type Rule } from "@/lib/lifecycle";

interface Props {
  view: LifecycleView;
  lang: Lang;
  locale: DateLocale;
}

export function DataRulesView({ view, lang, locale }: Props) {
  const owner = view.role === "owner";
  return (
    <div style={{ display: "grid", gap: SPACE.lg }}>
      <DryRunLine on={view.deletion_dry_run} lang={lang} />
      <RulesPanel view={view} lang={lang} />
      {owner && <HoldsPanel view={view} lang={lang} locale={locale} />}
      {owner && <RunsPanel view={view} lang={lang} locale={locale} />}
    </div>
  );
}

function RulesPanel({ view, lang }: Omit<Props, "locale">) {
  const tr = (key: string) => t(lang, key as MessageKey);
  return (
    <Panel title={t(lang, "data.rules")} testId="data-rules">
      {/* AA-1008 (S6f): the kit DataTable (no raw <table> in page code). */}
      <DataTable<Rule>
        data={view.rules}
        columns={[
          { id: "data", header: t(lang, "data.col.data"), accessorFn: (r) => tr(`data.rule.${r.code}`), cell: ({ getValue }) => <span style={{ color: K.ink }}>{String(getValue())}</span> },
          { id: "kept", header: t(lang, "data.col.kept"), enableSorting: false, cell: ({ row }) => ruleWindow(row.original, view.settings, lang) },
          { id: "how", header: t(lang, "data.col.how"), accessorFn: (r) => fmt(tr(`data.how.${r.mechanism}`), { years: accountingYears(view) }), cell: ({ getValue }) => <span style={{ color: K.muted }}>{String(getValue())}</span> },
        ]}
        tableId="crm-data-rules"
        getRowId={(r) => r.code}
        rowTestId={() => "data-rule"}
        searchable={false}
        paginate={false}
        compact
      />
    </Panel>
  );
}

function HoldsPanel({ view, lang, locale }: Props) {
  const { send, busy, error } = useLifecycleSend(lang);
  const tr = (key: string) => t(lang, key as MessageKey);
  const { confirm, dialog } = useConfirm();
  const [holdScope, setHoldScope] = useState<Hold["scope"]>("tenant");
  const [holdSubject, setHoldSubject] = useState("");
  useUnsavedFlag(holdScope !== "tenant" && holdSubject.trim() !== ""); // hidden for the whole agency
  const [holdReason, setHoldReason] = useState(view.hold_reasons[0] ?? "other");

  // AA-1218: releasing a legal hold lets the deletion rules run again on what it held; it waits for a confirm.
  async function releaseHold(h: Hold) {
    const ok = await confirm({
      title: fmt(t(lang, "data.confirm.releaseTitle"), { scope: tr(`data.hold.scope.${h.scope}`) }),
      body: t(lang, "data.confirm.releaseBody"),
      confirmLabel: t(lang, "data.hold.release"),
      destructive: true,
      testId: "data-hold-release-confirm",
    });
    if (ok !== null) await send("POST", `lifecycle/holds/${h.hold_id}/release`);
  }

  return (
    <Panel title={t(lang, "data.holds")} testId="data-holds">
      <p style={{ margin: `0 0 ${SPACE.sm}`, fontSize: TYPE.small, color: K.muted }}>{t(lang, "data.holdsHelp")}</p>
      {(view.holds ?? []).length === 0 ? (
        <p style={{ margin: `0 0 ${SPACE.sm}`, fontSize: TYPE.small }}>{t(lang, "data.hold.none")}</p>
      ) : (
        <ul style={{ listStyle: "none", padding: 0, margin: `0 0 ${SPACE.sm}`, display: "grid", gap: SPACE.sm }}>
          {(view.holds ?? []).map((h) => (
            <li key={h.hold_id} data-testid="data-hold" style={{ display: "flex", gap: SPACE.sm, alignItems: "center", flexWrap: "wrap", fontSize: TYPE.small }}>
              <Badge tone={h.status === "active" ? "warning" : "neutral"}>
                {h.status === "active" ? tr(`data.hold.scope.${h.scope}`) : t(lang, "data.hold.released")}
              </Badge>
              <span>{tr(`data.hold.reason.${h.reason_code}`)}</span>
              {h.subject_id && <code style={{ fontSize: TYPE.caption, color: K.muted }}>{h.subject_id.slice(0, 8)}</code>}
              <span style={{ color: K.muted }}>{formatDate(h.created_at, locale, { year: true })}</span>
              {h.placed_by_aa && <Badge tone="info">{t(lang, "data.hold.byAa")}</Badge>}
              {h.status === "active" && !h.placed_by_aa && (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void releaseHold(h)}>
                  {t(lang, "data.hold.release")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const ok = await send("POST", "lifecycle/holds", {
            scope: holdScope,
            subject_id: holdScope === "tenant" ? null : holdSubject.trim(),
            reason_code: holdReason,
          });
          if (ok) setHoldSubject("");
        }}
        style={{ display: "flex", gap: SPACE.sm, flexWrap: "wrap", alignItems: "flex-end" }}
      >
        <Select value={holdScope} onChange={(e) => setHoldScope(e.target.value as Hold["scope"])} aria-label={t(lang, "data.hold.scopeLabel")}>
          {(["tenant", "trip", "traveler"] as const).map((s) => (
            <option key={s} value={s}>
              {tr(`data.hold.scope.${s}`)}
            </option>
          ))}
        </Select>
        {holdScope !== "tenant" && (
          <Input value={holdSubject} onChange={(e) => setHoldSubject(e.target.value)} placeholder={t(lang, "data.hold.subject")} style={{ minWidth: 280 }} />
        )}
        <Select value={holdReason} onChange={(e) => setHoldReason(e.target.value)} aria-label={t(lang, "data.hold.reasonLabel")}>
          {view.hold_reasons.map((r) => (
            <option key={r} value={r}>
              {tr(`data.hold.reason.${r}`)}
            </option>
          ))}
        </Select>
        <Button type="submit" disabled={busy || (holdScope !== "tenant" && !holdSubject.trim())}>
          {t(lang, "data.hold.add")}
        </Button>
      </form>
      <SendError text={error} />
      {dialog}
    </Panel>
  );
}

function RunsPanel({ view, lang, locale }: Props) {
  return (
    <Panel title={t(lang, "data.runs")} testId="data-runs">
      {(view.runs ?? []).length === 0 ? (
        <p style={{ margin: 0, fontSize: TYPE.small, color: K.muted }}>{t(lang, "data.runs.none")}</p>
      ) : (
        <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: SPACE.xs, fontSize: TYPE.small }}>
          {(view.runs ?? []).map((r) => (
            <li key={r.at}>
              {formatDate(r.at, locale, { year: true })} · {r.dry_run ? t(lang, "data.runs.dry") : t(lang, "data.runs.applied")} ·{" "}
              {fmt(t(lang, "data.runs.items"), { n: totalCount(r.counts) })}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
