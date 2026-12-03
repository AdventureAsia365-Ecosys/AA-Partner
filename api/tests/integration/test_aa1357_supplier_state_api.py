"""AA-1357 (Jira PR-33 pipeline steps 1 to 3, crm-093, contract booking.b2b.v1 1.15) end to end on PostgreSQL with
the RDS role shape, as crm_app, against the in-memory Booking (``tests/aa_fakes.py``):

- the agent's AA line request makes the sync ask Booking with ``request_suppliers``; the quote answer's
  ``supplier_request`` lands on the line: the view reads ``aa.supplier`` = waiting with the due time, before any hold;
- the feed's ``line.supplier_status`` moves it (confirmed, then declined), applied once on a replayed page, and never
  touches the line's status, sub-status or money;
- a quote without a supplier request leaves ``aa.supplier`` null.
"""

from __future__ import annotations

import uuid

import asyncpg
import pytest

from app.booking import aa_lines
from app.tenancy import tenant_tx
from tests.aa_fakes import FakeBooking
from tests.integration.test_aa_lines_api import _body, _line, _scalar, _setup, _sync

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

DUE = "2026-12-05T07:00:00+00:00"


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

    fake.add_event("line.supplier_status", line_ref=str(line_id), supplier_state="confirmed", supplier_due_at=None)
    await _sync(app_pool, fake, s["tenant"])
    confirmed = await _line(app_pool, s, line_id)
    assert confirmed["aa"]["supplier"] == {"state": "confirmed", "due_at": None}
    assert confirmed["status"] == "planning" and confirmed["aa"]["sub_status"] == "quoted"
    assert confirmed["money"] == money  # the supplier's answer never changes the agency's price here

    fake.add_event("line.supplier_status", line_ref=str(line_id), supplier_state="declined", supplier_due_at=None)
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
    fake.add_event("line.supplier_status", line_ref=str(uuid.uuid4()), supplier_state="waiting", supplier_due_at=DUE)
    await _sync(app_pool, fake, s["tenant"])
    reason = await _scalar(
        app_pool, s["tenant"], "SELECT reason_code FROM crm.inbox_events WHERE event_type = 'line.supplier_status'"
    )
    assert reason == "unknown_line"
