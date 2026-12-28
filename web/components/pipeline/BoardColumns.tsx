"use client";
// web/components/pipeline/BoardColumns.tsx — AA-1331: the board's row of stages (moved out of BoardView.tsx). The six
// open stages and Completed fit a 1440 px window: a stage with trips takes at least 160 px, an empty one folds to a
// narrow rail that still names itself and takes a drop, and Completed is always a rail (its trips are in the Closed
// group under the board). Under 768 px the row scrolls sideways. For the roles that see money a stage shows the USD
// total of all its trips.
import { ChevronDown } from "lucide-react";
import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { formatMoney, IconButton, K, RADIUS, SPACE, TYPE } from "@/app/_kit";
import { BASE_CURRENCY } from "@/lib/currencies";
import type { BoardColumn, BoardState } from "@/lib/boardMoves";
import { fmt, plural, type Lang, t } from "@/lib/i18n";
import { stageLabel, type Card, type Stage } from "@/lib/pipeline";

const RAIL = "44px";
const CSS =
  `[data-crm-board]{grid-template-columns:var(--crm-board-cols)}` +
  `@media (max-width:767px){[data-crm-board]{grid-template-columns:var(--crm-board-cols-phone);scroll-snap-type:x mandatory}}` +
  // A kit badge is one line; in a 160 px column its words wrap instead of being cut.
  `[data-crm-board] [data-kit-badge]{white-space:normal!important}`;

const box: React.CSSProperties = {
  scrollSnapAlign: "start",
  background: K.bg,
  border: `1px solid ${K.line}`,
  borderRadius: RADIUS.lg,
  minHeight: 160,
  minWidth: 0,
};

const columns = (stages: BoardColumn[], wide: string, completed: boolean) =>
  [...stages.map((s) => (s.count > 0 ? wide : RAIL)), ...(completed ? [RAIL] : [])].join(" ");

/** Whether the row is wider than its box (the row is then a tab stop, so the keyboard can scroll it). */
function useOverflow(region: RefObject<HTMLElement | null>, drawn: unknown): boolean {
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    const el = region.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setOverflows(el.scrollWidth > el.clientWidth + 1));
    ro.observe(el);
    for (const child of el.children) ro.observe(child);
    return () => ro.disconnect();
  }, [region, drawn]);
  return overflows;
}

export function BoardColumns({ state, lang, money, region, canDrop, onDrop, onShowCompleted, actions, renderCard }: {
  state: BoardState;
  lang: Lang;
  /** Owner and agent: the stage totals (the API sends no value to the others). */
  money: boolean;
  region: RefObject<HTMLDivElement | null>;
  canDrop: (to: Stage) => boolean;
  onDrop: (to: Stage) => void;
  onShowCompleted: () => void;
  /** The column's own buttons (tag, move all). */
  actions: (column: BoardColumn) => ReactNode;
  renderCard: (card: Card) => ReactNode;
}) {
  const overflows = useOverflow(region, state);
  const hasRail = state.completed !== null;
  const drop = (stage: Stage) => ({
    "data-testid": `column-${stage}`,
    "aria-label": stageLabel(lang, stage),
    onDragOver: (e: React.DragEvent) => {
      if (canDrop(stage)) e.preventDefault();
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      onDrop(stage);
    },
  });
  return (
    <>
      <style href="crm-board" precedence="default">{CSS}</style>
      <div
        ref={region}
        data-testid="board"
        role="region"
        aria-label={t(lang, "pipeline.region")}
        tabIndex={overflows ? 0 : -1}
        data-crm-board=""
        style={{
          "--crm-board-cols": columns(state.stages, "minmax(160px, 1fr)", hasRail),
          "--crm-board-cols-phone": columns(state.stages, "minmax(250px, 1fr)", hasRail),
          display: "grid", gap: SPACE.sm, overflowX: "auto", paddingBottom: SPACE.xs,
        } as React.CSSProperties}
      >
        {state.stages.map((column) =>
          column.count > 0 ? (
            <section key={column.stage} {...drop(column.stage)} style={{ ...box, padding: SPACE.sm, display: "grid", gridTemplateColumns: "minmax(0, 1fr)", alignContent: "start", gap: SPACE.sm }}>
              <ColumnHeader column={column} lang={lang} money={money}>
                {actions(column)}
              </ColumnHeader>
              {column.cards.map(renderCard)}
              {column.truncated && (
                <span style={{ fontSize: TYPE.caption, color: K.muted }}>{fmt(t(lang, "pipeline.more"), { n: column.count - column.cards.length })}</span>
              )}
            </section>
          ) : (
            <section key={column.stage} {...drop(column.stage)} data-collapsed="true" title={t(lang, "pipeline.later")} style={box}>
              <Rail name={stageLabel(lang, column.stage)} count={0} />
            </section>
          ),
        )}
        {hasRail && (
          <section {...drop("completed")} style={box}>
            <Rail name={stageLabel(lang, "completed")} count={state.completed ?? 0}>
              <IconButton size="sm" variant="plain" label={t(lang, "pipeline.showCompleted")} onClick={onShowCompleted} testId="show-completed">
                <ChevronDown size={16} aria-hidden="true" />
              </IconButton>
            </Rail>
          </section>
        )}
      </div>
    </>
  );
}

function ColumnHeader({ column, lang, money, children }: { column: BoardColumn; lang: Lang; money: boolean; children: ReactNode }) {
  return (
    <header style={{ display: "grid", gap: SPACE.xs }}>
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: SPACE.xs }}>
        <h2 style={{ margin: 0, fontSize: TYPE.small, fontWeight: 600, color: K.ink, overflowWrap: "anywhere" }}>
          {stageLabel(lang, column.stage)}{" "}
          <span data-testid={`count-${column.stage}`} style={{ fontWeight: 400, color: K.muted }}>{column.count}</span>
        </h2>
        <span style={{ display: "flex", gap: SPACE.xs, alignItems: "center" }}>{children}</span>
      </div>
      {money && column.value_usd !== undefined && <StageTotal column={column} value={column.value_usd} lang={lang} />}
    </header>
  );
}

/** "12,400 USD" (the exact amount in the title) and how many trips have no USD price; a stage where none has one shows
 *  only the second. */
function StageTotal({ column, value, lang }: { column: BoardColumn; value: string; lang: Lang }) {
  const missing = column.value_missing ?? 0;
  return (
    <p data-testid={`total-${column.stage}`} style={{ margin: 0, display: "flex", flexWrap: "wrap", columnGap: SPACE.sm, fontSize: TYPE.caption, color: K.muted }}>
      {missing < column.count && (
        <span title={formatMoney(value, BASE_CURRENCY, lang)} style={{ fontWeight: 600, color: K.body }}>
          {formatMoney(value, BASE_CURRENCY, lang, { form: "whole" })}
        </span>
      )}
      {missing > 0 && <span>{plural(lang, "pipeline.withoutPrice", missing)}</span>}
    </p>
  );
}

function Rail({ name, count, children }: { name: string; count: number; children?: ReactNode }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: SPACE.sm, padding: `${SPACE.sm} 0` }}>
      <span style={{ fontSize: TYPE.small, color: K.muted }}>{count}</span>
      <h2 style={{ margin: 0, fontSize: TYPE.small, fontWeight: 600, color: K.ink, writingMode: "vertical-rl", whiteSpace: "nowrap" }}>{name}</h2>
      {children}
    </div>
  );
}
