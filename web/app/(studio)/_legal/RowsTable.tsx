"use client";
// web/app/(studio)/_legal/RowsTable.tsx
// AA-1346 (S300 audit, Content studio page 6): the rows of the sub-processor list, a kit DataTable from 1024 px and one
// card per row below it. CSS picks one, so the server HTML is right at every width. The last column is a badge: an open
// "Where" ("To be confirmed" in the annex) looks open.
import { Badge } from "@/app/_kit/core/Badge";
import { DataTable, type ColumnDef } from "@/app/_kit/core/DataTable";
import { Fact, FactList } from "@/app/_kit/core/FactList";
import { translator, type Lang } from "@/app/_kit/core/i18n";
import { COLUMN_BREAKPOINTS, K, RADIUS, SPACE, TYPE } from "@/app/_kit/core/tokens";
import { ANNEX_MESSAGES } from "./annex.messages";
import { rowOpen, runText, type RowCard } from "./legalDoc";

const CSS =
  `[data-legal-rows="table"]{display:none}` +
  `@media (min-width:${COLUMN_BREAKPOINTS.two}px){[data-legal-rows="table"]{display:block}[data-legal-rows="cards"]{display:none}}`;

export function RowsTable({ rows, lang }: { rows: RowCard[]; lang: Lang }) {
  const t = translator(ANNEX_MESSAGES, lang);
  const status = (row: RowCard) => (
    <Badge tone={rowOpen(row) ? "warning" : "neutral"}>{t(rowOpen(row) ? "whereOpen" : "whereKnown")}</Badge>
  );
  const columns: ColumnDef<RowCard, unknown>[] = [
    { id: "name", header: t("tableCaption"), accessorFn: (r) => runText(r.title), cell: ({ row }) => <strong>{runText(row.original.title)}</strong> },
    ...(rows[0]?.fields ?? []).map((f, i): ColumnDef<RowCard, unknown> => ({
      id: `field-${i}`, header: f.label, accessorFn: (r) => runText(r.fields[i]?.value ?? []),
    })),
    { id: "status", header: t("status"), accessorFn: (r) => (rowOpen(r) ? 1 : 0), cell: ({ row }) => status(row.original) },
  ];
  return (
    <>
      <style href="aa-legal-rows" precedence="default">{CSS}</style>
      <div data-legal-rows="table">
        <DataTable<RowCard> tableId="legal-rows" getRowId={(r) => runText(r.title)} data={rows} columns={columns} caption={t("tableCaption")} paginate={false} searchable={false} columnPicker={false} />
      </div>
      <div data-legal-rows="cards">
        {rows.map((r) => (
          <div key={runText(r.title)} data-testid="legal-row-card" style={{ border: `1px solid ${K.line}`, borderRadius: RADIUS.lg, background: K.surfaceCard, padding: SPACE.lg, marginBottom: SPACE.md }}>
            <h2 style={{ fontSize: TYPE.h3, marginBottom: SPACE.sm }}>{runText(r.title)}</h2>
            <FactList minColumn={240}>
              {r.fields.map((f) => <Fact key={f.label} label={f.label}>{runText(f.value)}</Fact>)}
              <Fact label={t("status")}>{status(r)}</Fact>
            </FactList>
          </div>
        ))}
      </div>
    </>
  );
}
