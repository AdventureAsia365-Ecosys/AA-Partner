"use client";
// web/components/staff/AssistantUsageBoard.tsx — AA-704: how much each agency uses the assistant, what the month cost
// against its cap, and what the daily cleanup of old questions last did. Read only, group crm-ops. Numbers only: the
// API sends no question, answer or member, and writes one access log line per agency listed.
import type { ColumnDef } from "@tanstack/react-table";
import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { Button, DataTable, formatNumber, formatUsd, K, KpiTile, SegmentedControl, space, TYPE } from "@/app/_kit";
import { useDisplayZone } from "@/components/useDisplayZone";
import { Panel } from "@/components/PageTitle";
import { formatDate, formatInstant, type DateLocale } from "@/lib/dates";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import {
  capShare,
  monthLabel,
  purgeOutcomeKey,
  shiftMonth,
  usageHref,
  type AssistantPurgeRun,
  type AssistantUsage,
  type AssistantUsageRow,
  type UsageBy,
} from "@/lib/staffAssistant";

const COUNTS = ["questions", "answered", "refused", "not_found", "capped", "failed", "unfinished"] as const;
const RUN_COUNTS = ["due_count", "held_count", "deleted_count", "failed_count"] as const;

function LastRun({ run, days, lang, locale }: { run: AssistantPurgeRun | null; days: number; lang: Lang; locale: DateLocale }) {
  const tr = (key: string) => t(lang, key as MessageKey);
  const zone = useDisplayZone(null);
  return (
    <Panel title={tr("staff.assistant.purge.title")} testId="staff-assistant-purge">
      <p style={{ margin: 0, fontSize: TYPE.body, color: K.muted }}>{fmt(tr("staff.assistant.purge.rule"), { days })}</p>
      {run ? (
        <>
          <p style={{ margin: `${space(2)} 0 0`, fontSize: TYPE.body, color: K.ink }}>
            {fmt(tr("staff.assistant.purge.when"), { when: formatInstant(run.finished_at, locale, zone) })} {tr(purgeOutcomeKey(run))}
          </p>
          <dl style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: space(3), margin: `${space(3)} 0 0` }}>
            {RUN_COUNTS.map((key) => (
              <div key={key}>
                <dt style={{ fontSize: TYPE.small, color: K.muted }}>{tr(`staff.assistant.purge.${key}`)}</dt>
                <dd style={{ margin: 0, fontSize: TYPE.h3, color: K.ink }}>{formatNumber(run[key], lang)}</dd>
              </div>
            ))}
          </dl>
        </>
      ) : (
        <p style={{ margin: `${space(2)} 0 0`, fontSize: TYPE.body, color: K.ink }}>{tr("staff.assistant.purge.none")}</p>
      )}
    </Panel>
  );
}

export function AssistantUsageBoard({ usage, currentMonth, lang, locale }: {
  usage: AssistantUsage; currentMonth: string; lang: Lang; locale: DateLocale;
}) {
  const router = useRouter();
  const tr = (key: string) => t(lang, key as MessageKey);
  const { month, by, total } = usage;
  const share = capShare(total);
  const columns = useMemo<ColumnDef<AssistantUsageRow, unknown>[]>(
    () => [
      { id: "agency", header: tr("staff.assistant.col.agency"), accessorFn: (r) => r.agency_name || tr("staff.agency.unnamed") },
      ...(by === "day"
        ? [{
            id: "day",
            header: tr("staff.assistant.col.day"),
            accessorFn: (r: AssistantUsageRow) => r.day ?? "",
            cell: ({ row }: { row: { original: AssistantUsageRow } }) => formatDate(row.original.day, locale),
          }]
        : []),
      ...COUNTS.map((key): ColumnDef<AssistantUsageRow, unknown> => ({
        id: key,
        header: tr(`staff.assistant.col.${key}`),
        accessorFn: (r) => r[key],
        cell: ({ row }) => formatNumber(row.original[key], lang),
        meta: { align: "right" },
      })),
      {
        id: "cost",
        header: tr("staff.assistant.col.cost"),
        accessorFn: (r) => Number(r.cost_usd),
        cell: ({ row }) => formatUsd(row.original.cost_usd, { lang }),
        meta: { align: "right" },
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the words follow lang, the dates locale
    [lang, locale, by],
  );
  return (
    <div style={{ display: "grid", gap: space(4), gridTemplateColumns: "minmax(0, 1fr)" }} data-testid="staff-assistant-usage">
      <div style={{ display: "flex", gap: space(3), flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ display: "flex", gap: space(2), flexWrap: "wrap", alignItems: "center" }}>
          <Button variant="secondary" size="sm" onClick={() => router.push(usageHref(shiftMonth(month, -1), by))}>
            {tr("staff.assistant.prev")}
          </Button>
          <h2 style={{ margin: 0, fontSize: TYPE.h3, color: K.ink }}>{monthLabel(month, locale)}</h2>
          <Button variant="secondary" size="sm" disabled={month >= currentMonth} onClick={() => router.push(usageHref(shiftMonth(month, 1), by))}>
            {tr("staff.assistant.next")}
          </Button>
        </div>
        <SegmentedControl<UsageBy>
          label={tr("staff.assistant.by")}
          options={[
            { value: "month", label: tr("staff.assistant.by.month") },
            { value: "day", label: tr("staff.assistant.by.day") },
          ]}
          value={by}
          onChange={(value) => router.push(usageHref(month, value))}
        />
      </div>
      <div style={{ display: "grid", gap: space(3), gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))" }}>
        <KpiTile size="sm" label={tr("staff.assistant.total.questions")} value={total.questions} />
        <KpiTile
          size="sm"
          label={tr("staff.assistant.total.cost")}
          value={formatUsd(total.cost_usd, { lang })}
          hint={share === null ? tr("staff.assistant.total.noCap") : fmt(tr("staff.assistant.total.share"), { share, cap: formatUsd(total.cap_usd, { lang }) })}
        />
      </div>
      <DataTable<AssistantUsageRow>
        tableId={`staff-assistant-usage-${by}`}
        data={usage.items}
        columns={columns}
        getRowId={(r) => `${r.tenant_id}:${r.day ?? ""}`}
        searchable={false}
        compact
        tableMinWidth={900}
        emptyTitle={tr("staff.assistant.empty")}
      />
      <p style={{ margin: 0, fontSize: TYPE.small, color: K.muted }}>{fmt(tr("staff.assistant.note"), { days: usage.retention_days })}</p>
      <LastRun run={usage.purge} days={usage.retention_days} lang={lang} locale={locale} />
    </div>
  );
}
