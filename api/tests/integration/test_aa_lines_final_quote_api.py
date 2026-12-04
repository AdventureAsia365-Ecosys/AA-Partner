"""AA-1359 (Jira PR-33 rule R3, crm-094, contract booking.b2b.v1 1.18) end to end on PostgreSQL with the RDS role shape,
as crm_app, against the in-memory Booking (``tests/aa_fakes.py``):

- a held AA line whose final price (from AA's suppliers' confirmed nets) is higher: the feed's ``hold.final_quote``
  marks the line and the refresh stores both prices (``b2b_*`` keys: stripped for the assistant); the line offers
  accept / decline, never confirm;
- the agent accepts: Booking is sent the final hash, the line takes the final quote's hash and AA cost, and confirm
  is offered again;
- a declined final price releases the line at no charge;
- a lower final price applies at once (the refresh moves the line's hash and cost without a decision).

Sorts after ``test_aa_lines_api`` (CI shards keep path order) and runs only its own agency's sync step, with its own
catalog row, like ``test_aa_supplier_state_api``.
"""

from __future__ import annotations

import uuid
from collections import Counter
from collections.abc import AsyncIterator
from typing import Any

import asyncpg
import pytest
import pytest_asyncio

from app.booking import aa_lines, sync
from app.margin import is_margin_key
from app.tenancy import tenant_tx
from tests.aa_fakes import FakeBooking, booking_client
from tests.integration.test_aa_lines_api import _body as _aa_body
from tests.integration.test_aa_lines_api import _line, _scalar
from tests.integration.test_aa_lines_api import _setup as _aa_setup

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

TOUR = "T-1359"  # our own catalog row (the AA lines tests retire T-100)


TENANTS: list[uuid.UUID] = []  # the agencies this file made (aa_request is tenant scoped: RLS)


@pytest_asyncio.fixture(autouse=True)
async def _no_final_kinds_left(admin: asyncpg.Connection) -> AsyncIterator[None]:
    """The asks of the crm-094 kinds are removed afterwards: test_crm035_schema and test_crm_migrations re-run older
    files, whose aa_request_kind_chk does not know accept_final / decline_final (crm-094 puts it back)."""
    yield
    for tenant in TENANTS:
        async with admin.transaction():
            await admin.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant))
            await admin.execute("SET LOCAL ROLE crm_owner")
            await admin.execute("DELETE FROM crm.aa_request WHERE kind IN ('accept_final', 'decline_final')")
    TENANTS.clear()


async def _sync(pool: asyncpg.Pool, fake: FakeBooking, tenant: uuid.UUID) -> None:
    await sync.BookingSync(booking_client(fake)).run_agency(pool, tenant, Counter(), feed=True)


async def _held(pool: asyncpg.Pool, fake: FakeBooking) -> tuple[dict[str, Any], uuid.UUID, str]:
    s = await _aa_setup(pool)
    TENANTS.append(s["tenant"])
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


async def test_a_higher_final_price_waits_for_the_agent_then_applies(app_pool: asyncpg.Pool) -> None:
    fake = FakeBooking()
    s, line_id, hold_id = await _held(app_pool, fake)
    first_hash = await _price_hash(app_pool, s, line_id)
    final_hash = fake.price_again(hold_id, "1100.00")
    await _final_event(app_pool, fake, s, hold_id, "awaiting_acceptance")

    waiting = await _line(app_pool, s, line_id)
    assert waiting["aa"]["final"] == {"status": "awaiting_acceptance", "b2b_price": "1100.00",
                                      "b2b_provisional_price": "1000.00", "currency": "USD"}  # fmt: skip
    assert "accept_final" in waiting["aa"]["actions"] and "confirm" not in waiting["aa"]["actions"]
    assert waiting["money"]["cost"]["amount"] == "1000.00"  # nothing moves before the agency decides
    # the amounts are B2B prices: the margin serializer strips them for the assistant (keys b2b_*)
    assert {k for k in waiting["aa"]["final"] if is_margin_key(k)} == {"b2b_price", "b2b_provisional_price"}

    async with tenant_tx(app_pool, s["who"]["agent"], s["tenant"]) as ctx:
        await aa_lines.ask(ctx, line_id, "accept_final")
    await _sync(app_pool, fake, s["tenant"])
    accepted = await _line(app_pool, s, line_id)
    assert accepted["aa"]["final"]["status"] == "accepted"
    assert accepted["money"]["cost"]["amount"] == "1100.00"
    assert await _price_hash(app_pool, s, line_id) == final_hash != first_hash
    assert "confirm" in accepted["aa"]["actions"] and "accept_final" not in accepted["aa"]["actions"]


async def test_a_declined_final_price_releases_the_line(app_pool: asyncpg.Pool) -> None:
    fake = FakeBooking()
    s, line_id, hold_id = await _held(app_pool, fake)
    fake.price_again(hold_id, "1200.00")
    await _final_event(app_pool, fake, s, hold_id, "awaiting_acceptance")
    async with tenant_tx(app_pool, s["who"]["agent"], s["tenant"]) as ctx:
        await aa_lines.ask(ctx, line_id, "decline_final")
    await _sync(app_pool, fake, s["tenant"])
    released = await _line(app_pool, s, line_id)
    assert released["status"] == "cancelled" and released["aa"]["sub_status"] == "released"
    assert fake.holds[hold_id]["status"] == "released"


async def test_a_lower_final_price_applies_at_once(app_pool: asyncpg.Pool) -> None:
    fake = FakeBooking()
    s, line_id, hold_id = await _held(app_pool, fake)
    final_hash = fake.price_again(hold_id, "900.00", status="applied")
    await _final_event(app_pool, fake, s, hold_id, "applied")
    applied = await _line(app_pool, s, line_id)
    assert applied["aa"]["final"]["status"] == "applied" and applied["money"]["cost"]["amount"] == "900.00"
    assert await _price_hash(app_pool, s, line_id) == final_hash
    assert "accept_final" not in applied["aa"]["actions"]
