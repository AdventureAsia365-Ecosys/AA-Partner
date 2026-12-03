"use client";
// web/components/ledger/AaSupplierNote.tsx
// AA-1357 (Jira PR-33 pipeline steps 1 to 3) — under an AA line's status: what AA's suppliers answered before the
// agency quotes. "Waiting for supplier · due 5 Dec 2026, 2:00 pm GMT+7" (the due time in the agency's timezone), then
// "Supplier confirmed", "Supplier confirmed at a new price" or "Supplier declined". Nothing when no supplier was asked.

import { K } from "@/app/_kit";
import { aaSupplierKey, type AaBlock } from "@/lib/aa";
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
  if (!key || !aa.supplier) return null;
  const due = formatInstant(aa.supplier.due_at, locale, timeZone);
  return (
    <span
      style={{ color: TONE[aa.supplier.state] ?? K.muted, fontSize: 11.5 }}
      data-testid="aa-supplier"
      data-state={aa.supplier.state}
    >
      {fmt(tr(key), { due })}
    </span>
  );
}
