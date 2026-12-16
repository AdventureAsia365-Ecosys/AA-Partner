"""AA-1355: the trip card's headline profit while the agreed price is not fully invoiced, and the AA net of an accepted
builder version after AA's final price. Pure arithmetic and the reads on a scripted connection; the SQL runs on
PostgreSQL in ``tests/integration/test_aa1355_trip_money_api.py``.

The sample trip: accepted total 5,923.00 USD, AA's first net 4,737.67, AA's final net 5,205.21, deposit 1,776.90."""

from __future__ import annotations

import asyncio
import datetime as dt
import uuid
from decimal import Decimal as D
from typing import Any

import pytest

from app import margin
from app.finance import headline as card
from app.finance import pnl
from app.proposals import builder
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import FakeVault, tenant_ctx
from tests.unit.test_aa1068_finance import pnl_row
from tests.unit.test_builder_service import B1, B2, O1, O2, O3, P, _conn, _opt, _proposal

TRIP = uuid.UUID("00000000-0000-4000-8000-0000000013a5")
PROPOSAL = uuid.UUID("00000000-0000-4000-8000-0000000013b5")
TODAY = dt.date(2031, 3, 1)
TOTAL, DEPOSIT, FIRST_NET, FINAL_NET = D("5923.00"), D("1776.90"), D("4737.67"), D("5205.21")


def run(coro: Any) -> Any:
    return asyncio.run(coro)


def trip(**over: Any) -> dict[str, Any]:
    """A P&L row of the sample trip; the view's own sums follow from the parts."""
    row = pnl_row(
        stage="booked", pax=2, revenue_sales_base=DEPOSIT, revenue_service_fee_base=D(0), refunds_base=D(0),
        aa_cost_quoted_base=FINAL_NET, aa_cost_base=FINAL_NET, agency_cost_planned_base=D(0), agency_cost_base=D(0),
        cost_variance_base=D(0), lines_billed=0, cancellation_cost_base=D(0), departure_cost_base=D(0),
        commission_income_base=D(0), lines_confirmed=1, lines_planning=0, aa_lines_invoiced=0, aa_lines_mismatch=0,
    )  # fmt: skip
    row.update(over)
    revenue = (row["revenue_sales_base"] + row["revenue_service_fee_base"] + row["revenue_cancellation_fee_base"]
               - row["refunds_base"])  # fmt: skip
    cost = (row["aa_cost_base"] + row["agency_cost_base"] + row["cancellation_cost_base"] + row["departure_cost_base"]
            + row["partner_commission_base"])  # fmt: skip
    profit = revenue + row["commission_income_base"] - cost
    row.update(revenue_base=revenue, total_cost_base=cost, margin_base=profit,
               margin_pct=round(profit * 100 / revenue, 2) if revenue > 0 else None,
               margin_per_pax_base=round(profit / row["pax"], 2))  # fmt: skip
    return row


def deal(open_amount: str, open_base: str | None = "same", **over: Any) -> card.Agreed:
    base = D(open_amount) if open_base == "same" else None if open_base is None else D(open_base)
    return card.Agreed(**{"currency": "USD", "total_amount": TOTAL, "open_amount": D(open_amount), "open_base": base,
                          **over})  # fmt: skip


def top(v: dict[str, Any]) -> tuple[Any, ...]:
    h = v["headline"]
    return h["basis"], h["revenue_base"], h["margin_base"], h["margin_pct"]


def test_a_deposit_only_trip_shows_the_expected_profit_not_a_loss() -> None:
    v = pnl.view(trip(), deal("4146.10"))
    assert v["headline"] == {"basis": "expected", "revenue_base": "5923.00", "cost_base": "5205.21",
                             "margin_base": "717.79", "margin_pct": "12.12",
                             "margin_per_pax_base": "358.90"}  # fmt: skip
    assert v["agreed"]["total_amount"] == "5923.00" and v["agreed"]["open_base"] == "4146.10"
    # The invoiced basis stays readable on its own keys (the reports use it).
    assert v["revenue"]["total_base"] == "1776.90" and v["margin_base"] == "-3428.31" and v["margin_pct"] == "-192.94"
    assert v["notes"] == []


def test_partly_and_fully_invoiced() -> None:
    part = pnl.view(trip(revenue_sales_base=D("3776.90")), deal("2146.10"))
    assert top(part) == ("expected", "5923.00", "717.79", "12.12")
    full = pnl.view(trip(revenue_sales_base=TOTAL), deal("0"))
    assert top(full) == ("invoiced", "5923.00", "717.79", "12.12")
    assert full["headline"]["margin_base"] == full["margin_base"] and full["headline"]["margin_pct"] == "12.12"
    # A real loss on a fully invoiced trip is shown as a loss.
    assert top(pnl.view(trip(revenue_sales_base=TOTAL, aa_cost_base=D("6000")), deal("0")))[2] == "-77.00"


def test_an_extra_invoice_adds_to_the_agreed_total() -> None:
    fee = pnl.view(trip(revenue_service_fee_base=D("100")), deal("4146.10"))
    assert top(fee) == ("expected", "6023.00", "817.79", "13.58")
    adjusted = pnl.view(trip(revenue_sales_base=DEPOSIT + D("50")), deal("4146.10"))  # an adjustment is a sale
    assert top(adjusted)[1:3] == ("5973.00", "767.79")


def test_refunds_commission_and_the_other_costs_stay_in_the_expected_profit() -> None:
    v = pnl.view(trip(refunds_base=D("200"), partner_commission_base=D("100"), commission_income_base=D("30"),
                      departure_cost_base=D("45")), deal("4146.10"))  # fmt: skip
    assert top(v)[:3] == ("expected", "5723.00", "402.79")  # 5723 + 30 - (5205.21 + 100 + 45)


@pytest.mark.parametrize("over", [{"stage": "cancelled", "cancellation_charged": True}, {"stage": "cancelled"},
                                  {"stage": "lost"}])  # fmt: skip
def test_a_closed_trip_keeps_its_fee_and_costs(over: dict[str, Any]) -> None:
    row = trip(revenue_sales_base=D(0), revenue_cancellation_fee_base=D("500"), cancellation_cost_base=D("650"),
               aa_cost_base=D(0), **over)  # fmt: skip
    for agreed in (deal("4146.10"), None):
        assert top(pnl.view(row, agreed)) == ("invoiced", "500.00", "-150.00", "-30.00")


def test_without_an_agreed_total_a_shortfall_is_not_called_a_loss() -> None:
    v = pnl.view(trip())
    assert top(v) == ("incomplete", "1776.90", None, None) and v["headline"]["margin_per_pax_base"] is None
    assert v["notes"] == ["no_agreed_total"] and v["agreed"] is None and v["margin_base"] == "-3428.31"
    ahead = pnl.view(trip(revenue_sales_base=TOTAL))
    assert top(ahead) == ("invoiced", "5923.00", "717.79", "12.12") and ahead["notes"] == []


def test_lines_not_confirmed_yet_count_at_their_current_cost() -> None:
    """Accepted, the deposit not invoiced, AA not confirmed: the builder's first margin, not a 100 % profit."""
    row = trip(revenue_sales_base=D(0), aa_cost_base=D(0), lines_confirmed=0, lines_planning=1)
    v = pnl.view(row, deal("5923.00", planned_lines=1, planned_cost_base=FIRST_NET))
    assert top(v) == ("expected", "5923.00", "1185.33", "20.01") and v["notes"] == []
    other = pnl.view({**row, "lines_planning": 2}, deal("5923.00", planned_lines=1, planned_cost_base=FIRST_NET))
    assert other["notes"] == ["lines_planning"]  # a planning line outside the accepted proposal is named as before
    unknown = pnl.view(row, deal("5923.00", planned_no_cost=1))
    assert top(unknown)[:3] == ("incomplete", "0.00", None) and unknown["notes"] == ["no_costs"]
    nothing = pnl.view({**row, "lines_planning": 0}, deal("5923.00"))
    assert top(nothing)[0] == "incomplete" and nothing["notes"] == ["no_costs"]


def test_a_missing_exchange_rate_gives_no_profit() -> None:
    v = pnl.view(trip(), deal("4146.10", None, currency="VND"))
    assert top(v)[0] == "incomplete" and v["notes"] == ["agreed_unconverted"] and v["agreed"]["open_base"] is None
    # The deposit invoice itself has no rate: the view's own note says so, and no loss is shown.
    lost = pnl.view(trip(revenue_sales_base=D(0), revenue_unconverted=1), deal("0"))
    assert top(lost)[0] == "incomplete" and "revenue_unconverted" in lost["notes"]


def test_a_voided_payment_is_not_money_to_come() -> None:
    """The balance voided: billed again by an adjustment it counts once; not billed, the gap is not called a loss."""
    again = pnl.view(trip(revenue_sales_base=TOTAL), deal("0"))
    assert top(again) == ("invoiced", "5923.00", "717.79", "12.12")
    gone = pnl.view(trip(), deal("0", void_amount=D("4146.10")))
    assert top(gone) == ("incomplete", "1776.90", None, None) and gone["notes"] == ["schedule_voided"]
    # One instalment voided, the rest still to invoice.
    part = pnl.view(trip(), deal("1000", void_amount=D("3146.10")))
    assert top(part) == ("incomplete", "1776.90", None, None) and part["notes"] == ["schedule_voided"]
    # A profit without the voided part stays a profit, and a real loss on the full price stays a loss.
    ahead = pnl.view(trip(aa_cost_base=D("1000")), deal("0", void_amount=D("4146.10")))
    assert top(ahead)[:3] == ("invoiced", "1776.90", "776.90") and ahead["notes"] == []
    loss = pnl.view(trip(revenue_sales_base=TOTAL, aa_cost_base=D("6000")), deal("0"))
    assert top(loss)[2] == "-77.00" and loss["notes"] == []


def test_a_text_proposal_counts_every_line_not_confirmed_yet() -> None:
    """Agreed 5,923.00 as text, an agency transfer confirmed (100.00), the AA line still planning: no 98 % profit."""
    row = trip(revenue_sales_base=D(0), aa_cost_base=D(0), agency_cost_base=D("100"), lines_planning=1)
    v = pnl.view(row, deal("5923.00", planned_lines=1, planned_cost_base=FINAL_NET))
    assert top(v) == ("expected", "5923.00", "617.79", "10.43") and v["notes"] == []
    unknown = pnl.view(row, deal("5923.00", planned_no_cost=1))
    assert top(unknown)[0] == "incomplete" and unknown["notes"] == ["no_costs"]
    for kind, every in (("text", True), ("builder", False)):
        conn = _read(kind=kind)
        run(card.agreed(tenant_ctx(conn), TRIP, "USD"))
        assert conn.sql("AS lines_no_cost")[0][4] is every


def _read(
    currency: str = "USD", rest: str = "4146.10", tax: str = "0", rate: Any = D(1), kind: str = "builder"
) -> ScriptedConn:
    conn = ScriptedConn().on("FROM crm.v_trip_pnl WHERE trip_id", trip())
    conn.on("FROM crm.proposal p", {"proposal_id": PROPOSAL, "kind": kind, "currency": currency,
                                    "total_amount": TOTAL, "open_amount": D(rest), "void_amount": D(0),
                                    "tax_rate": D(tax)})  # fmt: skip
    conn.on("now() AT TIME ZONE", TODAY)
    conn.on("rate_date, fx_source", rate and {"rate": rate, "rate_date": TODAY, "fx_source": "manual",
                                              "stale_days": 0})  # fmt: skip
    conn.on("AS lines_no_cost", {"lines": 0, "lines_no_cost": 0, "cost_base": D(0)})
    return conn


def test_the_read_takes_the_rest_net_of_tax_at_todays_rate() -> None:
    conn = _read()
    assert run(pnl.trip_pnl(tenant_ctx(conn), TRIP))["headline"]["margin_base"] == "717.79"
    assert conn.sql("AS lines_no_cost") == [(TRIP, PROPOSAL, "USD", TODAY, False)]
    taxed = run(card.agreed(tenant_ctx(_read(tax="10")), TRIP, "USD"))
    assert taxed is not None and taxed.open_amount == D("4146.10") and taxed.open_base == D("3769.18")
    euro = run(card.agreed(tenant_ctx(_read("EUR", rate=D("1.1"))), TRIP, "USD"))
    assert euro is not None and euro.open_base == D("4560.71")
    assert run(card.agreed(tenant_ctx(_read("EUR", rate=None)), TRIP, "USD")).open_base is None
    done = _read(rest="0")
    assert run(card.agreed(tenant_ctx(done), TRIP, "USD")).open_amount == 0 and not done.sql("AS lines_no_cost")
    assert run(card.agreed(tenant_ctx(ScriptedConn()), TRIP, "USD")) is None


def test_the_margin_serializer_takes_every_profit_key_away() -> None:
    body = margin.strip_margin(pnl.view(trip(), deal("4146.10")))
    assert body["headline"] == {"basis": "expected", "revenue_base": "5923.00"}
    assert set(body["agreed"]) == {"currency", "total_amount", "open_amount", "open_base"}
    assert "costs" not in body and not [k for k in body if k.startswith(("margin", "commission"))]


# ── the builder header of an accepted version ────────────────────────────────────────────────────────────────────
def _version(status: str, lines: Any = None, **aa: Any) -> ScriptedConn:
    options = [
        _opt(O1, B1, "Homestay", "200"),
        _opt(O2, B1, "Invented valley tour", "5923", source="aa", availability="instant", net_amount=FIRST_NET,
             aa_tour_source_id="T-1", aa_component_id="tp:1", aa_component_kind="trip_plan", **aa),
        _opt(O3, B2, "Park fee", "45", pay_on_arrival=True),
    ]  # fmt: skip
    picked = [
        {"option_block_id": B1, "option_id": O2, "chosen_by": "client", "choose_later": False, "updated_at": None}
    ]
    conn = _conn(proposal=_proposal(status=status), options=options, picks=picked)
    conn.on("m.kind = 'cost'", [{"booking_line_id": O2, "amount": FINAL_NET}] if lines is None else lines)
    return conn


def _totals(conn: ScriptedConn, role: str = "agent") -> dict[str, Any]:
    return run(builder.view(tenant_ctx(conn, role=role), FakeVault(), P))["totals"]


def test_an_accepted_version_shows_the_final_aa_net() -> None:
    conn = _version("accepted")
    t = _totals(conn)
    assert (t["sell_total"], t["net_total"], t["margin_total"]) == ("5923.00", "5205.21", "717.79")
    assert (t["aa_net_sent"], t["aa_net_now"]) == ("4737.67", "5205.21")
    assert conn.sql("m.kind = 'cost'")[0][1] == [O2]  # the client's pick, not the block's default


def test_an_accepted_version_without_a_change_says_nothing() -> None:
    for lines in ([], [{"booking_line_id": O2, "amount": FIRST_NET}]):
        t = _totals(_version("accepted", lines))
        assert (t["net_total"], t["margin_total"]) == ("4737.67", "1185.33") and "aa_net_now" not in t


def test_a_sold_out_pick_fell_back_to_the_default_at_the_accept() -> None:
    conn = _version("accepted")
    conn.on("FROM crm.option o", [_opt(O1, B1, "Homestay", "200"), _opt(O2, B1, "Invented tour", "5923", source="aa",
            availability="sold_out", net_amount=FIRST_NET), _opt(O3, B2, "Park fee", "45",
            pay_on_arrival=True)])  # fmt: skip
    assert _totals(conn)["sell_total"] == "200.00" and not conn.sql("m.kind = 'cost'")


@pytest.mark.parametrize("status", ["draft", "published", "sent", "superseded"])
def test_other_versions_keep_the_price_they_were_made_with(status: str) -> None:
    conn = _version(status)
    t = _totals(conn)
    assert "aa_net_now" not in t and not conn.sql("m.kind = 'cost'")
    if status in ("published", "sent"):
        assert (t["net_total"], t["margin_total"]) == ("4737.67", "1185.33")


def test_the_assistant_gets_no_net_and_reads_no_line_cost() -> None:
    conn = _version("accepted")
    t = _totals(conn, role="assistant")
    assert not {"net_total", "margin_total", "aa_net_sent", "aa_net_now"} & set(t) and t["sell_total"] == "5923.00"
    assert not conn.sql("m.kind = 'cost'")
    assert margin.is_margin_key("aa_net_sent") and margin.is_margin_key("aa_net_now")
