"""AA-1359 (Jira PR-33 rule R3, crm-094, contract booking.b2b.v1 1.19) end to end on PostgreSQL with the RDS role shape,
as crm_app, against the in-memory Booking (``tests/aa_fakes.py``):

- a held AA line whose final price (from AA's suppliers' confirmed nets) is higher: it applies at once (business
  owner decision D4b = C): the feed's ``hold.final_quote`` marks the line and rings the trip owner's bell once, and the
  refresh moves the line's hash and AA cost and stores both prices and the change (``b2b_*`` keys: stripped for the
  assistant); confirm stays offered, no accept / decline;
- a repeated event rings no second bell;
- a lower final price applies the same way;
- no free-cancel right (tech lead decision S305): a big rise (+20 %) is told exactly like a small one, one price bell,
  nothing about a free cancel on the line, the bell or the access log.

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
                                      "currency": "USD", "hold_kept_until": fake.kept_until}  # fmt: skip
    # AA-1355 (1.20): the hold runs at the new price until the kept time (a time, not margin data).
    assert applied["aa"]["hold_expires_at"] == fake.kept_until and not is_margin_key("hold_kept_until")
    assert applied["money"]["cost"]["amount"] == "1100.00"  # it applied at once, nothing to decide
    assert await _price_hash(app_pool, s, line_id) == final_hash != first_hash
    assert not {"accept_final", "decline_final"} & set(applied["aa"]["actions"])
    # the amounts are B2B prices: the margin serializer strips them for the assistant (keys b2b_*)
    assert {k for k in applied["aa"]["final"] if is_margin_key(k)} == {
        "b2b_price", "b2b_provisional_price", "b2b_change"}  # fmt: skip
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


async def test_a_big_rise_is_told_like_any_other_with_no_free_cancel(app_pool: asyncpg.Pool) -> None:
    fake = FakeBooking()
    s, line_id, hold_id = await _held(app_pool, fake)
    fake.price_again(hold_id, "1200.00")  # +20 % after the hold
    await _final_event(app_pool, fake, s, hold_id, "applied")
    final = (await _line(app_pool, s, line_id))["aa"]["final"]
    assert (final["direction"], final["b2b_change"], final["b2b_provisional_price"]) == ("higher", "200.00", "1000.00")
    assert not {"free_cancel", "b2b_increase_pct", "free_cancel_above_pct"} & set(final)
    assert await _bells(app_pool, s) == ["booking.aa_final_price"]
    assert await _bells(app_pool, s, "booking.aa_free_cancel") == []


async def test_a_confirm_after_an_unseen_rise_rereads_the_hold_and_confirms_again(app_pool: asyncpg.Pool) -> None:
    """AA-1355 (1.20, ADR 0024 7d): AA's final price rose before the CRM read it (no event processed yet); the agent's
    confirm presents the old hash and Booking answers 409 final_quote_changed. The sync re-reads the hold at once: the
    line keeps its hold (held, confirm offered again), takes the final price and hash, says why, and the owner gets
    the urgent task. The next confirm, at the new hash, books."""
    fake = FakeBooking()
    s, line_id, hold_id = await _held(app_pool, fake)
    final_hash = fake.price_again(hold_id, "1150.00")
    async with tenant_tx(app_pool, s["who"]["agent"], s["tenant"]) as ctx:
        await aa_lines.ask(ctx, line_id, "confirm")
    await _sync(app_pool, fake, s["tenant"])
    refused = await _line(app_pool, s, line_id)
    assert refused["aa"]["sub_status"] == "held" and refused["aa"]["result_code"] == "final_quote_changed"
    assert "confirm" in refused["aa"]["actions"]
    assert refused["money"]["cost"]["amount"] == "1150.00" and await _price_hash(app_pool, s, line_id) == final_hash
    assert refused["aa"]["final"]["hold_kept_until"] == fake.kept_until
    assert await _scalar(app_pool, s["tenant"], "SELECT kind FROM crm.task WHERE trip_id = $1 AND status = 'open'",
                         s["trip"]) == "aa_confirm_failed"  # fmt: skip
    assert hold_id not in fake.bookings
    async with tenant_tx(app_pool, s["who"]["agent"], s["tenant"]) as ctx:
        await aa_lines.ask(ctx, line_id, "confirm")
    await _sync(app_pool, fake, s["tenant"])
    booked = await _line(app_pool, s, line_id)
    assert hold_id in fake.bookings and booked["aa"]["result_code"] is None
