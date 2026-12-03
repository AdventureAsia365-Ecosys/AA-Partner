"""AA-1358 (Jira PR-33 R2, step 3 to 4) in the CRM without a database: AA confirms an item with its suppliers before
the client can book it.

- the hold of a client's choice asks AA's suppliers (``request_suppliers``); a confirmed / new-net supplier answer makes
  the option ``instant`` at once, a declined one is a sold-out option; the hold answer moves an option both ways
  (a supplier open again, or a room held on request after the quote said available, makes it ``on_request``);
- the ``line.supplier_status`` feed moves an option of a version whose hold is that quote (confirmed → instant,
  declined → sold out with the pick dropped and the owner told, waiting / not requested → back to on request);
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


def _on_request(**kw: Any) -> FakeBooking:
    return FakeBooking(availability="on_request", **kw)


@pytest.mark.asyncio
async def test_the_hold_of_a_choice_asks_the_suppliers_and_takes_a_confirmed_answer() -> None:
    p = await holds.plan(_Ctx(), _row(), _s(), [], NOW)
    assert p.action == "place" and p.body is not None and p.body["request_suppliers"] is True
    fake = _on_request(supplier_request={"state": "confirmed"})
    held = await _asking(fake)
    assert held.outcome == "held" and held.availability == {str(T1): "instant"}
    assert fake.quote_requests[-1]["request_suppliers"] is True
    waiting = await _asking(_on_request(supplier_request={"state": "waiting", "due_at": "2026-10-27T10:00:00Z"}))
    assert waiting.outcome == "held" and waiting.availability == {str(T1): "on_request"}
    new_net = await _asking(_on_request(supplier_request={"state": "price_changed"}))
    assert new_net.availability == {str(T1): "instant"}
    declined = await _asking(_on_request(supplier_request={"state": "declined"}))
    assert declined.outcome == "sold_out" and declined.sold_out == [str(T1)]


@pytest.mark.asyncio
async def test_the_hold_answer_moves_an_option_both_ways() -> None:
    """Review fixes: AA's own space (held available) is bookable even when the option was on request; a room the quote
    answered available but Booking held on request (allotment used up, no supplier asked) is not; an on-request line
    on an AA departure with no supplier asked keeps its availability."""
    space = await _asking(FakeBooking())
    assert space.availability == {str(T1): "instant"}
    downgraded = await _asking(FakeBooking(hold_line_status={str(T1): "on_request"}))
    assert downgraded.availability == {str(T1): "on_request"}
    line = contract.QuoteLine(quote_id="q", price_hash="h", valid_until=NOW, currency="USD", rate_per_usd=1,
                              rate_date=NOW.date(), b2b_price=1, unit="per_line", availability="on_request",
                              departure_id="d-1")  # type: ignore[arg-type]  # fmt: skip
    assert holds.aa_answer(line, "on_request") is None
    assert holds.aa_answer(line, None) is None
    hold = contract.Hold(hold_id="h1", status="active", expires_at=NOW, line_status=None,
                         line_statuses={"b": "available"})  # fmt: skip
    assert holds.answers({"a": line, "b": line}, hold) == {"b": "instant"}
    assert holds.answers({"a": line}, None) == {}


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
async def test_finish_makes_the_confirmed_options_instant_and_the_open_ones_on_request() -> None:
    ctx = type("Ctx", (), {"conn": _Recorder()})()
    hold = contract.Hold(hold_id="h1", status="active", expires_at=NOW + dt.timedelta(hours=48), line_status=None)
    placed = holds.Placed(outcome="held", hold=hold, quote_id=QUOTE,
                          availability={str(T1): "instant", str(T2): "on_request"})  # fmt: skip
    await holds.finish(ctx, _row(), _plan(), placed)  # type: ignore[arg-type]
    assert [args for sql, args in ctx.conn.executed if sql == holds.CONFIRM_SQL] == [([T1],)]
    assert [args for sql, args in ctx.conn.executed if sql == holds.REOPEN_SQL] == [([T2],)]
    ctx2 = type("Ctx", (), {"conn": _Recorder()})()
    await holds.set_availability(ctx2, {})  # type: ignore[arg-type]
    assert ctx2.conn.executed == []


@pytest.mark.asyncio
async def test_pick_a_then_b_then_a_asks_again_and_a_is_not_bookable_meanwhile() -> None:
    """Review fix: A's supplier confirmed (A instant); the client switched to B (Booking superseded A's request), then
    back to A: the new hold asks A's supplier anew (``waiting``), so A goes back to on request until it confirms."""
    first = await _asking(_on_request(supplier_request={"state": "confirmed"}))
    assert first.availability == {str(T1): "instant"}
    again = await _asking(_on_request(supplier_request={"state": "waiting", "due_at": "2026-10-27T10:00:00Z"}))
    assert again.availability == {str(T1): "on_request"}
    ctx = type("Ctx", (), {"conn": _Recorder()})()
    hold = contract.Hold(hold_id="h2", status="active", expires_at=NOW + dt.timedelta(hours=48), line_status=None)
    await holds.finish(ctx, _row(hold_id="h1"), _plan(), holds.Placed(outcome="held", hold=hold, quote_id=QUOTE,
                                                                      availability=again.availability))  # fmt: skip
    assert [args for sql, args in ctx.conn.executed if sql == holds.REOPEN_SQL] == [([T1],)]
    assert "availability = 'instant'" in flat(holds.REOPEN_SQL)  # only an instant option moves; sold out stays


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
    for state in ("waiting", "not_requested"):  # review fix: a supplier open again makes the option not bookable
        reopened = _option_conn("instant")
        await supplier_status.apply_event(system_ctx(reopened), _event(state))
        assert reopened.sql(flat(holds.REOPEN_SQL)) == [([T2],)]
        assert reopened.sql(flat(holds.CONFIRM_SQL)) == [] and reopened.sql(flat(holds.SOLD_OUT_SQL)) == []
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
