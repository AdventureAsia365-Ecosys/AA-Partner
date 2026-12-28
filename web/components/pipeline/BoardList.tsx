"use client";
// web/components/pipeline/BoardList.tsx — AA-1331: the List view of the pipeline: the open trips the board loaded, on
// the kit DataTable (cards on a phone), sortable by stage, due time, departure and value, each with the same Move menu.
// It reads nothing itself: no second request and no second audit event. The sort works on the rows it holds, so a stage
// the API cut says how many of its trips are here.
import type { ColumnDef, SortingFn } from "@tanstack/react-table";
import { createContext, useContext, useMemo, type ReactNode, type RefObject } from "react";
import { Badge, DataTable, formatMoney, K, SPACE, TYPE } from "@/app/_kit";
import { BASE_CURRENCY } from "@/lib/currencies";
import type { BoardColumn } from "@/lib/boardMoves";
import type { DateLocale } from "@/lib/dates";
import { fmt, type Lang, t } from "@/lib/i18n";
import { BOARD_STAGES, dueIn, partyLabel, stageLabel, waitingLabel, whenLabel, type Card } from "@/lib/pipeline";

/** Numbers by size (the table keeps the blanks, `undefined`, last in both directions). */
const byNumber: SortingFn<Card> = (a, b, id) => a.getValue<number>(id) - b.getValue<number>(id);
const sorted = { enableSorting: true, sortingFn: byNumber, sortUndefined: "last" } as const;

const time = (value: string | null): number | undefined => (value ? Date.parse(value) : undefined);

interface ListOptions {
  lang: Lang;
  locale: DateLocale;
  now: number;
  renderMenu: (card: Card) => ReactNode;
}

/** What the cells draw with. The table draws a cell function as a component, so new columns on every render would build
 *  every cell again and drop an open menu or the focus: the columns stay, and the changing parts come from here. */
const Options = createContext<ListOptions | null>(null);

function Cell({ draw }: { draw: (o: ListOptions) => ReactNode }) {
  const options = useContext(Options);
  return options && draw(options);
}

function due(card: Card, { lang, now }: ListOptions): ReactNode {
  const at = dueIn(lang, card.next_due_at, now);
  if (!at) return "—";
  return at.overdue ? <Badge tone="danger">{t(lang, "pipeline.overdue")}</Badge> : at.label;
}

/** `money`: owner and agent get the Value column. */
function columnsOf(lang: Lang, money: boolean): ColumnDef<Card, unknown>[] {
  const columns: ColumnDef<Card, unknown>[] = [
    {
      id: "trip",
      header: t(lang, "pipeline.list.trip"),
      enableSorting: false,
      accessorFn: (c) => c.title,
      cell: ({ row }) => (
        <a href={`/pipeline/${row.original.trip_id}`} data-testid="list-trip" style={{ color: K.ink, fontWeight: 500, overflowWrap: "anywhere" }}>
          {row.original.title}
        </a>
      ),
    },
    { id: "client", header: t(lang, "pipeline.list.client"), enableSorting: false, accessorFn: partyLabel, meta: { priority: 1 } },
    { id: "stage", header: t(lang, "pipeline.list.stage"), ...sorted, accessorFn: (c) => BOARD_STAGES.indexOf(c.stage), cell: ({ row }) => stageLabel(lang, row.original.stage), meta: { priority: 2 } },
    { id: "waiting", header: t(lang, "pipeline.waitingOn"), enableSorting: false, accessorFn: (c) => waitingLabel(lang, c.waiting_on), meta: { priority: 3 } },
    { id: "due", header: t(lang, "pipeline.list.due"), ...sorted, accessorFn: (c) => time(c.next_due_at), cell: ({ row }) => <Cell draw={(o) => due(row.original, o)} />, meta: { priority: 4 } },
    { id: "departure", header: t(lang, "pipeline.list.departure"), ...sorted, accessorFn: (c) => time(c.start_date ?? c.month), cell: ({ row }) => <Cell draw={(o) => whenLabel(row.original, o.locale) ?? "—"} />, meta: { priority: 5 } },
  ];
  if (money)
    columns.push({
      id: "value",
      header: t(lang, "pipeline.list.value"),
      ...sorted,
      accessorFn: (c) => (typeof c.value_usd === "string" ? Number(c.value_usd) : undefined),
      cell: ({ row }) => formatMoney(row.original.value_usd, BASE_CURRENCY, lang),
      meta: { align: "right", priority: 6 },
    });
  columns.push({ id: "move", header: t(lang, "pipeline.list.move"), enableSorting: false, cell: ({ row }) => <Cell draw={(o) => o.renderMenu(row.original)} />, meta: { align: "right", hideLabelOnCard: true, priority: 7 } });
  return columns;
}

export function BoardList({ stages, region, money, ...options }: ListOptions & { stages: BoardColumn[]; region: RefObject<HTMLDivElement | null>; money: boolean }) {
  const { lang } = options;
  const columns = useMemo(() => columnsOf(lang, money), [lang, money]);
  const cut = stages.filter((s) => s.count > s.cards.length);
  return (
    <div ref={region} data-testid="board-list" tabIndex={-1} style={{ display: "grid", gap: SPACE.sm, minWidth: 0 }}>
      {cut.map((s) => (
        <p key={s.stage} data-testid={`list-cut-${s.stage}`} style={{ margin: 0, fontSize: TYPE.small, color: K.muted }}>
          {stageLabel(lang, s.stage)}: {fmt(t(lang, "pipeline.showing"), { shown: s.cards.length, count: s.count })}
        </p>
      ))}
      <Options.Provider value={options}>
      <DataTable<Card>
        tableId="crm-pipeline"
        data={stages.flatMap((s) => s.cards)}
        columns={columns}
        getRowId={(c) => c.trip_id}
        rowTestId={() => "list-row"}
        searchable={false}
        paginate={false}
        columnPicker={false}
        caption={t(lang, "pipeline.list.caption")}
        emptyTitle={t(lang, "pipeline.noneMatch")}
        tableMinWidth={760}
        compact
      />
      </Options.Provider>
    </div>
  );
}
