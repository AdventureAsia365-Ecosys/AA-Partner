"""AA-1334 on PostgreSQL: the receivables aging (buckets, balances per currency, counts), the ledger a page of trips at
a time with its search, and the client name of a refund request."""

from __future__ import annotations

import datetime as dt
import uuid
from decimal import Decimal
from typing import Any

import asyncpg
import pytest

import app.proposals.builder  # noqa: F401 (first: app.payments.service alone meets an import cycle)
from app.errors import Invalid
from app.invoices import service as invoices
from app.ledger import by_trip, fx, lines, suppliers
from app.payments import service as payments
from app.tenancy import tenant_tx
from app.vault import Vault
from tests.integration.test_crm005_intake import _agency
from tests.integration.test_invoices_api import _accepted, _as
from tests.integration.test_ledger_api import _setup

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]


async def _issue(pool: asyncpg.Pool, s: dict[str, Any], amount: str, due_in: int, currency: str = "USD") -> str:
    """An issued invoice due ``due_in`` days from the agency's today (an issue never takes a past due day)."""

    async def make(ctx: Any) -> str:
        due = await fx.agency_today(ctx) + dt.timedelta(days=due_in)
        draft = await invoices.create_typed(
            ctx, s["trip"], kind="adjustment", currency=currency,
            lines=[{"description": "Extra", "quantity": Decimal(1), "unit_amount": Decimal(amount)}],
            memo=None, due_on=due, include_trip_lines=False,
        )  # fmt: skip
        await invoices.issue(ctx, uuid.UUID(draft["invoice_id"]))
        return str(draft["invoice_id"])

    return str(await _as(pool, s, "agent", make))


async def test_the_aging_of_the_receivables(app_pool: asyncpg.Pool, monkeypatch: pytest.MonkeyPatch) -> None:
    """Issued now with due days ahead, read 100 days later."""
    ahead = 100
    s = await _accepted(app_pool)
    today_due = await _issue(app_pool, s, "100", ahead)
    day_30 = await _issue(app_pool, s, "40", ahead - 30)
    day_31 = await _issue(app_pool, s, "50", ahead - 31)
    in_euro = await _issue(app_pool, s, "20", ahead - 31, "EUR")
    day_91 = await _issue(app_pool, s, "60", ahead - 91)
    # A part payment: the bucket holds what is still owed, not the total.
    await _as(app_pool, s, "agent", lambda ctx: payments.record_payment(
        ctx, Vault(s["keys"], ctx), uuid.UUID(day_31), amount=Decimal("15"), method="cash",
        received_on=None))  # fmt: skip
    void = await _issue(app_pool, s, "999", ahead - 31)
    await _as(app_pool, s, "agent", lambda ctx: invoices.void(ctx, uuid.UUID(void), "Raised twice"))
    real_today = fx.agency_today

    async def later(ctx: Any) -> dt.date:
        return await real_today(ctx) + dt.timedelta(days=ahead)

    monkeypatch.setattr(fx, "agency_today", later)

    whole = await _as(app_pool, s, "assistant", lambda ctx: invoices.receivables(ctx, None))
    got = {b["key"]: (b["count"], [(t["currency"], t["amount"]) for t in b["totals"]]) for b in whole["aging"]}
    assert got["d1"] == (1, [("USD", "40.00")]) and got["d61"] == (0, [])
    assert got["d31"] == (2, [("EUR", "20.00"), ("USD", "35.00")])
    assert got["d91"] == (1, [("USD", "60.00")])
    assert whole["counts"]["unpaid"] == len(whole["invoices"]) == sum(b["count"] for b in whole["aging"])
    assert whole["counts"]["void"] == 1 and not whole["truncated"]
    # Each bucket lists what it counted, and nothing else.
    listed: dict[str, set[str]] = {}
    for bucket in whole["aging"]:
        view = await _as(app_pool, s, "agent", lambda ctx, k=bucket["key"]: invoices.receivables(ctx, None, k))
        listed[bucket["key"]] = {i["invoice_id"] for i in view["invoices"]}
        assert len(view["invoices"]) == bucket["count"]
        assert all(i["overdue"] == (bucket["key"] != "not_due") for i in view["invoices"])
    assert today_due in listed["not_due"] and listed["d1"] == {day_30}
    assert listed["d31"] == {day_31, in_euro} and listed["d91"] == {day_91}
    with pytest.raises(Invalid):
        await _as(app_pool, s, "agent", lambda ctx: invoices.receivables(ctx, None, "d2"))

    other_tenant, people = await _agency(app_pool, "owner")
    async with tenant_tx(app_pool, people[0][0], other_tenant) as ctx:
        empty = await invoices.receivables(ctx, None)
    assert empty["counts"]["unpaid"] == 0 and all(b["count"] == 0 for b in empty["aging"])


async def test_a_refund_request_names_the_client(app_pool: asyncpg.Pool) -> None:
    s = await _accepted(app_pool)
    invoice = await _issue(app_pool, s, "100", 3)
    paid = await _as(app_pool, s, "agent", lambda ctx: payments.record_payment(
        ctx, Vault(s["keys"], ctx), uuid.UUID(invoice), amount=Decimal("100"), method="cash",
        received_on=None))  # fmt: skip
    payment = uuid.UUID(paid["invoice"]["payments"][0]["payment_id"])
    await _as(app_pool, s, "agent", lambda ctx: payments.request_refund(
        ctx, payment, amount=Decimal("30"), reason="Shortened"))  # fmt: skip
    out = await _as(app_pool, s, "owner", lambda ctx: payments.list_refunds(ctx, None, Vault(s["keys"], ctx)))
    assert [(r["client_name"], r["amount"]) for r in out["refund_requests"]] == [("Grace Lee", "30.00")]


async def test_the_ledger_by_trip(app_pool: asyncpg.Pool) -> None:
    s = await _setup(app_pool)
    owner, tenant = s["who"]["owner"], s["tenant"]
    titles = {"past": "Lantern walk", "next": "River week", "later": "Hill 100% loop", "undated": "Open plan"}
    trips = {k: uuid.uuid4() for k in titles}
    async with app_pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant))
        await conn.execute("SELECT set_config('app.actor', 'seed:test', true)")
        for key, trip in trips.items():
            await conn.execute(
                "INSERT INTO crm.trip (trip_id, title, stage, waiting_on) VALUES ($1, $2, 'booked', 'none')",
                trip, titles[key],
            )  # fmt: skip
    async with tenant_tx(app_pool, owner, tenant) as ctx:
        today = await fx.agency_today(ctx)
        made = await suppliers.create_supplier(ctx, Vault(s["keys"], ctx), {"name": "Blue Heron Rail"})
        rail = uuid.UUID(made["agency_supplier_id"])

        async def line(trip: str, title: str, day: int | None) -> uuid.UUID:
            row = await lines.create_line(ctx, trips[trip], {
                "category": "flight", "agency_supplier_id": rail, "title": title,
                "service_from": None if day is None else today + dt.timedelta(days=day),
            })  # fmt: skip
            return uuid.UUID(row["booking_line_id"])

        await line("later", "Seat B", 40)
        await line("undated", "Seat U", None)
        await line("past", "Seat P", -10)
        await line("next", "Seat N2", 6)
        await line("next", "Seat N1", 5)
        await lines.cancel(ctx, await line("later", "Seat C", 41))

    async def page(role: str = "owner", **over: Any) -> dict[str, Any]:
        args = {"status": "active", "q": None, "date_from": None, "date_to": None, "number": 1, "size": 25, **over}
        async with tenant_tx(app_pool, s["who"][role], tenant) as ctx:
            return await by_trip.page(ctx, **args)

    first = await page()
    assert [x["title"] for x in first["lines"]] == ["Seat N1", "Seat N2", "Seat B", "Seat U", "Seat P"]
    assert first["trips"] == 4 and first["counts"]["active"] == 5 and first["counts"]["cancelled"] == 1
    assert first["counts"]["all"] == 6 and "totals" in first and "totals" not in await page("assistant")
    second = await page(number=2, size=3)
    assert [x["title"] for x in second["lines"]] == ["Seat P"] and second["trips"] == 4
    assert [x["title"] for x in (await page(status="cancelled"))["lines"]] == ["Seat C"]
    assert (await page(number=9))["lines"] == [] and (await page(number=9))["trips"] == 4
    # The search: the trip, the item, the supplier; a wildcard is a character.
    assert {x["trip_title"] for x in (await page(q="river"))["lines"]} == {"River week"}
    assert [x["title"] for x in (await page(q="seat p"))["lines"]] == ["Seat P"]
    assert (await page(q="heron"))["trips"] == 4
    assert {x["trip_title"] for x in (await page(q="100%"))["lines"]} == {"Hill 100% loop"}
    assert (await page(q="%"))["trips"] == 1 and (await page(q="river"))["counts"]["cancelled"] == 0
