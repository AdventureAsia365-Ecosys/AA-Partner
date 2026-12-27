"use client";
// web/components/invoices/useTypedInvoice.ts — the draft of a typed invoice (InvoicesPanel). It starts empty every time
// the form opens: nothing of the last invoice (its lines, "include the trip") goes in the next one (AA-1238).
import { useState } from "react";
import { useEnabledCurrencies } from "@/app/_kit";
import { defaultCurrency } from "@/app/_kit/core/currency";
import type { LineDraft } from "@/lib/invoices";

export const EMPTY_LINE: LineDraft = { description: "", quantity: "1", unitAmount: "" };

export interface TypedInvoice {
  kind: "adjustment" | "service_fee";
  currency: string;
  rows: LineDraft[];
  includeTrip: boolean;
  memo: string;
}

const empty = (currency: string): TypedInvoice => ({ kind: "adjustment", currency, rows: [{ ...EMPTY_LINE }], includeTrip: false, memo: "" });
/** What counts as typed: a line added and left blank does not. */
const content = (d: TypedInvoice) => JSON.stringify({ ...d, rows: d.rows.filter((r) => JSON.stringify(r) !== JSON.stringify(EMPTY_LINE)) });

export function useTypedInvoice(tripCurrency: string | undefined) {
  // AA-1219: a typed invoice bills the client in an enabled currency (the trip's while enabled, else USD)
  const startCurrency = defaultCurrency(useEnabledCurrencies(), { preferred: tripCurrency }) || "USD";
  const [draft, setDraft] = useState(() => empty(startCurrency));
  const [opened, setOpened] = useState(draft);
  return {
    draft,
    changed: content(draft) !== content(opened),
    set: (patch: Partial<TypedInvoice>) => setDraft((d) => ({ ...d, ...patch })),
    restart: () => {
      const next = empty(startCurrency);
      setDraft(next);
      setOpened(next);
    },
  };
}
