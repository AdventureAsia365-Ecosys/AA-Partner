"""AA-1357 (Jira PR-33 pipeline steps 1 to 3; contract booking.b2b.v1 1.15) in the CRM without a database: an AA line
quote asks Booking to request the suppliers first, the quote answer's ``supplier_request`` and the
``line.supplier_status`` event are read tolerantly and stored on the line (crm-093), and the line view carries
``aa.supplier`` for "Waiting for supplier, due <time>". The SQL runs on PostgreSQL in
``tests/integration/test_crm093_aa_supplier_state.py``."""

from __future__ import annotations

import datetime as dt
import uuid
from typing import Any

import pytest

from app.booking import contract, supplier_status, sync, views
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import system_ctx

LINE = uuid.UUID("00000000-0000-4000-8000-0000000013a7")
QUOTE = "7c0b8d1e-1357-4a57-9e57-000000001357"
TRIP = uuid.UUID("00000000-0000-4000-8000-0000000013a8")
DUE = "2026-12-05T07:00:00+00:00"


def flat(sql: str) -> str:
    return " ".join(sql.split())


def quote(supplier_request: Any = None, *, with_key: bool = True) -> dict[str, Any]:
    line: dict[str, Any] = {
        "line_ref": str(LINE),
        "b2b_price": {"amount": "1000.00", "currency": "USD"},
        "unit": "per_group",
        "availability": "on_request",
    }
    if with_key:
        line["supplier_request"] = supplier_request
    return {
        "quote_id": "q-1",
        "price_hash": "a" * 64,
        "valid_until": "2026-12-10T00:00:00Z",
        "currency": "USD",
        "fx": {"rate_per_usd": "1", "rate_date": "2026-12-03"},
        "lines": [line],
    }


def event(**over: Any) -> contract.Event:
    body = {"event_id": "e-1", "type": "line.supplier_status", "line_ref": str(LINE), "quote_id": QUOTE} | over
    return contract.event(body)


def test_the_quote_asks_booking_to_request_the_suppliers() -> None:
    line = {
        "booking_line_id": LINE,
        "aa_pax": {"adult": 2},
        "aa_component_id": "tp:T-100",
        "service_from": dt.date(2026, 12, 20),
        "departure_id": None,
        "aa_currency": "USD",
    }
    assert sync.quote_body(line, 1)["request_suppliers"] is True


def test_the_quote_answer_carries_the_supplier_state_tolerantly() -> None:
    waiting = contract.quote_line(quote({"state": "waiting", "due_at": DUE}), str(LINE))
    assert waiting.supplier_state == "waiting"
    assert waiting.supplier_due_at == dt.datetime(2026, 12, 5, 7, tzinfo=dt.UTC)
    confirmed = contract.quote_line(quote({"state": "confirmed", "due_at": DUE}), str(LINE))
    assert (confirmed.supplier_state, confirmed.supplier_due_at) == ("confirmed", None)  # a due time only waits
    for answer in (quote(None), quote(with_key=False), quote({"state": "later_state"}), quote("waiting")):
        line = contract.quote_line(answer, str(LINE))
        assert (line.supplier_state, line.supplier_due_at) == (None, None)
    unreadable = contract.quote_line(quote({"state": "waiting", "due_at": "tomorrow"}), str(LINE))
    assert (unreadable.supplier_state, unreadable.supplier_due_at) == ("waiting", None)


def test_the_feed_event_is_known_and_read_tolerantly() -> None:
    ev = event(supplier_state="waiting", supplier_due_at=DUE)
    assert ev.known and ev.supplier_state == "waiting" and ev.supplier_due_at is not None
    assert event(supplier_state="price_changed").supplier_state == "price_changed"
    odd = event(supplier_state="maybe", supplier_due_at=DUE)
    assert (odd.supplier_state, odd.supplier_due_at) == (None, None)
    assert ev.quote_id == QUOTE
    assert event(quote_id=None).quote_id is None and event(quote_id="no spaces!").quote_id is None  # tolerant


@pytest.mark.asyncio
async def test_the_event_stores_the_state_on_the_aa_line() -> None:
    conn = ScriptedConn()
    conn.on(flat(supplier_status.STATE_SQL), {"booking_line_id": LINE, "trip_id": TRIP})
    ctx = system_ctx(conn)
    assert await sync.apply_event(ctx, event(supplier_state="waiting", supplier_due_at=DUE)) == (
        "applied",
        "line_supplier_status",
    )
    sql = [c for c in conn.calls if flat(supplier_status.STATE_SQL) in flat(c[0])]
    assert sql and sql[0][1][:2] == (LINE, "waiting") and sql[0][1][3] == QUOTE  # only while the line holds it


@pytest.mark.asyncio
async def test_an_incomplete_or_unknown_line_event_is_ignored() -> None:
    conn = ScriptedConn()
    conn.on(flat(supplier_status.STATE_SQL), None)
    ctx = system_ctx(conn)
    assert await supplier_status.apply_event(ctx, event(supplier_state="declined")) == ("ignored", "unknown_line")
    assert await supplier_status.apply_event(ctx, event()) == ("ignored", "supplier_status_incomplete")
    no_quote = event(supplier_state="confirmed", quote_id=None)
    assert await supplier_status.apply_event(ctx, no_quote) == ("ignored", "supplier_status_incomplete")
    no_ref = contract.event({"event_id": "e-2", "type": "line.supplier_status", "supplier_state": "confirmed"})
    assert await supplier_status.apply_event(ctx, no_ref) == ("ignored", "supplier_status_incomplete")
    bad_ref = contract.event(
        {"event_id": "e-3", "type": "line.supplier_status", "line_ref": "hotel", "supplier_state": "confirmed"}
    )
    assert await supplier_status.apply_event(ctx, bad_ref) == ("ignored", "supplier_status_incomplete")


def _row(**over: Any) -> dict[str, Any]:
    base = {
        "supplier_kind": "aa",
        "status": "planning",
        "aa_sub_status": "quoted",
        "aa_tour_source_id": "T-100",
        "aa_component_kind": "trip_plan",
        "aa_currency": "USD",
        "aa_pax": {"adult": 2},
        "quote_valid_until": None,
        "hold_expires_at": None,
        "bk_hold_id": None,
        "bk_booking_id": None,
        "from_price": None,
        "below_from_price": None,
        "aa_decline_code": None,
        "aa_result_code": None,
    }
    return base | over


def test_the_line_view_carries_the_supplier_block() -> None:
    due = dt.datetime(2026, 12, 5, 7, tzinfo=dt.UTC)
    block = views.aa_block(_row(aa_supplier_state="waiting", aa_supplier_due_at=due), "proposal")
    assert block is not None and block["supplier"] == {"state": "waiting", "due_at": due.isoformat()}
    assert views.aa_block(_row(), "proposal")["supplier"] is None  # type: ignore[index]
    declined = views.aa_block(_row(aa_supplier_state="declined", aa_supplier_due_at=None), "proposal")
    assert declined["supplier"] == {"state": "declined", "due_at": None}  # type: ignore[index]


@pytest.mark.asyncio
async def test_an_answer_about_a_replaced_quote_is_stale() -> None:
    """Review finding: staff confirm request R1, then a requote supersedes it and the line waits on R2. The late event
    about R1's quote must not overwrite "waiting" with "confirmed"."""
    conn = ScriptedConn()
    conn.on(flat(supplier_status.STATE_SQL), None)  # the line holds another quote now
    conn.on(flat(supplier_status.HELD_SQL), True)
    ctx = system_ctx(conn)
    assert await supplier_status.apply_event(ctx, event(supplier_state="confirmed")) == (
        "ignored",
        "supplier_status_stale",
    )
