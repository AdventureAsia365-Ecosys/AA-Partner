"use client";
// web/components/ledger/useLineMoney.ts — the money form of one trip line at a time (LinesPanel): cost, sell and expected
// commission as typed, in USD only (AA-1484, lib/ledger.ts usdAmount). AA-1238: it asks before typed amounts are
// dropped, and every line opens on its own stored money; amounts typed for another line would be saved on this one.
import { useState } from "react";
import { useUnsavedClose } from "@/app/_kit/core/useUnsavedClose";
import { typedMoney, usdAmount, type Line, type MoneyKind, type TripLines } from "@/lib/ledger";

export function useLineMoney(view: TripLines, saving: boolean) {
  const [editing, setEditing] = useState<string | null>(null);
  const [money, setMoney] = useState<Partial<Record<MoneyKind, string>>>({});

  /** What the person changed on this line; empty = nothing to save. */
  const changes = (line: Line) => typedMoney(line, money);
  const line = view.lines.find((l) => l.booking_line_id === editing);
  const { ifClean, unsavedDialog } = useUnsavedClose(line !== undefined && Object.keys(changes(line)).length > 0, { saving });

  /** Opens the form of one line on that line's own money (null closes it). */
  function show(lineId: string | null) {
    setMoney({});
    setEditing(lineId);
  }
  return {
    editing,
    changes,
    amountOf: (line: Line, kind: MoneyKind) => money[kind] ?? usdAmount(line, kind),
    setAmount: (kind: MoneyKind, value: string) => setMoney({ ...money, [kind]: value }),
    toggle: (lineId: string) => ifClean(() => show(editing === lineId ? null : lineId)),
    saved: () => show(null),
    unsavedDialog,
  };
}
