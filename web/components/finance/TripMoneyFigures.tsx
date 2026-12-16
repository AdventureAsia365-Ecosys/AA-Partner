// web/components/finance/TripMoneyFigures.tsx — AA-1355: the figures of the trip's Money card (TripMoneyCard): the tiles,
// the revenue rows and the cost rows. While the agreed price is not fully invoiced they show the expected revenue, cost
// and profit, with the invoices so far on their own line; "Not known yet" when something is missing (the notes say what).
import { K, KpiTile, SPACE, TYPE } from "@/app/_kit";
import { headlineOf, type PnlHeadline, type TripPnl } from "@/lib/finance";
import { fmt } from "@/lib/i18n";
import type { DateLocale } from "@/lib/dates";

type Tr = (key: string) => string;
type Money = (value: string | null | undefined) => string;
type Props = { pnl: TripPnl; tr: Tr; m: Money };

const WORDS: Record<PnlHeadline["basis"], { subtitle: string; revenue: string; margin: string }> = {
  invoiced: { subtitle: "finance.money.subtitle", revenue: "finance.revenue", margin: "finance.margin" },
  expected: { subtitle: "finance.money.subtitle.expected", revenue: "finance.expected.revenue", margin: "finance.expected.margin" },
  incomplete: { subtitle: "finance.money.subtitle.incomplete", revenue: "finance.revenue", margin: "finance.margin" },
};

function Row({ label, value, hint, strong }: { label: string; value: string; hint?: string | null; strong?: boolean }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: SPACE.md, fontSize: TYPE.small, fontWeight: strong ? 600 : 400 }}>
      <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>
        {label}
        {hint && <span style={{ color: K.muted, fontWeight: 400 }}> · {hint}</span>}
      </span>
      <span style={{ fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>{value}</span>
    </div>
  );
}

function marginTone(margin: string | null): "danger" | "success" | undefined {
  const value = Number(margin ?? 0);
  if (value < 0) return "danger";
  return value > 0 ? "success" : undefined;
}

export function MoneyTiles({ pnl, tr, m, locale }: Props & { locale: DateLocale }) {
  const top = headlineOf(pnl);
  const words = WORDS[top.basis];
  const known = top.margin_base !== null;
  return (
    <>
      <p style={{ margin: 0, paddingBottom: SPACE.md, fontSize: TYPE.small, color: K.muted }}>{fmt(tr(words.subtitle), { currency: pnl.base_currency })}</p>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: SPACE.sm }}>
        <KpiTile size="sm" testId="money-revenue" label={tr(words.revenue)} value={m(top.revenue_base)} />
        <KpiTile size="sm" testId="money-costs" label={tr("finance.costs")} value={m(top.cost_base)} />
        <KpiTile
          size="sm"
          testId="money-profit"
          label={tr(words.margin)}
          value={known ? m(top.margin_base) : tr("finance.notKnown")}
          valueTone={marginTone(top.margin_base)}
          hint={top.margin_pct !== null ? `${tr("finance.marginPct")} ${Number(top.margin_pct).toLocaleString(locale)} %` : undefined}
        />
        <KpiTile size="sm" testId="money-per-pax" label={tr("finance.perPax")} value={known ? m(top.margin_per_pax_base) : null} hint={`× ${pnl.pax}`} />
      </div>
    </>
  );
}

export function RevenueRows({ pnl, tr, m }: Props) {
  const top = headlineOf(pnl);
  return (
    <div style={{ display: "grid", gap: SPACE.sm }} data-testid="money-revenue-rows">
      <Row label={tr("finance.revenue.sales")} value={m(pnl.revenue.sales_base)} />
      <Row label={tr("finance.revenue.serviceFees")} value={m(pnl.revenue.service_fees_base)} />
      <Row label={tr("finance.revenue.cancellationFees")} value={m(pnl.revenue.cancellation_fees_base)} />
      <Row label={tr("finance.revenue.refunds")} value={`− ${m(pnl.revenue.refunds_base)}`} />
      {top.basis === "expected" && (
        <>
          <Row label={tr("finance.expected.invoiced")} value={m(pnl.revenue.total_base)} />
          <Row label={tr("finance.expected.open")} value={m(pnl.agreed?.open_base)} />
        </>
      )}
      <Row label={tr("finance.commissionIncome")} value={m(pnl.commission_income_base)} />
      <Row label={tr(WORDS[top.basis].revenue)} value={m(top.revenue_base)} strong />
      {top.basis === "incomplete" && <Row label={tr("finance.invoicedMinusCosts")} value={m(pnl.margin_base)} />}
    </div>
  );
}

export function CostRows({ pnl, tr, m }: Props) {
  const { costs } = pnl;
  const top = headlineOf(pnl);
  const planned = top.basis === "expected" ? Number(pnl.agreed?.planned_cost_base) : 0;
  return (
    <div style={{ display: "grid", gap: SPACE.sm }} data-testid="money-cost-rows">
      <Row
        label={tr("finance.cost.aa")}
        value={m(costs.aa_base)}
        hint={costs.aa_base !== costs.aa_quoted_base ? fmt(tr("finance.cost.aaQuoted"), { amount: m(costs.aa_quoted_base) }) : null}
      />
      <Row
        label={tr("finance.cost.agency")}
        value={m(costs.agency_base)}
        hint={costs.variance_base !== null ? fmt(tr("finance.cost.agencyPlanned"), { amount: m(costs.agency_planned_base) }) : null}
      />
      {costs.variance_base !== null && <Row label={tr("finance.cost.variance")} value={m(costs.variance_base)} />}
      <Row label={tr("finance.cost.cancellation")} value={m(costs.cancellation_base)} />
      <Row label={tr("finance.cost.departure")} value={m(costs.departure_base)} />
      <Row label={tr("finance.cost.partner")} value={m(costs.partner_commission_base)} />
      {planned > 0 && <Row label={tr("finance.expected.planned")} value={m(pnl.agreed?.planned_cost_base)} />}
      <Row label={tr("finance.costs")} value={m(top.cost_base)} strong />
    </div>
  );
}
