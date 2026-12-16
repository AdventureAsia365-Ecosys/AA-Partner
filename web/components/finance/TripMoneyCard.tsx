// web/components/finance/TripMoneyCard.tsx — AA-1068 (crm-30, crm-25, crm-32): the trip's Money card. The profit of the
// trip in the agency's base currency (GET /trips/{id}/pnl: revenue from issued invoices net of tax and refunds, costs from
// AA, the agency's suppliers (the bill once billed), AA cancellation fees and the group departure share, the supplier
// commission), what is not counted yet, the trip's group code and departures, and its supplier bills. Owner and agent
// only: the trip page renders it for them, and the API refuses the assistant. The figures are in TripMoneyFigures.tsx.
import Link from "next/link";
import { K, formatMoney } from "@/app/_kit";
import { Panel } from "@/components/PageTitle";
import { GroupCodeForm } from "@/components/finance/GroupCodeForm";
import { SupplierBills } from "@/components/finance/SupplierBills";
import { CostRows, MoneyTiles, RevenueRows } from "@/components/finance/TripMoneyFigures";
import type { DateLocale } from "@/lib/dates";
import { departureHref, type SupplierBill, type TripPnl } from "@/lib/finance";
import { t, type Lang, type MessageKey } from "@/lib/i18n";
import { type Line } from "@/lib/ledger";
import { moneyLang } from "@/lib/money";

export function TripMoneyCard({
  tripId,
  pnl,
  bills,
  lines,
  lang,
  locale,
  closed,
}: {
  tripId: string;
  pnl: TripPnl;
  bills: SupplierBill[];
  lines: Line[];
  lang: Lang;
  locale: DateLocale;
  closed: boolean;
}) {
  const tr = (key: string) => t(lang, key as MessageKey);
  const cur = pnl.base_currency;
  const m = (v: string | null | undefined) => formatMoney(v, cur, moneyLang(locale));
  const billable = lines.filter((l) => l.supplier_kind === "agency" && l.status === "confirmed");
  return (
    <Panel title={tr("finance.money.title")} testId="trip-money">
      <MoneyTiles pnl={pnl} tr={tr} m={m} locale={locale} />
      <div style={{ display: "grid", gap: 16, gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 280px), 1fr))", marginTop: 14 }}>
        <RevenueRows pnl={pnl} tr={tr} m={m} />
        <CostRows pnl={pnl} tr={tr} m={m} />
      </div>
      {pnl.notes.length > 0 && (
        <ul style={{ margin: "12px 0 0", paddingLeft: 18, fontSize: 12.5, color: K.muted }} data-testid="money-notes">
          {pnl.notes.map((n) => (
            <li key={n}>
              {n === "aa_invoice_mismatch" ? <Link href="/aa-bookings">{tr(`finance.note.${n}`)}</Link> : tr(`finance.note.${n}`)}
            </li>
          ))}
        </ul>
      )}
      <div style={{ display: "grid", gap: 8, marginTop: 16 }} data-testid="money-group">
        <h3 style={{ margin: 0, fontSize: 13 }}>{tr("finance.group.title")}</h3>
        <GroupCodeForm tripId={tripId} code={pnl.group_code} lang={lang} disabled={closed} />
        <p style={{ margin: 0, fontSize: 12.5 }}>
          {pnl.departure_refs.length === 0 ? (
            <span style={{ color: K.muted }}>{tr("finance.group.none")}</span>
          ) : (
            <>
              <span style={{ color: K.muted }}>{tr("finance.group.departures")}: </span>
              {pnl.departure_refs.map((ref, i) => (
                <span key={ref}>
                  {i > 0 && ", "}
                  <Link href={departureHref(ref)}>{ref}</Link>
                </span>
              ))}
            </>
          )}
        </p>
      </div>
      <div style={{ marginTop: 16 }}>
        <SupplierBills bills={bills} lines={billable} lang={lang} locale={locale} closed={closed} />
      </div>
    </Panel>
  );
}
