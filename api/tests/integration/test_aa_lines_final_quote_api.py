"""AA-1359 (Jira PR-33 rule R3, crm-094, contract booking.b2b.v1 1.18) end to end on PostgreSQL with the RDS role shape,
as crm_app, against the in-memory Booking (``tests/aa_fakes.py``):

- a held AA line whose final price (from AA's suppliers' confirmed nets) is higher: it applies at once (business
  owner decision D4b = C): the feed's ``hold.final_quote`` marks the line and rings the trip owner's bell once, and the
  refresh moves the line's hash and AA cost and stores both prices and the change (``b2b_*`` keys: stripped for the
  assistant); confirm stays offered, no accept / decline;
- a repeated event rings no second bell;
- a lower final price applies the same way;
- the legal guard: a rise after the hold above Booking's policy value gives the agency a free cancel, kept on the line
  (the rise is ``b2b_*``), and the trip owner's bell rings once for it (``booking.aa_free_cancel``).

Sorts after ``test_aa_lines_api`` (CI shards keep path order) and runs only its own agency's sync step, with its own
catalog row, like ``test_aa_supplier_state_api``.
"""

from __future__ import annotations

import uuid
from collections import Counter
from typing import Any

import asyncpg
import pytest

from app.booking import aa_lines, sync
from app.margin import is_margin_key
from app.tenancy import tenant_tx
from tests.aa_fakes import FakeBooking, booking_client
from tests.integration.test_aa_lines_api import _body as _aa_body
from tests.integration.test_aa_lines_api import _line, _scalar
from tests.integration.test_aa_lines_api import _setup as _aa_setup

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

TOUR = "T-1359"  # our own catalog row (the AA lines tests retire T-100)


async def _sync(pool: asyncpg.Pool, fake: FakeBooking, tenant: uuid.UUID) -> None:
    await sync.BookingSync(booking_client(fake)).run_agency(pool, tenant, Counter(), feed=True)


async def _held(pool: asyncpg.Pool, fake: FakeBooking) -> tuple[dict[str, Any], uuid.UUID, str]:
    s = await _aa_setup(pool)
    async with pool.acquire() as conn:
        await conn.execute(
            "INSERT INTO crm.aa_catalog_tour (source_id, title, country_code, duration_days, served_state) "
            "VALUES ($1, 'Invented Valley 3 days', 'VN', 3, 'served') "
            "ON CONFLICT (source_system, source_id) DO UPDATE SET served_state = 'served'",
            TOUR,
        )
    async with tenant_tx(pool, s["who"]["agent"], s["tenant"]) as ctx:
        made = await aa_lines.request_line(ctx, s["trip"], _aa_body(tour_source_id=TOUR))
    line_id = uuid.UUID(made["booking_line_id"])
    await _sync(pool, fake, s["tenant"])
    async with tenant_tx(pool, s["who"]["agent"], s["tenant"]) as ctx:
        await aa_lines.ask(ctx, line_id, "hold")
    await _sync(pool, fake, s["tenant"])
    held = await _line(pool, s, line_id)
    assert held["aa"]["sub_status"] == "held"
    return s, line_id, held["aa"]["hold_id"]


async def _price_hash(pool: asyncpg.Pool, s: dict[str, Any], line_id: uuid.UUID) -> str:
    return await _scalar(pool, s["tenant"], "SELECT aa_price_hash FROM crm.booking_line WHERE booking_line_id = $1",
                         line_id)  # fmt: skip


async def _final_event(pool: asyncpg.Pool, fake: FakeBooking, s: dict[str, Any], hold_id: str, status: str) -> None:
    fake.add_event("hold.final_quote", hold_id=hold_id, quote_id=f"fq-{hold_id}", final_status=status)
    await _sync(pool, fake, s["tenant"])  # the feed marks the line and queues its refresh
    await _sync(pool, fake, s["tenant"])  # the refresh reads the hold


async def _bells(pool: asyncpg.Pool, s: dict[str, Any], name: str = "booking.aa_final_price") -> list[str]:
    async with tenant_tx(pool, s["who"]["agent"], s["tenant"]) as ctx:
        rows = await ctx.conn.fetch(
            "SELECT name FROM crm.metric_event WHERE trip_id = $1 AND name = $2 AND bell_member_id IS NOT NULL",
            s["trip"],
            name,
        )
    return [r["name"] for r in rows]


async def test_a_higher_final_price_applies_at_once_and_the_agency_is_told(app_pool: asyncpg.Pool) -> None:
    fake = FakeBooking()
    s, line_id, hold_id = await _held(app_pool, fake)
    first_hash = await _price_hash(app_pool, s, line_id)
    final_hash = fake.price_again(hold_id, "1100.00")
    await _final_event(app_pool, fake, s, hold_id, "applied")

    applied = await _line(app_pool, s, line_id)
    assert applied["aa"]["final"] == {"status": "applied", "direction": "higher", "b2b_price": "1100.00",
                                      "b2b_provisional_price": "1000.00", "b2b_change": "100.00",
                                      "currency": "USD", "free_cancel": False, "b2b_increase_pct": "10",
                                      "free_cancel_above_pct": "8"}  # fmt: skip
    assert applied["money"]["cost"]["amount"] == "1100.00"  # it applied at once, nothing to decide
    assert await _price_hash(app_pool, s, line_id) == final_hash != first_hash
    assert not {"accept_final", "decline_final"} & set(applied["aa"]["actions"])
    # the amounts are B2B prices: the margin serializer strips them for the assistant (keys b2b_*)
    assert {k for k in applied["aa"]["final"] if is_margin_key(k)} == {
        "b2b_price", "b2b_provisional_price", "b2b_change", "b2b_increase_pct"}  # fmt: skip
    assert await _bells(app_pool, s) == ["booking.aa_final_price"]

    fake.add_event("hold.final_quote", hold_id=hold_id, quote_id=f"fq-{hold_id}", final_status="applied")
    await _sync(app_pool, fake, s["tenant"])  # the same event again (at-least-once feed)
    assert await _bells(app_pool, s) == ["booking.aa_final_price"]


async def test_a_lower_final_price_applies_at_once(app_pool: asyncpg.Pool) -> None:
    fake = FakeBooking()
    s, line_id, hold_id = await _held(app_pool, fake)
    final_hash = fake.price_again(hold_id, "900.00")
    await _final_event(app_pool, fake, s, hold_id, "applied")
    applied = await _line(app_pool, s, line_id)
    assert applied["aa"]["final"]["status"] == "applied" and applied["money"]["cost"]["amount"] == "900.00"
    assert applied["aa"]["final"]["direction"] == "lower" and applied["aa"]["final"]["b2b_change"] == "-100.00"
    assert await _price_hash(app_pool, s, line_id) == final_hash
    assert await _bells(app_pool, s) == ["booking.aa_final_price"]


async def test_a_rise_above_the_policy_gives_a_free_cancel(app_pool: asyncpg.Pool) -> None:
    fake = FakeBooking()
    s, line_id, hold_id = await _held(app_pool, fake)
    fake.price_again(hold_id, "1200.00", free_cancel=True)
    await _final_event(app_pool, fake, s, hold_id, "applied")
    final = (await _line(app_pool, s, line_id))["aa"]["final"]
    assert (final["free_cancel"], final["b2b_increase_pct"], final["free_cancel_above_pct"]) == (True, "20", "8")
    assert await _bells(app_pool, s, "booking.aa_free_cancel") == ["booking.aa_free_cancel"]
    fake.add_event("hold.final_quote", hold_id=hold_id, quote_id=f"fq-{hold_id}", final_status="applied")
    await _sync(app_pool, fake, s["tenant"])
    await _sync(app_pool, fake, s["tenant"])  # the same answer again: the right was already told
    assert await _bells(app_pool, s, "booking.aa_free_cancel") == ["booking.aa_free_cancel"]
