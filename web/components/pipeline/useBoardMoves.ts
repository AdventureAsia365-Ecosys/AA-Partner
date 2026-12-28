"use client";
// web/components/pipeline/useBoardMoves.ts — AA-1331: the state of the pipeline page's two views (board and list): the
// columns with their optimistic moves, the gate and bulk dialogs, the Undo toast, and where the focus goes after a
// move (moved out of BoardView.tsx, AA-943). "Lost" asks its reason in the bulk dialog, for the one trip.
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type RefObject } from "react";
import type { BulkTarget } from "@/components/pipeline/StageDialogs";
import { toast, type ToastState } from "@/components/pipeline/UndoToast";
import { bffSend } from "@/lib/bffClient";
import { boardState, findCard, placeCard, type BoardColumn } from "@/lib/boardMoves";
import { fmt, type Lang, type MessageKey, t } from "@/lib/i18n";
import {
  bulkScope,
  canMove,
  gateRefusal,
  moveErrorKey,
  stageLabel,
  type Board,
  type BoardStage,
  type BulkPreview,
  type Card,
  type GateRefusal,
  type MoveResult,
  type Stage,
} from "@/lib/pipeline";

interface PendingGate {
  tripId: string;
  from: Stage;
  to: Stage;
  refusal: GateRefusal;
}

function movedText(lang: Lang, data: MoveResult): string {
  const stage = stageLabel(lang, data.stage);
  if (data.stage2_sent) return fmt(t(lang, "undo.movedSent"), { stage });
  if (!data.stage2_skipped) return fmt(t(lang, "pipeline.moved"), { stage });
  return fmt(t(lang, "undo.notSent"), { stage, why: t(lang, `skip.${data.stage2_skipped}` as MessageKey) ?? t(lang, "skip.other") });
}

/** After a move by menu the card is drawn in another place (or gone), so the browser drops the focus on the page's
 *  body: this puts it on the moved trip's menu, else on the board or list. It never takes a focus that is elsewhere. */
function useMovedFocus(region: RefObject<HTMLElement | null>, moved: RefObject<string | null>, dialogOpen: boolean, drawn: unknown) {
  useEffect(() => {
    if (moved.current === null || dialogOpen) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    const menus = region.current?.querySelectorAll<HTMLElement>("[data-trip-menu]") ?? [];
    const menu = [...menus].find((m) => m.dataset.tripMenu === moved.current)?.querySelector("button");
    (menu ?? region.current)?.focus();
  }, [region, moved, dialogOpen, drawn]);
  // A press of the pointer (a drag of another card, a click on the page) ends it: a later change must not bring the
  // focus back to the earlier trip. The press on a menu comes before its pick, so a pick by mouse still counts.
  useEffect(() => {
    const forget = () => {
      moved.current = null;
    };
    document.addEventListener("pointerdown", forget, true);
    return () => document.removeEventListener("pointerdown", forget, true);
  }, [moved]);
}

export function useBoardMoves(board: Board, lang: Lang) {
  const router = useRouter();
  const [state, setState] = useState(() => boardState(board));
  const [toastState, setToast] = useState<ToastState | null>(null);
  const [gate, setGate] = useState<PendingGate | null>(null);
  const [bulk, setBulk] = useState<(BulkTarget & { one?: boolean }) | null>(null);
  const region = useRef<HTMLDivElement>(null);
  const moved = useRef<string | null>(null);

  // A new board from the server (router.refresh) replaces the local columns: compared during render (React's "adjust
  // state when a prop changes" pattern), not with an effect's setState after the render.
  const [boardSeen, setBoardSeen] = useState(board);
  if (board !== boardSeen) {
    setBoardSeen(board);
    setState(boardState(board));
  }
  useMovedFocus(region, moved, !!gate || !!bulk, state);

  const refused = (detail: string) => setToast(toast(t(lang, moveErrorKey(detail)), { tone: "error" }));

  async function undoMove(tripId: string, historyId: string) {
    const res = await bffSend<{ dispatch_cancelled: number; stage: Stage }>("POST", `trips/${tripId}/stage/undo`, { history_id: historyId });
    if (res.ok) {
      const n = res.data.dispatch_cancelled;
      setToast(toast(n > 0 ? fmt(t(lang, "undo.undoneCancelled"), { n }) : t(lang, "pipeline.undone"), { data: { "undone-stage": res.data.stage, "dispatch-cancelled": n } }));
    } else refused(res.detail);
    router.refresh();
  }

  function showMoved(tripId: string, data: MoveResult) {
    const historyId = data.undo?.history_id;
    setToast(toast(movedText(lang, data), { undo: historyId ? () => undoMove(tripId, historyId) : undefined, data: { stage: data.stage, "stage2-sent": data.stage2_sent ? "true" : "false" } }));
    router.refresh();
  }

  async function move(tripId: string, from: Stage, to: Stage, override?: string): Promise<boolean> {
    if (from === to) return false;
    if (!canMove(from, to)) {
      setToast(toast(t(lang, "pipeline.moveFailed"), { tone: "error" }));
      return false;
    }
    const at = findCard(state, tripId, from);
    if (at) setState((prev) => placeCard(prev, at.card, from, to));
    const res = await bffSend<MoveResult>("POST", `trips/${tripId}/stage`, { to, ...(override ? { override_reason: override } : {}) });
    if (res.ok) {
      showMoved(tripId, res.data);
      return true;
    }
    if (at) setState((prev) => placeCard(prev, at.card, to, from, at.index));
    const refusal = override ? null : gateRefusal(res.body, from, to);
    if (refusal) setGate({ tripId, from, to, refusal });
    else refused(res.detail);
    return false;
  }

  /** A pick in a trip's Move menu. */
  function pick(card: Card, to: Stage) {
    moved.current = card.trip_id;
    if (to === "lost") setBulk({ from: card.stage, to, scope: { trip_ids: [card.trip_id] }, one: true });
    else void move(card.trip_id, card.stage, to);
  }

  /** A pick in a column's menu: all its trips. */
  function pickBulk(column: BoardColumn, to: Stage) {
    moved.current = "";
    setBulk({ from: column.stage as BoardStage, to, scope: bulkScope(column, board.filter) });
  }

  async function confirmGate(reason: string) {
    if (!gate) return;
    // Closed either way: a refusal of the override shows in the toast.
    await move(gate.tripId, gate.from, gate.to, reason);
    setGate(null);
  }

  async function undoBulk(batch: string) {
    const res = await bffSend<{ undone: number; dispatch_cancelled: number }>("POST", "pipeline/bulk-stage/undo", { batch_id: batch });
    if (res.ok) setToast(toast(t(lang, "pipeline.bulkUndone"), { data: { undone: res.data.undone } }));
    else refused(res.detail);
    router.refresh();
  }

  function bulkDone(result: BulkPreview) {
    const one = bulk?.one;
    setBulk(null);
    const stage = stageLabel(lang, result.to);
    const batch = result.batch_id;
    const n = result.moved ?? result.eligible.length;
    setToast(
      toast(one ? fmt(t(lang, "pipeline.moved"), { stage }) : fmt(t(lang, "pipeline.bulkMoved"), { n, stage }), {
        undo: batch ? () => undoBulk(batch) : undefined,
        data: { moved: result.moved ?? 0 },
      }),
    );
    router.refresh();
  }

  return { state, region, move, pick, pickBulk, gate, closeGate: () => setGate(null), confirmGate, bulk, closeBulk: () => setBulk(null), bulkDone, toastState, closeToast: () => setToast(null) };
}
