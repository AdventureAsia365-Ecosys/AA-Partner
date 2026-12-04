"""AA-1359 (Jira PR-33 rule R3; contract booking.b2b.v1 1.18) in the CRM without a database: AA's final price of an
AA hold is read tolerantly from the hold answer and the ``hold.final_quote`` event; the AA line marks it, refreshes,
takes the final price once it applied or was accepted, and offers accept / decline (never confirm) while a higher
price waits; a builder version puts its AA options back on request and rings the owner's bell; the agency's decision
goes to Booking (accept with the final hash, decline releases). The SQL runs on PostgreSQL in
``tests/integration/test_aa1359_final_quote_db.py``."""

from __future__ import annotations

import json
import uuid
from decimal import Decimal
from typing import Any

import pytest

from app.booking import contract, final_quote, sync, views
from app.errors import Conflict
from app.proposals import events, holds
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


def hold_body(status: str = "awaiting_acceptance", *, held_hash: str = PROVISIONAL_HASH, final: Any = True) -> dict:
    body: dict[str, Any] = {
        "hold_id": HOLD,
        "quote_id": "q-provisional",
        "status": "active",
        "expires_at": "2026-12-06T00:00:00Z",
        "extended_count": 0,
        "lines": [{"line_ref": str(LINE), "line_status": "on_request",
                   "b2b_price": {"amount": "500.00", "currency": "USD"}}],
        "price_hash": held_hash,
        "currency": "USD",
        "fx": {"rate_per_usd": "1", "rate_date": "2026-12-03"},
    }  # fmt: skip
    if final is True:
        body["final_quote"] = {
            "status": status,
            "direction": "higher",
            "provisional_quote_id": "q-provisional",
            "quote_id": FINAL_QUOTE,
            "price_hash": FINAL_HASH,
            "provisional_total": {"amount": "500.00", "currency": "USD"},
            "total_b2b_price": {"amount": "550.00", "currency": "USD"},
            "lines": [{"line_ref": str(LINE), "b2b_price": {"amount": "550.00", "currency": "USD"}}],
        }
    elif final is not None:
        body["final_quote"] = final
    return body


def test_the_hold_answer_carries_the_final_quote_tolerantly() -> None:
    hold = contract.hold(hold_body(), str(LINE))
    assert hold.final is not None and hold.final.status == "awaiting_acceptance"
    assert hold.final.price_hash == FINAL_HASH and hold.final.total == Decimal("550.00")
    assert hold.final.line_prices == {str(LINE): Decimal("550.00")}
    assert hold.quote is not None and hold.quote.price_hash == PROVISIONAL_HASH
    for odd in (None, {"status": "maybe"}, {"status": "applied", "price_hash": "short"}, "applied"):
        assert contract.hold(hold_body(final=odd), str(LINE)).final is None
    older = hold_body(final=None)
    del older["fx"]
    assert contract.hold(older, str(LINE)).quote is None  # a 1.1 answer still reads


def test_the_event_is_known_and_its_status_read_tolerantly() -> None:
    ev = contract.event({"event_id": "e-1", "type": "hold.final_quote", "hold_id": HOLD, "quote_id": FINAL_QUOTE,
                         "final_status": "awaiting_acceptance"})  # fmt: skip
    assert ev.known and ev.final_status == "awaiting_acceptance" and ev.quote_id == FINAL_QUOTE
    odd = contract.event({"event_id": "e-2", "type": "hold.final_quote", "hold_id": HOLD, "final_status": "x"})
    assert odd.final_status is None


@pytest.mark.asyncio
async def test_the_event_marks_and_refreshes_the_lines_of_the_hold() -> None:
    conn = ScriptedConn()
    conn.on(flat(final_quote.LINES_SQL), [{"booking_line_id": LINE, "trip_id": TRIP}])
    conn.on(flat(final_quote.PROPOSALS_SQL), [])
    ev = contract.event({"event_id": "e-1", "type": "hold.final_quote", "hold_id": HOLD, "quote_id": FINAL_QUOTE,
                         "final_status": "awaiting_acceptance"})  # fmt: skip
    assert await sync.apply_event(system_ctx(conn), ev) == ("applied", "hold_final_quote")
    marked = [c for c in conn.calls if flat(final_quote.MARK_LINE_SQL) in c[0]]
    assert marked and marked[0][1] == (LINE, "awaiting_acceptance")
    assert [c for c in conn.calls if flat(final_quote.REFRESH_SQL) in c[0]][0][1] == (TRIP, LINE)


@pytest.mark.asyncio
async def test_an_incomplete_or_unknown_hold_event_is_ignored() -> None:
    conn = ScriptedConn()
    ctx = system_ctx(conn)
    no_status = contract.event({"event_id": "e-1", "type": "hold.final_quote", "hold_id": HOLD})
    assert await final_quote.apply_event(ctx, no_status) == ("ignored", "final_quote_incomplete")
    ev = contract.event({"event_id": "e-2", "type": "hold.final_quote", "hold_id": HOLD, "final_status": "applied"})
    assert await final_quote.apply_event(ctx, ev) == ("ignored", "unknown_hold")


@pytest.mark.asyncio
async def test_a_waiting_final_price_puts_the_version_options_back_and_rings_the_bell() -> None:
    conn = ScriptedConn()
    conn.on(flat(final_quote.LINES_SQL), [])
    conn.on(flat(final_quote.PROPOSALS_SQL),
            [{"proposal_id": PROPOSAL, "trip_id": TRIP, "hold_final_status": None}])  # fmt: skip
    conn.on(flat(final_quote.AA_OPTIONS_SQL), [{"option_id": "00000000-0000-4000-8000-0000000013bd"}])
    ev = contract.event({"event_id": "e-1", "type": "hold.final_quote", "hold_id": HOLD, "quote_id": FINAL_QUOTE,
                         "final_status": "awaiting_acceptance"})  # fmt: skip
    assert await final_quote.apply_event(system_ctx(conn), ev) == ("applied", "hold_final_quote")
    assert conn.sql(flat(holds.REOPEN_SQL))
    assert [c for c in conn.calls if "INSERT INTO crm.metric_event" in c[0]][0][1][2] == events.AA_FINAL_QUOTE


@pytest.mark.asyncio
async def test_an_applied_final_price_moves_the_line_price_and_hash() -> None:
    conn = ScriptedConn()
    line = {"booking_line_id": LINE, "aa_price_hash": PROVISIONAL_HASH, "aa_final": None}
    applied = hold_body("applied", held_hash=FINAL_HASH)
    applied["quote_id"] = FINAL_QUOTE
    applied["lines"][0]["b2b_price"] = {"amount": "450.00", "currency": "USD"}
    moved = await final_quote.apply_hold(system_ctx(conn), line, contract.hold(applied, str(LINE)))
    assert moved
    assert conn.sql(flat(final_quote.LINE_QUOTE_SQL))[0] == (LINE, FINAL_QUOTE, FINAL_HASH)
    money = conn.sql("crm.booking_line_aa_money")[0]
    assert money[:4] == (LINE, "cost", Decimal("450.00"), "USD")
    final = json.loads(conn.sql(flat(final_quote.LINE_FINAL_SQL))[0][1])
    assert final["status"] == "applied" and final["b2b_price"] == "550.00"


@pytest.mark.asyncio
async def test_a_waiting_final_price_keeps_the_line_price_and_stores_both_prices() -> None:
    conn = ScriptedConn()
    line = {"booking_line_id": LINE, "aa_price_hash": PROVISIONAL_HASH, "aa_final": None}
    assert not await final_quote.apply_hold(system_ctx(conn), line, contract.hold(hold_body(), str(LINE)))
    final = json.loads(conn.sql(flat(final_quote.LINE_FINAL_SQL))[0][1])
    assert (final["b2b_price"], final["b2b_provisional_price"], final["price_hash"]) == ("550.00", "500.00", FINAL_HASH)
    assert not conn.sql(flat(final_quote.LINE_QUOTE_SQL))


def _row(**over: Any) -> dict[str, Any]:
    base = {
        "supplier_kind": "aa", "status": "planning", "aa_sub_status": "held", "aa_tour_source_id": "T-100",
        "aa_component_kind": "trip_plan", "aa_currency": "USD", "aa_pax": {"adult": 2}, "quote_valid_until": None,
        "hold_expires_at": None, "bk_hold_id": HOLD, "bk_booking_id": None, "from_price": None,
        "below_from_price": None, "aa_decline_code": None, "aa_result_code": None,
    }  # fmt: skip
    return base | over


def test_a_waiting_final_price_offers_accept_and_decline_never_confirm() -> None:
    waiting = {"status": "awaiting_acceptance", "price_hash": FINAL_HASH, "b2b_price": "550.00",
               "b2b_provisional_price": "500.00", "currency": "USD"}  # fmt: skip
    block = views.aa_block(_row(aa_final=json.dumps(waiting)), "booked")
    assert block is not None
    assert {"accept_final", "decline_final"} <= set(block["actions"]) and "confirm" not in block["actions"]
    assert block["final"] == {"status": "awaiting_acceptance", "b2b_price": "550.00",
                              "b2b_provisional_price": "500.00", "currency": "USD"}  # fmt: skip
    accepted = views.aa_block(_row(aa_final={**waiting, "status": "accepted"}), "booked")
    assert "confirm" in accepted["actions"] and "accept_final" not in accepted["actions"]  # type: ignore[index]
    assert views.aa_block(_row(), "booked")["final"] is None  # type: ignore[index]


@pytest.mark.asyncio
async def test_accept_sends_the_final_hash_and_decline_releases() -> None:
    class Client:
        def __init__(self) -> None:
            self.calls: list[tuple[str, Any]] = []

        async def accept_final(self, tenant_id: uuid.UUID, hold_id: str, price_hash: str) -> dict:
            self.calls.append(("accept", price_hash))
            return hold_body("accepted", held_hash=FINAL_HASH)

        async def decline_final(self, tenant_id: uuid.UUID, hold_id: str) -> dict:
            self.calls.append(("decline", hold_id))
            return hold_body("declined")

    client = Client()
    line = {"bk_hold_id": HOLD, "aa_final": json.dumps({"status": "awaiting_acceptance", "price_hash": FINAL_HASH})}
    work = sync.Work(
        request={"aa_request_id": uuid.uuid4(), "kind": "accept_final"}, line=line | {"booking_line_id": LINE}
    )
    accepted = await sync.perform(client, TENANT, work)  # type: ignore[arg-type]
    assert accepted.code == "final_accepted" and accepted.hold is not None and client.calls == [("accept", FINAL_HASH)]
    decline = sync.Work(request={"aa_request_id": uuid.uuid4(), "kind": "decline_final"}, line=work.line)
    declined = await sync.perform(client, TENANT, decline)  # type: ignore[arg-type]
    assert declined.released and declined.code == "final_declined"
    nothing = sync.Work(request={"aa_request_id": uuid.uuid4(), "kind": "accept_final"},
                        line={"booking_line_id": LINE, "bk_hold_id": HOLD, "aa_final": None})  # fmt: skip
    assert (await sync.perform(client, TENANT, nothing)).code == "final_quote_not_pending"  # type: ignore[arg-type]


@pytest.mark.asyncio
async def test_a_proposal_decision_needs_a_waiting_final_price() -> None:
    class Client:
        async def get_hold(self, tenant_id: uuid.UUID, hold_id: str) -> dict:
            return hold_body("applied")

    row = {"proposal_id": PROPOSAL, "status": "sent", "hold_id": HOLD, "hold_final_status": "awaiting_acceptance"}
    with pytest.raises(Conflict) as exc:  # Booking says nothing waits any more
        await final_quote.decide_proposal(Client(), TENANT, row, "accept")  # type: ignore[arg-type]
    assert exc.value.code == "final_quote_not_pending"
    with pytest.raises(Conflict):
        idle = row | {"hold_final_status": None}
        await final_quote.decide_proposal(Client(), TENANT, idle, "accept")  # type: ignore[arg-type]


@pytest.mark.asyncio
async def test_the_proposal_view_reads_the_amounts_live() -> None:
    class Client:
        async def get_hold(self, tenant_id: uuid.UUID, hold_id: str) -> dict:
            return hold_body()

    row = {"hold_id": HOLD, "hold_final_status": "awaiting_acceptance"}
    view = await final_quote.proposal_view(Client(), TENANT, row)  # type: ignore[arg-type]
    assert view == {"status": "awaiting_acceptance", "b2b_total": "550.00", "b2b_provisional_total": "500.00",
                    "currency": "USD"}  # fmt: skip
    empty = {"hold_id": None, "hold_final_status": None}
    none = await final_quote.proposal_view(Client(), TENANT, empty)  # type: ignore[arg-type]
    assert none["status"] is None and none["b2b_total"] is None
