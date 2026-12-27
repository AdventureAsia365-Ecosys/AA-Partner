"use client";
// web/components/ledger/useLineMoney.ts — the money form of one trip line at a time (LinesPanel): cost, sell, expected
// commission and their currencies as typed. AA-1238: it asks before typed amounts are dropped, and every line opens on
// its own stored money; amounts typed for another line would be saved on this one.
import { useState } from "react";
import { useEnabledCurrencies } from "@/app/_kit";
import { defaultCurrency } from "@/app/_kit/core/currency";
import { useUnsavedClose } from "@/components/useUnsavedClose";
import type { Line, MoneyKind, TripLines } from "@/lib/ledger";

type Typed = Partial<Record<MoneyKind, string>>;
const storedAmount = (line: Line, kind: MoneyKind) => line.money?.[kind]?.amount ?? "";

export function useLineMoney(view: TripLines, saving: boolean) {
  const [editing, setEditing] = useState<string | null>(null);
  const [money, setMoney] = useState<Typed>({});
  const [currency, setCurrency] = useState(view.base_currency);
  // AA-1219: the sell price currency is one of the enabled currencies (kit CurrencySelect); null = the line's own
  const [sellCurrency, setSellCurrency] = useState<string | null>(null);
  const defaultSell = defaultCurrency(useEnabledCurrencies(), { preferred: view.base_currency }) || "USD";
  const storedSell = (line: Line) => line.money?.sell?.currency ?? defaultSell;
  const sellOf = (line: Line) => sellCurrency ?? storedSell(line);
  const amountOf = (line: Line, kind: MoneyKind) => money[kind] ?? storedAmount(line, kind);

  const line = view.lines.find((l) => l.booking_line_id === editing);
  const differs = (l: Line) =>
    currency !== view.base_currency || sellOf(l) !== storedSell(l) || Object.keys(money).some((k) => money[k as MoneyKind] !== storedAmount(l, k as MoneyKind));
  const { ifClean, unsavedDialog } = useUnsavedClose(line !== undefined && differs(line), { saving });

  /** Opens the form of one line on that line's own money (null closes it). */
  function show(lineId: string | null) {
    setMoney({});
    setCurrency(view.base_currency);
    setSellCurrency(null);
    setEditing(lineId);
  }
  return {
    editing,
    money,
    currency,
    sellOf,
    amountOf,
    setAmount: (kind: MoneyKind, value: string) => setMoney({ ...money, [kind]: value }),
    setCurrency,
    setSellCurrency,
    toggle: (lineId: string) => ifClean(() => show(editing === lineId ? null : lineId)),
    saved: () => show(null),
    unsavedDialog,
  };
}
