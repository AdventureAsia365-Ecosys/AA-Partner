"use client";
// web/components/ledger/BookingFilters.tsx — AA-1334: the A-11 filters on the kit FilterBar: a search over trip, item,
// supplier and confirmation number, and one status with its count. Kept in the URL (?q=, ?status=), so a link keeps the
// list; "Active" (everything not cancelled) is the default and has no key.
import { FilterBar } from "@/app/_kit";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import { LEDGER_FILTERS, type LedgerFilter } from "@/lib/ledger";

export function BookingFilters({ counts, lang }: { counts: Record<LedgerFilter, number>; lang: Lang }) {
  const label = (f: LedgerFilter) =>
    t(lang, (f === "active" ? "money.bookings.active" : f === "all" ? "ledger.filter.all" : `ledger.status.${f}`) as MessageKey);
  return (
    <FilterBar
      testId="bookings-filters"
      search={{ placeholder: t(lang, "money.bookings.search") }}
      segments={[
        {
          key: "status",
          label: t(lang, "ledger.col.status"),
          options: LEDGER_FILTERS.map((f) => ({
            value: f === "active" ? "" : f,
            label: fmt(t(lang, "money.bookings.option"), { label: label(f), n: counts[f] ?? 0 }),
          })),
        },
      ]}
    />
  );
}
