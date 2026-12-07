"""AA-1355 (booking.b2b.v1 1.20; root ADR 0024 decisions 7c, 7d and 12) in the CRM, without a database:

- ``FinalQuote.hold_kept_until`` is read tolerantly, kept on the line's ``aa_final`` and shown on the line view and
  the builder's live read (a time, not margin data: it survives the margin serializer's ``b2b_*`` strip);
- a confirm Booking refuses with ``final_quote_changed`` re-reads the hold at once (the refresh path), so the line takes
  AA's final price; the lines keep ``held`` with the result code and ``confirm`` stays offered; the other lines of the
  set (and the line, when the re-read failed) get a ``refresh``; the owner gets its own task (``aa_price_rose``: check
  the new price with the client), never the urgent "AA could not confirm" one;
- a plain refused confirm still reads ``failed`` (unchanged).

The SQL runs on PostgreSQL in ``tests/integration/test_aa_lines_final_quote_api.py``."""

from __future__ import annotations

import datetime as dt
import json
import uuid
from typing import Any

import pytest

from app.booking import contract, final_quote, refusal_apply, sync, views
from app.booking.client import BookingRefusal, BookingUnavailable
from app.booking.incidents import TASK_SQL
from app.booking.sync import Work
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import system_ctx
from tests.unit.test_aa1359_final_quote import FINAL_HASH, HOLD, LINE, TENANT, _row, hold_body

KEPT = "2026-12-09T03:00:00Z"
TRIP = uuid.UUID("00000000-0000-4000-8000-0000000013a1")
SIBLING = uuid.UUID("00000000-0000-4000-8000-0000000013a2")


def flat(sql: str) -> str:
    return " ".join(sql.split())


def kept_body(kept: Any = KEPT) -> dict[str, Any]:
    body = hold_body()
    body["final_quote"]["hold_kept_until"] = kept
    body["expires_at"] = KEPT
    return body


def test_hold_kept_until_is_read_tolerantly() -> None:
    final = contract.hold(kept_body(), str(LINE)).final
    assert final is not None and final.hold_kept_until == dt.datetime(2026, 12, 9, 3, tzinfo=dt.UTC)
    for bad in (None, "soon", 42, "2026-12-09T03:00:00"):  # absent, unreadable, no offset: unknown, never a failure
        other = contract.hold(kept_body(bad), str(LINE)).final
        assert other is not None and other.hold_kept_until is None


def test_the_line_keeps_and_shows_the_kept_time() -> None:
    hold = contract.hold(kept_body(), str(LINE))
    stored = final_quote.line_final(hold, str(LINE))
    assert stored is not None and stored["hold_kept_until"] == "2026-12-09T03:00:00+00:00"
    assert len(json.dumps(stored)) < 1000  # the crm-094 CHECK on aa_final
    block = views.aa_block(_row(aa_final=json.dumps(stored)), "booked")
    assert block is not None and block["final"]["hold_kept_until"] == stored["hold_kept_until"]
    assert not any(k.startswith("b2b") for k in ("hold_kept_until",))  # never stripped as margin data


@pytest.mark.asyncio
async def test_the_builder_read_carries_the_kept_time() -> None:
    class Client:
        async def get_hold(self, tenant_id: uuid.UUID, hold_id: str) -> dict:
            return kept_body()

    view = await final_quote.proposal_view(Client(), TENANT, {"hold_id": HOLD, "hold_final_status": "applied"})  # type: ignore[arg-type]
    assert view["hold_kept_until"] == "2026-12-09T03:00:00+00:00"
    assert view["hold_expires_at"]  # the hold's own end (an extension can run it past the kept time)


class ConfirmClient:
    """Booking refuses the confirm with ``code``; the hold re-read answers ``hold`` (or raises it)."""

    def __init__(self, code: str, hold: Any) -> None:
        self.code, self.hold, self.reads = code, hold, 0

    async def confirm(self, tenant_id: uuid.UUID, hold_id: str, body: dict, *, idempotency_key: str) -> dict:
        raise BookingRefusal(409, self.code, {"error": self.code, "price_hash": FINAL_HASH})

    async def get_hold(self, tenant_id: uuid.UUID, hold_id: str) -> dict:
        self.reads += 1
        if isinstance(self.hold, BaseException):
            raise self.hold
        return self.hold


def confirm_work() -> Work:
    request = {"aa_request_id": uuid.uuid4(), "kind": "confirm", "attempts": 1, "result_code": None}
    return Work(request, {"booking_line_id": LINE, "bk_hold_id": HOLD, "aa_price_hash": "a" * 64})


@pytest.mark.asyncio
async def test_a_rise_refusal_rereads_the_hold() -> None:
    client = ConfirmClient(refusal_apply.PRICE_ROSE, kept_body())
    out = await sync.perform(client, TENANT, confirm_work())  # type: ignore[arg-type]
    assert out.failed and out.code == "final_quote_changed" and client.reads == 1
    assert out.hold is not None and out.hold.quote is not None and out.hold.quote.price_hash == FINAL_HASH
    down = ConfirmClient(refusal_apply.PRICE_ROSE, BookingUnavailable("booking_timeout"))
    out = await sync.perform(down, TENANT, confirm_work())  # type: ignore[arg-type]
    assert out.failed and out.code == "final_quote_changed" and out.hold is None  # a refresh request follows
    other = ConfirmClient("supplier_not_confirmed", kept_body())
    out = await sync.perform(other, TENANT, confirm_work())  # type: ignore[arg-type]
    assert out.code == "supplier_not_confirmed" and out.hold is None and other.reads == 0


def _cur(**over: Any) -> dict[str, Any]:
    return {"booking_line_id": LINE, "trip_id": TRIP, "aa_sub_status": "held", "bk_hold_id": HOLD} | over


@pytest.mark.asyncio
async def test_a_rise_refusal_keeps_the_hold_and_asks_a_refresh() -> None:
    conn = ScriptedConn()
    await refusal_apply.apply_refusal(
        system_ctx(conn), "confirm", _cur(), [SIBLING], "final_quote_changed", reread=True
    )
    assert conn.sql(flat(refusal_apply.SUB_SQL)) == []  # the lines stay held: confirm stays offered
    assert conn.sql(flat(refusal_apply.RESULT_SQL)) == [(LINE, "final_quote_changed"), (SIBLING, "final_quote_changed")]
    assert conn.sql(flat(refusal_apply.REFRESH_SQL)) == [(TRIP, SIBLING, "refresh")]  # the line took the re-read
    assert conn.sql(flat(TASK_SQL)) == [(TRIP, refusal_apply.PRICE_ROSE_TASK)]  # not "AA could not confirm"
    conn = ScriptedConn()
    await refusal_apply.apply_refusal(system_ctx(conn), "confirm", _cur(), [], "final_quote_changed", reread=False)
    assert conn.sql(flat(refusal_apply.REFRESH_SQL)) == [(TRIP, LINE, "refresh")]  # the re-read failed: refresh


@pytest.mark.asyncio
async def test_a_plain_refused_confirm_still_fails_the_lines() -> None:
    conn = ScriptedConn()
    await refusal_apply.apply_refusal(system_ctx(conn), "confirm", _cur(), [SIBLING], "supplier_not_confirmed",
                                      reread=False)  # fmt: skip
    assert conn.sql(flat(refusal_apply.SUB_SQL)) == [(LINE, "failed", "supplier_not_confirmed"),
                                                     (SIBLING, "failed", "supplier_not_confirmed")]  # fmt: skip
    assert conn.sql(flat(refusal_apply.REFRESH_SQL)) == []
    conn = ScriptedConn()
    await refusal_apply.apply_refusal(system_ctx(conn), "confirm", _cur(), [], "hold_expired", reread=False)
    assert conn.sql(flat(refusal_apply.COMMIT_SQL)) == [(TRIP, "expired", HOLD)]
    assert sync.REFUSED_SUB is refusal_apply.REFUSED_SUB


def test_confirm_stays_offered_after_a_rise_refusal() -> None:
    block = views.aa_block(_row(aa_sub_status="held", aa_result_code="final_quote_changed"), "booked")
    assert block is not None and "confirm" in block["actions"] and block["result_code"] == "final_quote_changed"
