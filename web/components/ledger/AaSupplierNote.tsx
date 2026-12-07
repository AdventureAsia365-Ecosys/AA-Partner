"use client";
// web/components/ledger/AaSupplierNote.tsx
// AA-1357 (Jira PR-33 pipeline steps 1 to 3) — under an AA line's status: what AA's suppliers answered before the
// agency quotes. "Waiting for supplier · due 5 Dec 2026, 2:00 pm GMT+7" (the due time in the agency's timezone), then
// "Supplier confirmed", "Supplier confirmed at a new price" or "Supplier declined". Nothing when no supplier was asked.
// AA-1359: then AA's final price from its suppliers' confirmed nets, which AA applied at once whichever way it moved
// (business owner decision D4b = C; nothing to accept): "AA updated the price after the supplier confirmed: +50.00 USD
// (first quote 500.00 USD, now 550.00 USD)", or only the direction for a role that does not see AA's prices. Every AA
// price is provisional until AA confirms: a quoted or held line says "Provisional until AA confirms" until its final
// price applied (lib/aa). The agency decides what to do on that information (S305: no free-cancel right).
// AA-1355 (contract 1.20): a held line then says "AA holds this price until <time>" (the hold's end, in the agency
// timezone; releasing it before is free).

import { K, TYPE } from "@/app/_kit";
import { aaFinalKey, aaHeldUntil, aaProvisional, aaSupplierKey, signedChange, type AaBlock } from "@/lib/aa";
import { formatInstant, type DateLocale } from "@/lib/dates";
import { fmt } from "@/lib/i18n";

const TONE: Record<string, string> = { declined: K.danger, price_changed: K.amber };

/** AA-1355: "AA holds this price until 9 Dec 2026, 10:00 am GMT+7" under a held line whose final price applied; after
 * an extension that ran the hold past the kept time, the hold's own end (never two different times side by side). */
function AaKeptNote({ aa, tr, locale, timeZone }: { aa: AaBlock; tr: (key: string) => string; locale: DateLocale; timeZone: string }) {
  const applied = aa.final?.status === "applied" && aa.sub_status === "held";
  const kept = applied ? aaHeldUntil(aa.final?.hold_kept_until, aa.hold_expires_at) : null;
  if (!kept) return null;
  return (
    <span style={{ color: K.muted, fontSize: TYPE.caption }} data-testid="aa-final-kept">
      {fmt(tr("aa.final.keptUntil"), { at: formatInstant(kept, locale, timeZone) })}
    </span>
  );
}

/** AA-1359: "AA updated the price after the supplier confirmed: +50.00 USD (first quote 500.00 USD, now 550.00 USD)". */
function AaFinalNote({ aa, tr }: { aa: AaBlock; tr: (key: string) => string }) {
  const key = aaFinalKey(aa);
  const final = aa.final;
  if (!key || !final) return null;
  const money = (amount?: string | null) => (amount ? `${amount} ${final.currency ?? ""}`.trim() : "");
  return (
    <span
      style={{ color: final.direction === "higher" ? K.amber : K.muted, fontSize: 11.5 }}
      data-testid="aa-final"
      data-state={final.direction ?? final.status}
    >
      {fmt(tr(key), {
        change: signedChange(final.b2b_change, final.currency),
        first: money(final.b2b_provisional_price),
        price: money(final.b2b_price),
      })}
    </span>
  );
}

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
  return (
    <>
      {key && aa.supplier && (
        <span
          style={{ color: TONE[aa.supplier.state] ?? K.muted, fontSize: 11.5 }}
          data-testid="aa-supplier"
          data-state={aa.supplier.state}
        >
          {fmt(tr(key), { due: formatInstant(aa.supplier.due_at, locale, timeZone) })}
        </span>
      )}
      <AaFinalNote aa={aa} tr={tr} />
      <AaKeptNote aa={aa} tr={tr} locale={locale} timeZone={timeZone} />
      {aaProvisional(aa) && (
        <span style={{ color: K.muted, fontSize: 11.5 }} data-testid="aa-provisional">
          {tr("aa.provisional")}
        </span>
      )}
    </>
  );
}
