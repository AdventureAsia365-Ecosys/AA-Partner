"""AA-1466 (booking.b2b.v1 1.26): AA withdrew the price option the agency picked for an AA line, before a hold.

- The reader (:func:`app.booking.contract.repick_line`): the line's ``lines_to_repick`` entry with the options the
  agency may pick now (opaque refs only, a malformed option dropped); None for a 1.25 answer, another line or an
  unknown reason. A 1.26 quote with the entry validates against the vendored contract copy.
- The sync: such an answer is no quote (no price, no money head), the outcome ``price_option_withdrawn``.
- The line: flagged (a first quote reads ``failed``), the bell rings once per withdrawal; a hold Booking refused with
  ``price_option_withdrawn`` flags it the same way. ``hold`` is no longer offered (and the route's 409 says why);
  ``requote`` and ``release`` stay. Never a DMC's identity.

All names are invented."""

from __future__ import annotations

import datetime as dt
import json
import uuid
from pathlib import Path
from typing import Any

import pytest
import yaml
from jsonschema import Draft202012Validator

from app.booking import aa_lines, contract, refusal_apply, repick, sync, views
from app.proposals import events

SPEC = Path(__file__).resolve().parents[3] / "docs" / "contracts" / "booking.b2b.v1.openapi.yaml"
LINE_ID = uuid.UUID("5d0f6a3e-1c2b-4f7a-9e8d-7c6b5a4f1466")
TRIP_ID = uuid.UUID("7a0f6a3e-1c2b-4f7a-9e8d-7c6b5a4f1466")
DEFAULT = "opt_1a2b3c4d5e6f7a8b9c0d"
GONE = "opt_9f8e7d6c5b4a39281706"


def _schema(name: str) -> Draft202012Validator:
    schemas = yaml.safe_load(SPEC.read_text(encoding="utf-8"))["components"]["schemas"]
    text = json.dumps({"$defs": schemas, **schemas[name]}).replace("#/components/schemas/", "#/$defs/")
    return Draft202012Validator(json.loads(text))


def _quote(**over: Any) -> dict[str, Any]:
    quote = {
        "quote_id": "q-1466", "currency": "USD",
        "fx": {"base_currency": "USD", "quote_currency": "USD", "rate_per_usd": "1", "rate_date": "2026-12-23",
               "source": "base"},
        "valid_until": "2027-01-06T00:00:00Z", "price_hash": "e" * 64, "lines": [],
        "total_b2b_price": {"amount": "0.00", "currency": "USD"},
        "lines_to_repick": [{
            "line_ref": str(LINE_ID), "reason": "price_option_withdrawn",
            "price_options": [
                {"price_option_ref": DEFAULT, "default": True, "b2b_price": {"amount": "2195.13", "currency": "USD"}},
                {"price_option_ref": "not a ref!", "default": False, "b2b_price": None},
            ],
        }],
    }  # fmt: skip
    quote.update(over)
    return quote


# ── the reader ───────────────────────────────────────────────────────────────────────────────────


def test_a_1_26_quote_with_a_line_to_repick_validates() -> None:
    good = _quote()
    good["lines_to_repick"][0]["price_options"].pop()
    assert not list(_schema("Quote").iter_errors(good))
    assert "price_option_withdrawn" in yaml.safe_load(SPEC.read_text())["components"]["schemas"]["Problem"][
        "properties"]["error"]["enum"]  # fmt: skip


def test_the_reader_keeps_opaque_refs_only() -> None:
    found = contract.repick_line(_quote(), str(LINE_ID))
    assert found == contract.RepickLine(str(LINE_ID), (contract.PriceOption(DEFAULT, True),))


@pytest.mark.parametrize(
    "quote",
    [
        _quote(lines_to_repick=None),  # a 1.25 Booking
        {k: v for k, v in _quote().items() if k != "lines_to_repick"},
        _quote(lines_to_repick=[{"line_ref": "another", "reason": "price_option_withdrawn", "price_options": []}]),
        _quote(lines_to_repick=[{"line_ref": str(LINE_ID), "reason": "something_new", "price_options": []}]),
    ],
)
def test_no_entry_for_this_line(quote: dict[str, Any]) -> None:
    assert contract.repick_line(quote, str(LINE_ID)) is None


# ── the sync ─────────────────────────────────────────────────────────────────────────────────────


class _Client:
    def __init__(self, answer: dict[str, Any]) -> None:
        self.answer = answer

    async def quote(self, _tenant: Any, _body: dict[str, Any]) -> dict[str, Any]:
        return self.answer

    async def price_parity(self, *_args: Any) -> dict[str, Any]:  # pragma: no cover — never asked for such a line
        raise AssertionError("no from price for a line Booking did not price")


def _line() -> dict[str, Any]:
    return {
        "booking_line_id": LINE_ID, "aa_component_id": "tp:1", "aa_component_kind": "trip_plan",
        "aa_currency": "USD", "aa_pax": json.dumps({"adult": 2, "price_option_ref": GONE}), "departure_id": None,
        "service_from": dt.date(2027, 3, 1), "aa_quote_version": 1, "aa_tour_source_id": "T-100",
    }  # fmt: skip


@pytest.mark.asyncio
async def test_the_requote_answer_is_no_quote_and_no_price() -> None:
    out = await sync._quote(_Client(_quote()), uuid.uuid4(), _line())  # type: ignore[arg-type]
    assert out.quote is None and out.code == "price_option_withdrawn" and not out.failed
    assert out.repick is not None and [o.price_option_ref for o in out.repick.options] == [DEFAULT]


class _Conn:
    def __init__(self, code: str | None) -> None:
        self.code = code
        self.writes: list[tuple[str, tuple[Any, ...]]] = []

    async def fetchval(self, _sql: str, *_args: Any) -> Any:
        return self.code

    async def execute(self, sql: str, *args: Any) -> None:
        self.writes.append((sql, args))


class _Ctx:
    def __init__(self, code: str | None) -> None:
        self.conn = _Conn(code)
        self.audits: list[tuple[Any, ...]] = []

    def audit(self, *args: Any, **kwargs: Any) -> None:
        self.audits.append((*args, kwargs.get("reason")))


@pytest.fixture
def bells(monkeypatch: pytest.MonkeyPatch) -> list[tuple[Any, ...]]:
    rung: list[tuple[Any, ...]] = []

    async def record(_ctx: Any, trip_id: uuid.UUID, name: str, **kwargs: Any) -> uuid.UUID:
        rung.append((trip_id, name, kwargs.get("bell"), kwargs.get("detail")))
        return uuid.uuid4()

    monkeypatch.setattr(events, "record", record)
    return rung


@pytest.mark.asyncio
@pytest.mark.parametrize(("sub", "sql"), [("quoted", repick.RESULT_SQL), ("pending", repick.SUB_SQL)])
async def test_the_line_is_flagged_and_the_owner_told_once(bells: list[Any], sub: str, sql: str) -> None:
    ctx = _Ctx(None)
    cur = {"booking_line_id": LINE_ID, "trip_id": TRIP_ID, "aa_sub_status": sub}
    assert await repick.flag(ctx, cur) is True  # type: ignore[arg-type]
    ((written, args),) = ctx.conn.writes
    assert written == sql and args[-1] == "price_option_withdrawn"
    assert (args[1] == "failed") is (sub == "pending")  # a first quote reads failed; a quoted line keeps its sub-status
    assert bells == [(TRIP_ID, events.AA_PRICE_OPTION_WITHDRAWN, True, {"booking_line_id": str(LINE_ID)})]
    assert "money" not in " ".join(w for w, _ in ctx.conn.writes)  # the line keeps its price
    # Told again: no second bell.
    assert await repick.flag(_Ctx("price_option_withdrawn"), cur) is False  # type: ignore[arg-type]
    assert len(bells) == 1


@pytest.mark.asyncio
async def test_a_refused_hold_flags_the_line_the_same_way(monkeypatch: pytest.MonkeyPatch) -> None:
    flagged: list[Any] = []

    async def flag(_ctx: Any, cur: dict[str, Any]) -> bool:
        flagged.append(cur["booking_line_id"])
        return True

    monkeypatch.setattr(repick, "flag", flag)
    cur = {"booking_line_id": LINE_ID, "trip_id": TRIP_ID, "aa_sub_status": "quoted", "bk_hold_id": None}
    await refusal_apply.apply_refusal(_Ctx(None), "hold", cur, [], "price_option_withdrawn", False)  # type: ignore[arg-type]
    assert flagged == [LINE_ID]


# ── the line ─────────────────────────────────────────────────────────────────────────────────────


def _row(code: str | None) -> dict[str, Any]:
    return {
        "supplier_kind": "aa", "status": "planning", "aa_sub_status": "quoted", "aa_tour_source_id": "T-100",
        "aa_component_kind": "trip_plan", "aa_currency": "USD",
        "aa_pax": json.dumps({"adult": 2, "price_option_ref": GONE}),
        "quote_valid_until": None, "hold_expires_at": None, "bk_hold_id": None, "bk_booking_id": None,
        "from_price": None, "below_from_price": None, "aa_decline_code": None, "aa_result_code": code,
        "aa_supplier_state": None,
    }  # fmt: skip


def test_a_flagged_line_offers_no_hold_until_the_agency_picks_again() -> None:
    assert views.actions(_row(None), "proposal") == ["hold", "release", "requote"]
    assert views.actions(_row("price_option_withdrawn"), "proposal") == ["release", "requote"]
    block = views.aa_block(_row("price_option_withdrawn"), "proposal")
    assert block["price_option_withdrawn"] is True and block["result_code"] == "price_option_withdrawn"
    assert views.aa_block(_row(None), "proposal")["price_option_withdrawn"] is False
    refused = aa_lines._not_allowed("hold", _row("price_option_withdrawn"))
    assert refused.status_code == 409 and refused.code == "price_option_withdrawn"
