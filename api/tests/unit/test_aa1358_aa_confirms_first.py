"""AA-1358 (Jira PR-33 R2, step 3 to 4) in the CRM without a database: AA confirms an item with its suppliers before
the client can book it.

- the hold of a client's choice asks AA's suppliers (``request_suppliers``); a confirmed / new-net supplier answer makes
  the option ``instant`` at once, a declined one is a sold-out option;
- the ``line.supplier_status`` feed moves an option of a version whose hold is that quote (confirmed → instant,
  declined → sold out with the pick dropped and the owner told);
- the client page: an AA option on request reads "AA is confirming availability" (never "confirmed by our partner
  within 1 business day"), the hold box reads ``confirming`` and accept waits (``aa_not_confirmed``);
- the agency's AA line: "Confirm with AA" is not offered while a supplier has not confirmed.
The SQL runs on PostgreSQL in the integration tests of the proposal and the Booking sync."""

from __future__ import annotations

import datetime as dt
import uuid
from typing import Any

import pytest

from app.booking import aa_lines, contract, supplier_status, views
from app.proposals import client_page, holds
from tests.aa_fakes import FakeBooking, booking_client
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import system_ctx
from tests.unit.test_client_proposal import NOW, T1, T2, P, _Ctx, _plan, _row, _s

QUOTE = "q1"
TRIP = uuid.uuid4()


def flat(sql: str) -> str:
    return " ".join(sql.split())


async def _asking(fake: FakeBooking) -> holds.Placed:
    p = _plan()
    p.body = {**(p.body or {}), "request_suppliers": True}

    async def remember(*_: Any) -> bool:
        return True

    return await holds.place(booking_client(fake), uuid.uuid4(), p, remember)


@pytest.mark.asyncio
async def test_the_hold_of_a_choice_asks_the_suppliers_and_takes_a_confirmed_answer() -> None:
    p = await holds.plan(_Ctx(), _row(), _s(), [], NOW)
    assert p.action == "place" and p.body is not None and p.body["request_suppliers"] is True
    fake = FakeBooking(supplier_request={"state": "confirmed"})
    held = await _asking(fake)
    assert held.outcome == "held" and held.confirmed == [str(T1)]
    assert fake.quote_requests[-1]["request_suppliers"] is True
    waiting = await _asking(FakeBooking(supplier_request={"state": "waiting", "due_at": "2026-10-27T10:00:00Z"}))
    assert waiting.outcome == "held" and waiting.confirmed == []
    new_net = await _asking(FakeBooking(supplier_request={"state": "price_changed"}))
    assert new_net.confirmed == [str(T1)]
    declined = await _asking(FakeBooking(supplier_request={"state": "declined"}))
    assert declined.outcome == "sold_out" and declined.sold_out == [str(T1)]


class _Recorder:
    def __init__(self) -> None:
        self.executed: list[tuple[str, tuple[Any, ...]]] = []

    async def execute(self, sql: str, *args: Any) -> str:
        self.executed.append((sql, args))
        return "UPDATE 1"

    async def fetchval(self, sql: str, *args: Any) -> Any:
        self.executed.append((sql, args))
        return 1


@pytest.mark.asyncio
async def test_finish_makes_the_confirmed_options_instant() -> None:
    ctx = type("Ctx", (), {"conn": _Recorder()})()
    hold = contract.Hold(hold_id="h1", status="active", expires_at=NOW + dt.timedelta(hours=48), line_status=None)
    placed = holds.Placed(outcome="held", hold=hold, quote_id=QUOTE, confirmed=[str(T1)])
    await holds.finish(ctx, _row(), _plan(), placed)  # type: ignore[arg-type]
    confirmed = [args for sql, args in ctx.conn.executed if sql == holds.CONFIRM_SQL]
    assert confirmed == [([T1],)]
    ctx2 = type("Ctx", (), {"conn": _Recorder()})()
    await holds.confirm_options(ctx2, [])  # type: ignore[arg-type]
    assert ctx2.conn.executed == []


def _event(state: str, line_ref: uuid.UUID = T2) -> contract.Event:
    return contract.event({"event_id": "e-1", "type": "line.supplier_status", "line_ref": str(line_ref),
                           "quote_id": QUOTE, "supplier_state": state})  # fmt: skip


def _option_conn(availability: str = "on_request", option: bool = True) -> ScriptedConn:
    conn = ScriptedConn()
    conn.on(flat(supplier_status.STATE_SQL), None)  # no AA line of that id: a client's choice
    conn.on(flat(supplier_status.HELD_SQL), False)
    row = {"option_id": T2, "proposal_id": P, "trip_id": TRIP, "title": "Valley tour upgrade",
           "availability": availability}  # fmt: skip
    conn.on(flat(supplier_status.OPTION_SQL), row if option else None)
    conn.on("DELETE FROM crm.selection", [])
    conn.on("INSERT INTO crm.metric_event", uuid.uuid4())
    return conn


@pytest.mark.asyncio
async def test_the_feed_confirms_or_sells_out_an_option_of_a_client_choice(monkeypatch: pytest.MonkeyPatch) -> None:
    conn = _option_conn()
    ctx = system_ctx(conn)
    assert await supplier_status.apply_event(ctx, _event("confirmed")) == ("applied", "option_supplier_status")
    assert conn.sql(flat(holds.CONFIRM_SQL)) == [([T2],)]
    assert conn.sql(flat(supplier_status.OPTION_SQL)) == [(T2, QUOTE)]

    recorded: list[tuple[Any, ...]] = []

    async def record(_ctx: Any, trip_id: uuid.UUID, name: str, **kw: Any) -> uuid.UUID:
        recorded.append((trip_id, name, kw["bell"], kw["detail"]["source"]))
        return uuid.uuid4()

    monkeypatch.setattr(supplier_status.events, "record", record)
    declined = _option_conn()
    assert await supplier_status.apply_event(system_ctx(declined), _event("declined")) == (
        "applied", "option_supplier_status")  # fmt: skip
    assert declined.sql(flat(holds.SOLD_OUT_SQL)) == [([T2],)]
    assert recorded == [(TRIP, "proposal.option_sold_out", True, "supplier_declined")]
    waiting = _option_conn()
    await supplier_status.apply_event(system_ctx(waiting), _event("waiting"))
    assert waiting.sql(flat(holds.CONFIRM_SQL)) == [] and waiting.sql(flat(holds.SOLD_OUT_SQL)) == []
    gone = _option_conn(option=False)
    assert await supplier_status.apply_event(system_ctx(gone), _event("confirmed")) == ("ignored", "unknown_line")


def test_an_option_on_request_is_not_bookable_on_the_client_page() -> None:
    s = _s()
    options = {str(o["option_id"]): o for o in s["options"]}
    assert client_page.confirm_class(options[str(T2)]) == "aa_confirming"
    assert client_page.CONFIRM_ORDER == ("on_payment", "aa_confirming", "agent", "arrival")
    assert client_page.aa_pending([str(T1), str(T2)], options) == [str(T2)]
    live = _row(hold_id="h1", hold_count=1, hold_expires_at=NOW + dt.timedelta(hours=10),
                hold_selection_sha256=client_page.aa_hash([str(T2)]))  # fmt: skip
    assert client_page.hold_state(live, [str(T2)], NOW, [str(T2)])["status"] == "confirming"
    assert client_page.hold_state(live, [str(T2)], NOW, [])["status"] == "active"
    assert client_page.hold_state(live, [str(T2)], NOW)["status"] == "active"
    expired = {**live, "hold_expires_at": NOW - dt.timedelta(minutes=1)}
    assert client_page.hold_state(expired, [str(T2)], NOW, [str(T2)])["status"] == "expired"


def _line(**over: Any) -> dict[str, Any]:
    return {"supplier_kind": "aa", "status": "planning", "aa_sub_status": "held", "bk_booking_id": None} | over


def test_confirm_with_aa_waits_for_the_suppliers() -> None:
    assert "confirm" in views.actions(_line(), "booked")  # no supplier asked: Booking decides
    assert "confirm" in views.actions(_line(aa_supplier_state="confirmed"), "booked")
    assert "confirm" in views.actions(_line(aa_supplier_state="price_changed"), "booked")
    for state in ("waiting", "declined", "not_requested"):
        assert "confirm" not in views.actions(_line(aa_supplier_state=state), "booked")


def test_the_route_words_the_refused_confirm_by_its_reason() -> None:
    waiting = aa_lines._not_allowed("confirm", _line(aa_supplier_state="waiting"))
    assert waiting.code == "supplier_not_confirmed" and waiting.extra == {"supplier_state": "waiting"}
    assert aa_lines._not_allowed("confirm", _line(aa_supplier_state=None)).code == "deposit_required"
    assert aa_lines._not_allowed("release", _line(bk_booking_id="b-1")).code == "use_cancel_flow"
    assert aa_lines._not_allowed("hold", _line()).code == "aa_action_not_allowed"
