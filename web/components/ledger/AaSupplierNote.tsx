"use client";
// web/components/ledger/AaSupplierNote.tsx
// AA-1357 (Jira PR-33 pipeline steps 1 to 3) — under an AA line's status: what AA's suppliers answered before the
// agency quotes. "Waiting for supplier · due 5 Dec 2026, 2:00 pm GMT+7" (the due time in the agency's timezone), then
// "Supplier confirmed", "Supplier confirmed at a new price" or "Supplier declined". Nothing when no supplier was asked.
// AA-1359: then AA's final price from its suppliers' confirmed nets: "AA's final price is higher: 550 USD (first
// quote 500 USD). Accept or decline it before AA confirms" while it waits (the Accept / Decline buttons are the line's
// actions), or "AA's final price applied" / "accepted" / "declined". Every AA price is provisional until AA confirms.

import { K } from "@/app/_kit";
import { aaFinalKey, aaSupplierKey, type AaBlock } from "@/lib/aa";
import { formatInstant, type DateLocale } from "@/lib/dates";
import { fmt } from "@/lib/i18n";

const TONE: Record<string, string> = { declined: K.danger, price_changed: K.amber };

export function AaSupplierNote({
  aa,
  tr,
  locale,
  timeZone = "UTC",
}: {
  aa: AaBlock;
  tr: (key: string) => string;
  locale: DateLocale;
  /** The agency timezone; UTC (labelled) when the page has none. */
  timeZone?: string;
}) {
  const key = aaSupplierKey(aa);
  const finalKey = aaFinalKey(aa);
  const supplier =
    key && aa.supplier ? (
      <span
        style={{ color: TONE[aa.supplier.state] ?? K.muted, fontSize: 11.5 }}
        data-testid="aa-supplier"
        data-state={aa.supplier.state}
      >
        {fmt(tr(key), { due: formatInstant(aa.supplier.due_at, locale, timeZone) })}
      </span>
    ) : null;
  if (!finalKey || !aa.final) return supplier;
  const vars = {
    price: aa.final.b2b_price ? `${aa.final.b2b_price} ${aa.final.currency ?? ""}`.trim() : "",
    first: aa.final.b2b_provisional_price ? `${aa.final.b2b_provisional_price} ${aa.final.currency ?? ""}`.trim() : "",
  };
  return (
    <>
      {supplier}
      <span
        style={{ color: aa.final.status === "awaiting_acceptance" ? K.amber : K.muted, fontSize: 11.5 }}
        data-testid="aa-final"
        data-state={aa.final.status}
      >
        {fmt(tr(finalKey), vars)}
      </span>
    </>
  );
}
