"""AA-1357 (Jira PR-33 pipeline steps 1 to 3, crm-093, contract booking.b2b.v1 1.15) end to end on PostgreSQL with
the RDS role shape, as crm_app, against the in-memory Booking (``tests/aa_fakes.py``):

- the agent's AA line request makes the sync ask Booking with ``request_suppliers``; the quote answer's
  ``supplier_request`` lands on the line: the view reads ``aa.supplier`` = waiting with the due time, before any hold;
- the feed's ``line.supplier_status`` moves it (confirmed, then declined), applied once on a replayed page, and never
  touches the line's status, sub-status or money; an event about a quote the line no longer holds (a requote
  superseded the request) is ``supplier_status_stale`` and changes nothing;
- a quote without a supplier request leaves ``aa.supplier`` null.

The file sorts after ``test_aa_lines_api`` on purpose: CI shards keep path order, and an agency made here before it
would be read by that file's whole-job feed sync. Like the trip cancel tests, it uses its own catalog row (the AA
lines tests retire T-100) and runs only its own agency's sync step.
"""

from __future__ import annotations

import uuid
from collections import Counter
from typing import Any

import asyncpg
import pytest

from app.booking import aa_lines, sync
from app.tenancy import tenant_tx
from tests.aa_fakes import FakeBooking, booking_client
from tests.integration.test_aa_lines_api import _body as _aa_body
from tests.integration.test_aa_lines_api import _line, _scalar
from tests.integration.test_aa_lines_api import _setup as _aa_setup

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

DUE = "2026-12-05T07:00:00+00:00"
TOUR = "T-1357"  # our own catalog row (the AA lines tests retire T-100 and leave the catalog sync in backoff)


async def _setup(pool: asyncpg.Pool) -> dict[str, Any]:
    s = await _aa_setup(pool)
    async with pool.acquire() as conn:
        await conn.execute(
            "INSERT INTO crm.aa_catalog_tour (source_id, title, country_code, duration_days, served_state) "
            "VALUES ($1, 'Mekong Delta 3 days', 'VN', 3, 'served') "
            "ON CONFLICT (source_system, source_id) DO UPDATE SET served_state = 'served'",
            TOUR,
        )
    return s


def _body(**over: Any) -> dict[str, Any]:
    return _aa_body(tour_source_id=TOUR, **over)


async def _sync(pool: asyncpg.Pool, fake: FakeBooking, tenant: uuid.UUID) -> None:
    """This agency's step of the Booking sync job (requests, then the feed), not the whole job."""
    await sync.BookingSync(booking_client(fake)).run_agency(pool, tenant, Counter(), feed=True)


async def _requested(pool: asyncpg.Pool, fake: FakeBooking) -> tuple[dict, uuid.UUID]:
    s = await _setup(pool)
    async with tenant_tx(pool, s["who"]["agent"], s["tenant"]) as ctx:
        made = await aa_lines.request_line(ctx, s["trip"], _body())
    line_id = uuid.UUID(made["booking_line_id"])
    await _sync(pool, fake, s["tenant"])
    return s, line_id


async def test_the_quote_waits_for_the_supplier_then_the_feed_moves_it(app_pool: asyncpg.Pool) -> None:
    fake = FakeBooking(supplier_request={"state": "waiting", "due_at": DUE})
    s, line_id = await _requested(app_pool, fake)
    assert fake.quote_requests and all(r["request_suppliers"] is True for r in fake.quote_requests)
    quoted = await _line(app_pool, s, line_id)
    assert quoted["aa"]["sub_status"] == "quoted" and quoted["aa"]["hold_id"] is None
    assert quoted["aa"]["supplier"] == {"state": "waiting", "due_at": "2026-12-05T07:00:00+00:00"}
    money = quoted["money"]
    held = await _scalar(
        app_pool, s["tenant"], "SELECT bk_quote_id FROM crm.booking_line WHERE booking_line_id = $1", line_id
    )

    # an answer about an older quote of the line: stale, the line still waits on its current request
    fake.add_event("line.supplier_status", line_ref=str(line_id), supplier_state="confirmed", supplier_due_at=None,
                   quote_id="q-replaced")  # fmt: skip
    await _sync(app_pool, fake, s["tenant"])
    assert (await _line(app_pool, s, line_id))["aa"]["supplier"]["state"] == "waiting"
    stale = await _scalar(
        app_pool,
        s["tenant"],
        "SELECT count(*) FROM crm.inbox_events WHERE event_type = 'line.supplier_status'"
        " AND reason_code = 'supplier_status_stale'",
    )
    assert stale == 1

    fake.add_event("line.supplier_status", line_ref=str(line_id), supplier_state="confirmed", supplier_due_at=None,
                   quote_id=held)  # fmt: skip
    await _sync(app_pool, fake, s["tenant"])
    confirmed = await _line(app_pool, s, line_id)
    assert confirmed["aa"]["supplier"] == {"state": "confirmed", "due_at": None}
    assert confirmed["status"] == "planning" and confirmed["aa"]["sub_status"] == "quoted"
    assert confirmed["money"] == money  # the supplier's answer never changes the agency's price here

    fake.add_event("line.supplier_status", line_ref=str(line_id), supplier_state="declined", supplier_due_at=None,
                   quote_id=held)  # fmt: skip
    await _sync(app_pool, fake, s["tenant"])
    await _sync(app_pool, fake, s["tenant"])  # a replayed page applies nothing twice
    declined = await _line(app_pool, s, line_id)
    assert declined["aa"]["supplier"] == {"state": "declined", "due_at": None}
    applied = await _scalar(
        app_pool,
        s["tenant"],
        "SELECT count(*) FROM crm.inbox_events WHERE event_type = 'line.supplier_status' AND outcome = 'applied'",
    )
    assert applied == 2


async def test_no_supplier_asked_reads_null(app_pool: asyncpg.Pool) -> None:
    fake = FakeBooking()
    s, line_id = await _requested(app_pool, fake)
    quoted = await _line(app_pool, s, line_id)
    assert quoted["aa"]["sub_status"] == "quoted" and quoted["aa"]["supplier"] is None
    # An event for a line this agency does not hold is ignored, not an error.
    fake.add_event("line.supplier_status", line_ref=str(uuid.uuid4()), supplier_state="waiting", supplier_due_at=DUE,
                   quote_id="q1")  # fmt: skip
    await _sync(app_pool, fake, s["tenant"])
    reason = await _scalar(
        app_pool, s["tenant"], "SELECT reason_code FROM crm.inbox_events WHERE event_type = 'line.supplier_status'"
    )
    assert reason == "unknown_line"
