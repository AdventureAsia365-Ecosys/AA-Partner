"""The trip card's headline profit (AA-1355): like with like while the agreed price is not fully invoiced.

``crm.v_trip_pnl`` sets issued invoices against the whole booked cost. That is right for the accounts, but on a trip
with only its deposit invoiced it reads as a loss. The Money card therefore opens with one of three headlines
(``basis``):

- ``expected``: the trip has an accepted proposal (one at most, ``proposal_one_accepted_uq``) and part of its total is
  not invoiced yet. Revenue = the invoices so far (extras included, refunds taken off) + the part still to invoice;
  cost = the booked costs + the current cost of the accepted proposal's lines that are not confirmed yet.
- ``invoiced``: everything agreed is invoiced, or no agreed total exists, or the trip is lost or cancelled: exactly the
  numbers of the view (a cancelled trip keeps its cancellation charge, fees and refunds).
- ``incomplete``: the profit is not known, so none is given: no accepted proposal while the invoices are below the
  costs, an amount without an exchange rate, or an agreed item with no cost recorded yet. ``notes`` says which.

The part still to invoice is the accepted total minus the issued invoices **of its payment schedule** (deposit,
instalments, balance). A service fee or an adjustment is not part of the agreed total, so it adds to it; an invoice of
the schedule is never counted twice. The accepted total includes tax: the rest is taken net at the agency's invoice tax
rate (what the next invoice of the schedule will use) and converted at today's rate.

The reports (profit cube, departures, CSV) stay on the invoiced basis of the view.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from app.invoices.service import tax_split
from app.ledger import fx
from app.tenancy import TenantContext

CENT = Decimal("0.01")
EXPECTED, INVOICED, INCOMPLETE = "expected", "invoiced", "incomplete"
# A trip that will not bill the rest of its agreed total.
CLOSED_STAGES = ("lost", "cancelled")

# The issued statuses are those of crm.v_trip_pnl (crm-056).
AGREED_SQL = """
SELECT p.proposal_id, p.currency::text AS currency, COALESCE(p.accepted_total_amount, p.total_amount) AS total_amount,
       COALESCE((SELECT sum(i.total_amount) FROM crm.invoice i
                  WHERE i.trip_id = p.trip_id AND i.proposal_id = p.proposal_id AND i.schedule_id IS NOT NULL
                    AND i.deleted_at IS NULL AND i.issued_at IS NOT NULL
                    AND i.status IN ('open', 'payment_claimed', 'paid', 'paid_unfulfillable')), 0) AS invoiced_amount,
       COALESCE((SELECT s.invoice_tax_rate FROM crm.tenant_settings s), 0) AS tax_rate
  FROM crm.proposal p
 WHERE p.trip_id = $1 AND p.status = 'accepted' AND p.deleted_at IS NULL
"""
# The accepted proposal's lines that are not confirmed yet: an AA line has the id of its option, an agency line names
# it. The view counts confirmed lines only. A cost not frozen in today's base currency is converted at today's rate. An
# item the client pays on arrival is outside the agreed total, so its cost is not set against it (as in the builder).
PLANNED_SQL = """
SELECT count(*) FILTER (WHERE c.cost_base IS NOT NULL OR l.collect = 'on_arrival')::int AS lines,
       count(*) FILTER (WHERE c.cost_base IS NULL AND l.collect <> 'on_arrival')::int AS lines_no_cost,
       COALESCE(sum(c.cost_base) FILTER (WHERE l.collect <> 'on_arrival'), 0) AS cost_base
  FROM crm.booking_line l
  JOIN crm.option o ON o.proposal_id = $2
                   AND o.option_id = CASE WHEN l.supplier_kind = 'aa' THEN l.booking_line_id ELSE l.option_id END
  LEFT JOIN LATERAL (
        SELECT CASE WHEN m.fx_rate IS NOT NULL AND m.base_currency::text = $3::text THEN m.amount_base
                    ELSE round(m.amount * r.rate, 2) END AS cost_base
          FROM crm.v_booking_line_money_current m
          LEFT JOIN LATERAL crm.fx_resolve(m.currency::text, $3::text, $4) r ON true
         WHERE m.booking_line_id = l.booking_line_id AND m.kind = 'cost'
       ) c ON true
 WHERE l.trip_id = $1 AND l.status IN ('planning', 'requested') AND l.deleted_at IS NULL
"""


@dataclass(frozen=True)
class Agreed:
    """The accepted proposal's total and the part not invoiced yet. ``open_base`` is net of tax in the base currency
    (None = no exchange rate). ``planned_*``: its lines that are not confirmed yet (``planned_no_cost``: those whose
    cost is not known)."""

    currency: str
    total_amount: Decimal
    open_amount: Decimal
    open_base: Decimal | None
    planned_lines: int = 0
    planned_no_cost: int = 0
    planned_cost_base: Decimal = Decimal(0)


def _money(value: Any) -> str:
    return str(Decimal(value).quantize(CENT, rounding=ROUND_HALF_UP))


async def agreed(ctx: TenantContext, trip_id: uuid.UUID, base_currency: str) -> Agreed | None:
    """The trip's agreed total, or None without an accepted proposal."""
    row = await ctx.conn.fetchrow(AGREED_SQL, trip_id)
    if row is None:
        return None
    currency, total = row["currency"], Decimal(row["total_amount"])
    rest = max(total - Decimal(row["invoiced_amount"]), Decimal(0))
    if rest == 0:
        return Agreed(currency, total, rest, Decimal(0))
    today = await fx.agency_today(ctx)
    net = tax_split(rest, Decimal(row["tax_rate"]), True)[0]
    rate = await fx.resolve(ctx, currency, base_currency, today)
    planned = await ctx.conn.fetchrow(PLANNED_SQL, trip_id, row["proposal_id"], base_currency, today)
    return Agreed(
        currency,
        total,
        rest,
        None if rate is None else (net * rate.rate).quantize(CENT, rounding=ROUND_HALF_UP),
        int(planned["lines"]),
        int(planned["lines_no_cost"]),
        Decimal(planned["cost_base"]),
    )


def headline(row: Any, deal: Agreed | None) -> tuple[dict[str, Any], list[str]]:
    """(the card's headline, what is missing as note codes) from one ``crm.v_trip_pnl`` row."""
    revenue, cost = Decimal(row["revenue_base"]), Decimal(row["total_cost_base"])
    margin = Decimal(row["margin_base"])
    pct, per_pax = row["margin_pct"], row["margin_per_pax_base"]
    basis, missing = INVOICED, []
    live = row["stage"] not in CLOSED_STAGES and not row["cancellation_charged"]
    if live and deal is not None and deal.open_amount > 0:
        if deal.open_base is None:
            missing.append("agreed_unconverted")
        else:
            basis = EXPECTED
            revenue += deal.open_base
            cost += deal.planned_cost_base
            margin = revenue + Decimal(row["commission_income_base"]) - cost
            pct = margin * 100 / revenue if revenue > 0 else None
            per_pax = margin / row["pax"]
            supplied = Decimal(row["aa_cost_base"]) + Decimal(row["agency_cost_base"]) + deal.planned_cost_base
            if supplied == 0 or deal.planned_no_cost:
                missing.append("no_costs")
    elif live and deal is None and margin < 0:
        missing.append("no_agreed_total")
    # An invoice without a rate is already named by the view's own note (revenue_unconverted).
    if missing or (live and margin < 0 and row["revenue_unconverted"] > 0):
        basis, margin, pct, per_pax = INCOMPLETE, None, None, None
        revenue, cost = Decimal(row["revenue_base"]), Decimal(row["total_cost_base"])
    return {
        "basis": basis,
        "revenue_base": _money(revenue),
        "cost_base": _money(cost),
        "margin_base": None if margin is None else _money(margin),
        "margin_pct": None if pct is None else _money(pct),
        "margin_per_pax_base": None if per_pax is None else _money(per_pax),
    }, missing


def agreed_view(deal: Agreed | None) -> dict[str, Any] | None:
    if deal is None:
        return None
    return {
        "currency": deal.currency,
        "total_amount": _money(deal.total_amount),
        "open_amount": _money(deal.open_amount),
        "open_base": None if deal.open_base is None else _money(deal.open_base),
        "planned_cost_base": _money(deal.planned_cost_base),
    }
