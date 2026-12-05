"""AA-1359 (Jira PR-33 rule R3; contract booking.b2b.v1 1.18) in the CRM without a database: AA's final price of an
AA hold is read tolerantly from the hold answer and the ``hold.final_quote`` event. It applies at once, lower or
higher (business owner decision D4b = C): the AA line marks it, refreshes, takes the final price, shows the change and
offers no accept / decline; the trip owner's bell rings once per final quote; a builder version holds the final quote
and keeps its options bookable. The legal guard: a rise after the hold above Booking's policy value gives the agency a
free cancel (``free_cancel``), kept on the line with the rise and the value, shown on the line and the builder row,
audited, and the trip owner's bell rings once when it first appears. The SQL runs on PostgreSQL in
``tests/integration/test_aa_lines_final_quote_api.py``."""

from __future__ import annotations

import json
import uuid
from decimal import Decimal
from typing import Any

import pytest

from app.booking import contract, final_quote, sync, views
from app.proposals import events
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import system_ctx

LINE = uuid.UUID("00000000-0000-4000-8000-0000000013b9")
TRIP = uuid.UUID("00000000-0000-4000-8000-0000000013ba")
PROPOSAL = uuid.UUID("00000000-0000-4000-8000-0000000013bb")
TENANT = uuid.UUID("00000000-0000-4000-8000-0000000013bc")
HOLD = "9b000000-0000-4000-8000-000000001359"
FINAL_QUOTE = "7c0b8d1e-1359-4a57-9e57-000000001359"
PROVISIONAL_HASH, FINAL_HASH = "a" * 64, "b" * 64


def flat(sql: str) -> str:
    return " ".join(sql.split())


def hold_body(*, held_hash: str = FINAL_HASH, final: Any = True, price: str = "550.00", free: bool = False) -> dict:
    """A hold answer after the final quote applied: the hold holds the final quote (its hash and price)."""
    body: dict[str, Any] = {
        "hold_id": HOLD,
        "quote_id": FINAL_QUOTE,
        "status": "active",
        "expires_at": "2026-12-06T00:00:00Z",
        "extended_count": 0,
        "lines": [{"line_ref": str(LINE), "line_status": "on_request",
                   "b2b_price": {"amount": price, "currency": "USD"}}],
        "price_hash": held_hash,
        "currency": "USD",
        "fx": {"rate_per_usd": "1", "rate_date": "2026-12-03"},
    }  # fmt: skip
    if final is True:
        body["final_quote"] = {
            "status": "applied",
            "direction": "higher" if Decimal(price) > 500 else "lower",
            "provisional_quote_id": "q-provisional",
            "quote_id": FINAL_QUOTE,
            "price_hash": FINAL_HASH,
            "provisional_total": {"amount": "500.00", "currency": "USD"},
            "total_b2b_price": {"amount": price, "currency": "USD"},
            "lines": [{"line_ref": str(LINE), "b2b_price": {"amount": price, "currency": "USD"},
                       "provisional_b2b_price": {"amount": "500.00", "currency": "USD"}}],
        }  # fmt: skip
        if free:  # the legal guard (bk-083): +10 % after the hold, above the policy's 8 %
            guard = {"stage": "after_hold", "held_total": {"amount": "500.00", "currency": "USD"},
                     "increase_pct": "10", "free_cancel": True, "free_cancel_above_pct": "8"}  # fmt: skip
            body["final_quote"] |= guard
    elif final is not None:
        body["final_quote"] = final
    return body


def _event(**over: Any) -> contract.Event:
    return contract.event({"event_id": "e-1", "type": "hold.final_quote", "hold_id": HOLD, "quote_id": FINAL_QUOTE,
                           "final_status": "applied"} | over)  # fmt: skip


def test_the_hold_answer_carries_the_final_quote_tolerantly() -> None:
    hold = contract.hold(hold_body(), str(LINE))
    final = hold.final
    assert final is not None and final.status == "applied" and final.direction == "higher"
    assert final.price_hash == FINAL_HASH and final.total == Decimal("550.00") and final.quote_id == FINAL_QUOTE
    assert final.line_prices == {str(LINE): Decimal("550.00")}
    assert final.provisional_line_prices == {str(LINE): Decimal("500.00")}
    assert hold.quote is not None and hold.quote.price_hash == FINAL_HASH  # the hold holds the final quote
    for odd in (None, {"status": "maybe"}, {"status": "awaiting_acceptance"}, {"status": "applied", "price_hash": "x"},
                "applied"):  # fmt: skip
        assert contract.hold(hold_body(final=odd), str(LINE)).final is None
    older = hold_body(final=None)
    del older["fx"]
    assert contract.hold(older, str(LINE)).quote is None  # a 1.1 answer still reads


def test_the_event_is_known_and_its_status_read_tolerantly() -> None:
    ev = _event()
    assert ev.known and ev.final_status == "applied" and ev.quote_id == FINAL_QUOTE
    assert _event(final_status="awaiting_acceptance").final_status is None  # not a 1.18 status


@pytest.mark.asyncio
async def test_the_event_marks_refreshes_and_rings_once_per_final_quote() -> None:
    conn = ScriptedConn()
    conn.on(
        flat(final_quote.LINES_SQL),
        [
            {"booking_line_id": LINE, "trip_id": TRIP, "aa_final": None},
            {"booking_line_id": PROPOSAL, "trip_id": TRIP, "aa_final": None},
        ],
    )
    conn.on(flat(final_quote.PROPOSALS_SQL), [])
    assert await sync.apply_event(system_ctx(conn), _event()) == ("applied", "hold_final_quote")
    marked = [c for c in conn.calls if flat(final_quote.MARK_LINE_SQL) in c[0]]
    assert marked and marked[0][1] == (LINE, "applied", FINAL_QUOTE)
    assert [c for c in conn.calls if flat(final_quote.REFRESH_SQL) in c[0]][0][1] == (TRIP, LINE)
    bells = [c[1] for c in conn.calls if "INSERT INTO crm.metric_event" in c[0]]
    assert [b[2] for b in bells] == [events.AA_FINAL_PRICE]  # two lines of one trip: one bell line


@pytest.mark.asyncio
async def test_a_repeated_event_rings_no_second_bell() -> None:
    conn = ScriptedConn()
    seen = json.dumps({"status": "applied", "quote_id": FINAL_QUOTE})
    conn.on(flat(final_quote.LINES_SQL), [{"booking_line_id": LINE, "trip_id": TRIP, "aa_final": seen}])
    conn.on(flat(final_quote.PROPOSALS_SQL), [])
    assert await final_quote.apply_event(system_ctx(conn), _event()) == ("applied", "hold_final_quote")
    assert not [c for c in conn.calls if "INSERT INTO crm.metric_event" in c[0]]
    assert conn.sql(flat(final_quote.REFRESH_SQL))  # the line still reads the hold again


@pytest.mark.asyncio
async def test_an_incomplete_or_unknown_hold_event_is_ignored() -> None:
    conn = ScriptedConn()
    ctx = system_ctx(conn)
    no_status = contract.event({"event_id": "e-1", "type": "hold.final_quote", "hold_id": HOLD})
    assert await final_quote.apply_event(ctx, no_status) == ("ignored", "final_quote_incomplete")
    assert await final_quote.apply_event(ctx, _event(event_id="e-2")) == ("ignored", "unknown_hold")


@pytest.mark.asyncio
async def test_a_builder_version_holds_the_final_quote_and_rings_the_bell_once() -> None:
    conn = ScriptedConn()
    conn.on(flat(final_quote.LINES_SQL), [])
    conn.on(flat(final_quote.PROPOSALS_SQL), [{"proposal_id": PROPOSAL, "trip_id": TRIP, "hold_quote_id": "q-prov"}])
    assert await final_quote.apply_event(system_ctx(conn), _event()) == ("applied", "hold_final_quote")
    assert conn.sql(flat(final_quote.MARK_PROPOSAL_SQL))[0] == (PROPOSAL, "applied", FINAL_QUOTE, HOLD)
    bells = [c[1] for c in conn.calls if "INSERT INTO crm.metric_event" in c[0]]
    assert [(b[1], b[2]) for b in bells] == [(PROPOSAL, events.AA_FINAL_QUOTE)]
    again = ScriptedConn()
    again.on(flat(final_quote.LINES_SQL), [])
    again.on(
        flat(final_quote.PROPOSALS_SQL), [{"proposal_id": PROPOSAL, "trip_id": TRIP, "hold_quote_id": FINAL_QUOTE}]
    )
    await final_quote.apply_event(system_ctx(again), _event())
    assert not [c for c in again.calls if "INSERT INTO crm.metric_event" in c[0]]


@pytest.mark.asyncio
@pytest.mark.parametrize(("price", "direction"), [("550.00", "higher"), ("450.00", "lower")])
async def test_a_final_price_moves_the_line_price_and_hash_up_or_down(price: str, direction: str) -> None:
    conn = ScriptedConn()
    line = {"booking_line_id": LINE, "aa_price_hash": PROVISIONAL_HASH, "aa_final": None}
    moved = await final_quote.apply_hold(system_ctx(conn), line, contract.hold(hold_body(price=price), str(LINE)))
    assert moved
    assert conn.sql(flat(final_quote.LINE_QUOTE_SQL))[0] == (LINE, FINAL_QUOTE, FINAL_HASH)
    money = conn.sql("crm.booking_line_aa_money")[0]
    assert money[:4] == (LINE, "cost", Decimal(price), "USD")
    final = json.loads(conn.sql(flat(final_quote.LINE_FINAL_SQL))[0][1])
    assert (final["status"], final["direction"], final["b2b_price"], final["b2b_provisional_price"]) == (
        "applied", direction, price, "500.00")  # fmt: skip
    assert (final["free_cancel"], final["b2b_increase_pct"], final["free_cancel_above_pct"]) == (False, None, None)
    assert not [c for c in conn.calls if "INSERT INTO crm.metric_event" in c[0]]  # no free cancel: no bell


def test_the_free_cancel_is_read_tolerantly() -> None:
    final = contract.hold(hold_body(free=True), str(LINE)).final
    assert final is not None and final.free_cancel is True
    assert (final.held_total, final.increase_pct, final.free_cancel_above_pct) == (
        Decimal("500.00"), Decimal("10"), Decimal("8"))  # fmt: skip
    older = contract.hold(hold_body(), str(LINE)).final  # a 1.18 answer before the legal guard
    assert older is not None and older.free_cancel is False and older.increase_pct is None
    odd = hold_body(free=True)
    odd["final_quote"] |= {"free_cancel": "yes", "increase_pct": "ten",
                           "held_total": {"amount": "1", "currency": "EUR"}}  # fmt: skip
    read = contract.hold(odd, str(LINE)).final
    assert read is not None and (read.free_cancel, read.increase_pct, read.held_total) == (False, None, None)


@pytest.mark.asyncio
async def test_a_free_cancel_is_kept_shown_audited_and_rings_once() -> None:
    conn = ScriptedConn()
    conn.on("FROM crm.trip", uuid.UUID("00000000-0000-4000-8000-0000000013bd"))  # the trip owner
    ctx = system_ctx(conn)
    line = {"booking_line_id": LINE, "trip_id": TRIP, "aa_price_hash": PROVISIONAL_HASH, "aa_final": None}
    await final_quote.apply_hold(ctx, line, contract.hold(hold_body(free=True), str(LINE)))
    stored = json.loads(conn.sql(flat(final_quote.LINE_FINAL_SQL))[0][1])
    assert (stored["free_cancel"], stored["b2b_increase_pct"], stored["free_cancel_above_pct"]) == (True, "10", "8")
    assert len(json.dumps(stored, sort_keys=True).encode()) <= 1000  # crm-094 booking_line_aa_final_chk
    bells = [c for c in conn.calls if "INSERT INTO crm.metric_event" in c[0]]
    assert len(bells) == 1 and events.AA_FREE_CANCEL in bells[0][1]
    again = ScriptedConn()
    seen = {**line, "aa_price_hash": FINAL_HASH, "aa_final": json.dumps(stored)}
    await final_quote.apply_hold(system_ctx(again), seen, contract.hold(hold_body(free=True), str(LINE)))
    assert not [c for c in again.calls if "INSERT INTO crm.metric_event" in c[0]]  # the right was already told


@pytest.mark.asyncio
async def test_an_older_answer_keeps_the_stored_provisional_price() -> None:
    conn = ScriptedConn()
    body = hold_body()
    del body["final_quote"]["lines"][0]["provisional_b2b_price"]
    line = {"booking_line_id": LINE, "aa_price_hash": FINAL_HASH,
            "aa_final": json.dumps({"status": "applied", "b2b_provisional_price": "500.00"})}  # fmt: skip
    assert not await final_quote.apply_hold(
        system_ctx(conn), line, contract.hold(body, str(LINE))
    )  # price moved before
    assert json.loads(conn.sql(flat(final_quote.LINE_FINAL_SQL))[0][1])["b2b_provisional_price"] == "500.00"


def _row(**over: Any) -> dict[str, Any]:
    base = {
        "supplier_kind": "aa", "status": "planning", "aa_sub_status": "held", "aa_tour_source_id": "T-100",
        "aa_component_kind": "trip_plan", "aa_currency": "USD", "aa_pax": {"adult": 2}, "quote_valid_until": None,
        "hold_expires_at": None, "bk_hold_id": HOLD, "bk_booking_id": None, "from_price": None,
        "below_from_price": None, "aa_decline_code": None, "aa_result_code": None,
    }  # fmt: skip
    return base | over


def test_the_line_shows_the_change_and_offers_no_decision() -> None:
    applied = {"status": "applied", "quote_id": FINAL_QUOTE, "price_hash": FINAL_HASH, "direction": "higher",
               "b2b_price": "550.00", "b2b_provisional_price": "500.00", "currency": "USD"}  # fmt: skip
    block = views.aa_block(_row(aa_final=json.dumps(applied)), "booked")
    assert block is not None and "confirm" in block["actions"]
    assert not {"accept_final", "decline_final"} & set(block["actions"])
    assert block["final"] == {"status": "applied", "direction": "higher", "b2b_price": "550.00",
                              "b2b_provisional_price": "500.00", "b2b_change": "50.00", "currency": "USD",
                              "free_cancel": False, "b2b_increase_pct": None,
                              "free_cancel_above_pct": None}  # fmt: skip
    free = views.aa_block(_row(aa_final={**applied, "free_cancel": True, "b2b_increase_pct": "10",
                                         "free_cancel_above_pct": "8"}), "booked")  # fmt: skip
    assert free["final"]["free_cancel"] is True and free["final"]["b2b_increase_pct"] == "10"  # type: ignore[index]
    lower = views.aa_block(_row(aa_final={**applied, "direction": "lower", "b2b_price": "470.00"}), "booked")
    assert lower["final"]["b2b_change"] == "-30.00"  # type: ignore[index]
    unknown = views.aa_block(_row(aa_final={"status": "applied", "b2b_price": "x"}), "booked")
    assert unknown["final"]["b2b_change"] is None  # type: ignore[index]
    assert views.aa_block(_row(), "booked")["final"] is None  # type: ignore[index]


def test_no_decision_asks_remain() -> None:
    from app.booking import aa_lines  # noqa: PLC0415

    assert aa_lines.ACTIONS == ("hold", "confirm", "release", "requote")
    assert not hasattr(final_quote, "decide_proposal")


@pytest.mark.asyncio
async def test_the_proposal_view_reads_the_amounts_and_the_change_live() -> None:
    class Client:
        async def get_hold(self, tenant_id: uuid.UUID, hold_id: str) -> dict:
            return hold_body()

    row = {"hold_id": HOLD, "hold_final_status": "applied"}
    view = await final_quote.proposal_view(Client(), TENANT, row)  # type: ignore[arg-type]
    assert view == {"status": "applied", "direction": "higher", "b2b_total": "550.00",
                    "b2b_provisional_total": "500.00", "b2b_change": "50.00", "currency": "USD",
                    "free_cancel": False, "b2b_increase_pct": None, "free_cancel_above_pct": None}  # fmt: skip

    class FreeClient:
        async def get_hold(self, tenant_id: uuid.UUID, hold_id: str) -> dict:
            return hold_body(free=True)

    free = await final_quote.proposal_view(FreeClient(), TENANT, row)  # type: ignore[arg-type]
    assert (free["free_cancel"], free["b2b_increase_pct"], free["free_cancel_above_pct"]) == (True, "10", "8")
    empty = {"hold_id": None, "hold_final_status": None}
    none = await final_quote.proposal_view(Client(), TENANT, empty)  # type: ignore[arg-type]
    assert none["status"] is None and none["b2b_total"] is None and none["b2b_change"] is None
    assert none["free_cancel"] is False
    assert final_quote.change(None, Decimal("1")) is None
