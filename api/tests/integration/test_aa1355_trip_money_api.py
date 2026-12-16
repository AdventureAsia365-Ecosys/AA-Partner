"""AA-1355 on PostgreSQL with the RDS role shape, as crm_app: the trip card's headline profit and the builder header of
an accepted version, from the accept to the last invoice.

- Accepted, nothing invoiced, AA not confirmed: the expected profit counts the held AA lines at their current cost.
- AA's final price on one line moves the expected cost and the net of the accepted version (old to new); the stored
  version, its total and the client's page do not move.
- Only the deposit invoiced: still the expected profit, the invoices so far on their own key. A void invoice opens its
  part again; an extra (an adjustment) adds to the agreed total; all invoiced = the view's own numbers.
- A voided balance is not money to come: the gap is named, and an adjustment for the same amount counts once.
- A text proposal has no items: every line of the trip that is not confirmed yet is in the expected cost.
- A refused assistant; another agency sees nothing.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from decimal import Decimal as D
from typing import Any

import asyncpg
import pytest
import pytest_asyncio

from app.errors import Forbidden, NotFound
from app.finance import pnl
from app.invoices import service as invoices
from app.ledger import lines, suppliers
from app.permissions import Action
from app.proposals import builder
from app.proposals import public as page
from app.proposals import service as proposals
from app.tenancy import system_tx, tenant_tx
from app.vault import Vault
from tests.integration.test_aa1067_retail_payments_api import _accepted_text
from tests.integration.test_builder_api import _setup
from tests.integration.test_client_proposal_api import _accept, _hold, _pick, _pid, _raw, _sent
from tests.integration.test_lifecycle_api import _setup as _text_setup
from tests.integration.test_proposal_confirm_api import _accepted, _sync

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

VERSION_SQL = "SELECT to_jsonb(p) - 'view_count' - 'last_viewed_at' AS v FROM crm.proposal p WHERE proposal_id = $1"


@pytest_asyncio.fixture(autouse=True)
async def _no_catalog_row_left(admin: asyncpg.Connection) -> AsyncIterator[None]:
    yield
    await admin.execute("DELETE FROM crm.aa_catalog_tour WHERE source_id = 'T-950'")


async def _card(pool: asyncpg.Pool, s: dict[str, Any]) -> dict[str, Any]:
    async with tenant_tx(pool, s["who"]["agent"], s["tenant"], action=Action.VIEW_MARGIN) as ctx:
        return await pnl.trip_pnl(ctx, s["trip"])


async def _totals(pool: asyncpg.Pool, s: dict[str, Any], role: str = "agent") -> dict[str, Any]:
    async with tenant_tx(pool, s["who"][role], s["tenant"]) as ctx:
        return (await builder.view(ctx, Vault(s["keys"], ctx), _pid(s["v"])))["totals"]


async def _schedule(pool: asyncpg.Pool, s: dict[str, Any]) -> dict[str, uuid.UUID]:
    rows = await _raw(pool, s, "SELECT kind, schedule_id FROM crm.payment_schedule WHERE trip_id = $1", s["trip"])
    return {r["kind"]: r["schedule_id"] for r in rows}


async def _bill(pool: asyncpg.Pool, s: dict[str, Any], schedule_id: uuid.UUID) -> uuid.UUID:
    async with tenant_tx(pool, s["who"]["owner"], s["tenant"]) as ctx:
        draft = await invoices.create_from_schedule(ctx, s["trip"], schedule_id)
        await invoices.issue(ctx, uuid.UUID(draft["invoice_id"]))
    return uuid.UUID(draft["invoice_id"])


async def _aa_line_ids(pool: asyncpg.Pool, s: dict[str, Any]) -> list[uuid.UUID]:
    rows = await _raw(pool, s, "SELECT booking_line_id FROM crm.booking_line WHERE trip_id = $1 AND supplier_kind = "
                      "'aa' ORDER BY booking_line_id", s["trip"])  # fmt: skip
    return [r["booking_line_id"] for r in rows]


async def _final_price(pool: asyncpg.Pool, s: dict[str, Any], line: uuid.UUID, amount: str) -> None:
    """AA's final price on one line, through the writer app.booking.final_quote uses."""
    async with system_tx(pool, s["tenant"], actor="job:crm_booking_sync") as ctx:
        await ctx.conn.fetchval(
            "SELECT crm.booking_line_aa_money($1, 'cost', $2, 'USD', 1, current_date)", line, D(amount)
        )


async def _adjust(pool: asyncpg.Pool, s: dict[str, Any], amount: str) -> None:
    async with tenant_tx(pool, s["who"]["owner"], s["tenant"]) as ctx:
        draft = await invoices.create_typed(
            ctx, s["trip"], kind="adjustment", currency="USD",
            lines=[{"description": "Extra", "quantity": "1", "unit_amount": amount}],
        )  # fmt: skip
        await invoices.issue(ctx, uuid.UUID(draft["invoice_id"]))


async def _void_row(pool: asyncpg.Pool, s: dict[str, Any], schedule_id: uuid.UUID) -> None:
    async with tenant_tx(pool, s["who"]["owner"], s["tenant"]) as ctx:
        await proposals.void(ctx, schedule_id)


async def _own_line(pool: asyncpg.Pool, s: dict[str, Any], title: str, cost: str | None) -> uuid.UUID:
    """A planning line of the agency's own supplier, not from a proposal."""
    async with tenant_tx(pool, s["who"]["agent"], s["tenant"]) as ctx:
        if "supplier" not in s:
            made = await suppliers.create_supplier(
                ctx, Vault(s["keys"], ctx), {"name": "Invented Flights", "category": "flight"}
            )
            s["supplier"] = uuid.UUID(made["agency_supplier_id"])
        body = {"category": "flight", "agency_supplier_id": s["supplier"], "title": title, "confirmation_no": "IT-1"}
        line = uuid.UUID((await lines.create_line(ctx, s["trip"], body))["booking_line_id"])
        if cost is not None:
            await _cost(ctx, line, cost)
    return line


async def _cost(ctx: Any, line: uuid.UUID, cost: str) -> None:
    price = {"amount": cost, "currency": "USD"}
    await lines.put_money(ctx, line, {"cost": price, "sell": price})


async def _confirm(pool: asyncpg.Pool, s: dict[str, Any], line: uuid.UUID) -> None:
    async with tenant_tx(pool, s["who"]["agent"], s["tenant"]) as ctx:
        await lines.confirm(ctx, line)


def _head(card: dict[str, Any]) -> tuple[Any, ...]:
    h = card["headline"]
    return h["basis"], h["revenue_base"], h["cost_base"], h["margin_base"]


async def test_the_headline_from_the_accept_to_the_last_invoice(app_pool: asyncpg.Pool) -> None:
    s = await _accepted(app_pool, dinner_net=D("40"))  # sells 1,760: lodging 1,000, AA 500 + 200, dinner 60
    await _sync(app_pool, s)
    first = await _totals(app_pool, s)
    net = D(first["net_total"])  # AA 300 + 300, the dinner 40, the lodging
    assert first["sell_total"] == "1760.00" and "aa_net_now" not in first
    card = await _card(app_pool, s)
    assert _head(card) == ("expected", "1760.00", str(net), str(D("1760.00") - net)) and card["notes"] == []
    assert card["agreed"]["planned_cost_base"] == str(net) and card["margin_base"] == "0.00"

    line = (await _aa_line_ids(app_pool, s))[0]
    stored = await _raw(app_pool, s, VERSION_SQL, _pid(s["v"]))
    client = await page.read(app_pool, s["keys"], s["token"])
    await _final_price(app_pool, s, line, "367.54")
    moved = await _totals(app_pool, s)
    assert moved["net_total"] == str(net + D("67.54")) and moved["sell_total"] == "1760.00"
    assert moved["margin_total"] == str(D("1760.00") - net - D("67.54"))
    assert (moved["aa_net_sent"], moved["aa_net_now"]) == ("600.00", "667.54")
    assert await _raw(app_pool, s, VERSION_SQL, _pid(s["v"])) == stored
    after = await page.read(app_pool, s["keys"], s["token"])
    assert (after["totals"], after["price_hash"]) == (client["totals"], client["price_hash"])
    seen = await _totals(app_pool, s, "assistant")
    assert not {"net_total", "margin_total", "aa_net_sent", "aa_net_now"} & set(seen)

    profit = str(D("1760.00") - net - D("67.54"))
    rows = await _schedule(app_pool, s)
    deposit = await _bill(app_pool, s, rows["deposit"])
    card = await _card(app_pool, s)
    assert card["revenue"]["total_base"] == "528.00" and card["agreed"]["open_amount"] == "1232.00"
    assert _head(card)[0::3] == ("expected", profit) and card["headline"]["revenue_base"] == "1760.00"
    async with tenant_tx(app_pool, s["who"]["owner"], s["tenant"]) as ctx:
        await invoices.void(ctx, deposit, "wrong date")
    card = await _card(app_pool, s)
    assert card["revenue"]["total_base"] == "0.00" and _head(card)[0::3] == ("expected", profit)

    await _adjust(app_pool, s, "50")  # an extra outside the agreed total
    card = await _card(app_pool, s)
    assert card["headline"]["revenue_base"] == "1810.00" and _head(card)[3] == str(D(profit) + 50)

    for schedule_id in rows.values():
        await _bill(app_pool, s, schedule_id)
    card = await _card(app_pool, s)
    assert _head(card) == ("invoiced", "1810.00", card["costs"]["total_base"], card["margin_base"])
    assert card["agreed"]["open_amount"] == "0.00" and card["revenue"]["total_base"] == "1810.00"

    with pytest.raises(Forbidden):
        async with tenant_tx(app_pool, s["who"]["assistant"], s["tenant"], action=Action.VIEW_MARGIN):
            pass
    other = await _setup(app_pool)
    with pytest.raises(NotFound):
        await _card(app_pool, {**other, "trip": s["trip"]})


async def test_the_accepted_header_follows_the_clients_pick(app_pool: asyncpg.Pool) -> None:
    """The client swapped a lodge for one 40 dearer: the accepted header shows the total the client accepted."""
    s = await _sent(app_pool, dinner_net=D("40"))
    await _pick(app_pool, s, "Riverside 1")
    _, out = await _hold(app_pool, s)
    assert (await _accept(app_pool, s, out["page"]))["status"] == "accepted"
    await _sync(app_pool, s)
    totals = await _totals(app_pool, s)
    agreed = (await _card(app_pool, s))["agreed"]
    assert totals["sell_total"] == agreed["total_amount"] == "1600.00"
    assert agreed["planned_cost_base"] == totals["net_total"]


async def test_a_voided_balance_billed_by_an_adjustment_counts_once(app_pool: asyncpg.Pool) -> None:
    """Agreed 1,000 as text (deposit 300, balance 700), one flight of 800 confirmed."""
    s = await _text_setup(app_pool)
    await _accepted_text(app_pool, s)
    await _confirm(app_pool, s, await _own_line(app_pool, s, "Charter flight", "800"))
    rows = await _schedule(app_pool, s)
    await _bill(app_pool, s, rows["deposit"])
    assert _head(await _card(app_pool, s)) == ("expected", "1000.00", "800.00", "200.00")

    await _void_row(app_pool, s, rows["balance"])
    card = await _card(app_pool, s)
    assert card["agreed"]["open_amount"] == "0.00" and card["agreed"]["total_amount"] == "1000.00"
    assert _head(card) == ("incomplete", "300.00", "800.00", None) and card["notes"] == ["schedule_voided"]

    await _adjust(app_pool, s, "100")  # part of the voided amount only
    card = await _card(app_pool, s)
    assert _head(card) == ("incomplete", "400.00", "800.00", None) and card["notes"] == ["schedule_voided"]
    await _adjust(app_pool, s, "600")
    card = await _card(app_pool, s)
    assert _head(card) == ("invoiced", "1000.00", "800.00", "200.00") and card["notes"] == []


async def test_a_text_proposal_counts_every_planning_line(app_pool: asyncpg.Pool) -> None:
    s = await _text_setup(app_pool)
    await _accepted_text(app_pool, s)
    await _confirm(app_pool, s, await _own_line(app_pool, s, "Domestic flight", "40"))
    back = await _own_line(app_pool, s, "Return flight", None)
    card = await _card(app_pool, s)
    assert _head(card) == ("incomplete", "0.00", "40.00", None) and card["notes"] == ["no_costs"]
    async with tenant_tx(app_pool, s["who"]["agent"], s["tenant"]) as ctx:
        await _cost(ctx, back, "700")
    card = await _card(app_pool, s)
    assert _head(card) == ("expected", "1000.00", "740.00", "260.00") and card["notes"] == []
    assert card["agreed"]["planned_cost_base"] == "700.00"

    # The deposit marked paid without an invoice stays in the part still to invoice: the view counts invoices only.
    rows = await _schedule(app_pool, s)
    async with tenant_tx(app_pool, s["who"]["owner"], s["tenant"]) as ctx:
        await proposals.mark_paid(ctx, Vault(s["keys"], ctx), rows["deposit"], received_on=None, method="cash")
    await _confirm(app_pool, s, back)
    card = await _card(app_pool, s)
    assert _head(card) == ("expected", "1000.00", "740.00", "260.00")
    assert card["agreed"]["open_amount"] == "1000.00" and card["agreed"]["planned_cost_base"] == "0.00"
