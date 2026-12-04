"""AA-1369: the CRM reads a quote line's warnings (booking.b2b.v1 1.16 ``QuoteLine.warnings``) tolerantly, and the
builder's live AA quote carries them (shown at quote time, never stored)."""

from __future__ import annotations

import datetime as dt
from decimal import Decimal
from typing import Any

import pytest

from app.booking import quote_warnings
from app.proposals import aa_options

WARN = {"code": "double_dinner", "date": "2027-03-01", "meal_plan": "HB"}


def _quote(*lines: dict[str, Any]) -> dict[str, Any]:
    """The shape Booking's POST /b2b/v1/quotes answers: the Quote object itself, no wrapper."""
    return {"quote_id": "q1", "currency": "USD", "lines": list(lines)}


def test_the_lines_warnings_are_read() -> None:
    data = _quote({"line_ref": "other", "warnings": [WARN]}, {"line_ref": "mine", "warnings": [WARN]})
    assert quote_warnings.of_line(data, "mine") == (WARN,)
    assert quote_warnings.of_line(data, "missing") == ()


def test_a_wrapped_quote_is_still_read() -> None:
    wrapped = {"quote": _quote({"line_ref": "mine", "warnings": [WARN]})}
    assert quote_warnings.of_line(wrapped, "mine") == (WARN,)


@pytest.mark.asyncio
async def test_warnings_are_read_from_the_answer_the_booking_client_returns() -> None:
    """S304 regression: the warnings reader takes the same answer as the price reader (contract.quote_line), i.e.
    what BookingClient.quote returns for POST /b2b/v1/quotes (the Quote itself, no wrapper)."""
    import uuid

    from app.booking import contract
    from tests.aa_fakes import FakeBooking, booking_client

    body = {"proposal_ref": "crm-line:L1", "proposal_version": 1, "currency": "USD",
            "lines": [{"line_ref": "L1", "component_id": "tp:1", "service_date": "2027-03-01",
                       "pax": {"adult": 2}}]}  # fmt: skip
    answer = await booking_client(FakeBooking()).quote(uuid.UUID(int=1), body)
    answer["lines"][0]["warnings"] = [WARN]
    assert contract.quote_line(answer, "L1").quote_id  # the price reader takes this shape
    assert quote_warnings.of_line(answer, "L1") == (WARN,)


@pytest.mark.parametrize(
    "raw",
    [
        None,  # an older Booking (before 1.16)
        "double_dinner",
        [{"code": "later_kind", "date": "2027-03-01", "meal_plan": "HB"}],  # a reader ignores an unknown code
        [{"code": "double_dinner", "date": "03/01/2027", "meal_plan": "HB"}],
        [{"code": "double_dinner", "date": "2027-03-01", "meal_plan": "XB"}],
        [{"code": "double_dinner", "date": "2027-03-01"}],
        ["double_dinner"],
    ],
)
def test_an_entry_that_does_not_read_is_left_out_never_an_error(raw: Any) -> None:
    assert quote_warnings.of_line(_quote({"line_ref": "mine", "warnings": raw}), "mine") == ()


def test_only_known_entries_are_kept_in_order_and_bounded() -> None:
    later = {"code": "double_dinner", "date": "2027-03-02", "meal_plan": "FB", "extra": "dropped"}
    raw = [WARN, {"code": "later_kind"}, later]
    assert quote_warnings.read(raw) == (WARN, {"code": "double_dinner", "date": "2027-03-02", "meal_plan": "FB"})
    assert len(quote_warnings.read([WARN] * 500)) == quote_warnings.MAX_WARNINGS
    assert quote_warnings.of_line("not a quote", "mine") == () and quote_warnings.of_line({"quote": []}, "x") == ()


def test_a_refresh_lists_each_warning_with_its_option() -> None:
    now = dt.datetime(2027, 1, 1, tzinfo=dt.UTC)
    warned = aa_options.AaQuote("q1", Decimal("1"), "instant", now, None, (WARN,))
    plain = aa_options.AaQuote("q2", Decimal("1"), "instant", now, None)
    answers = [({"option_id": "o1"}, warned), ({"option_id": "o2"}, plain)]
    assert aa_options.refresh_warnings(answers) == [{"option_id": "o1", **WARN}]
