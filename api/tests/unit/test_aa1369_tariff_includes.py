"""AA-1369 (booking.b2b.v1 1.16): what an AA tour price includes on the agency's AA prices page.

The tariff reader keeps each row's ``includes`` block (the hotel nights per board, the meal services and the CIS
lines), the CRM's JSON passes it on under the same keys (no price in it, so the margin serializer leaves it), an older
Booking without it reads as before (None), and a malformed block is dropped without failing the tariff (display text,
never a price)."""

from __future__ import annotations

from typing import Any

import pytest

from app.booking import contract, tariff_includes
from app.booking import tariff as aa_tariff
from app.margin import strip_margin
from tests.aa_fakes import tariff_body, tariff_item

BLOCK: dict[str, Any] = {
    "source": "components",
    "summary": "4 nights BB, 2 dinners",
    "hotel_nights": [{"meal_plan": "BB", "nights": 4}],
    "meal_services": {"breakfast": 0, "lunch": 0, "dinner": 2, "other": 0},
    "inclusions": ["Accommodation in twin share", "Daily breakfast and 2 dinners"],
    "exclusions": ["International flights"],
}


def _tariff(**over: Any) -> dict[str, Any]:
    body = tariff_body()
    body["items"] = [tariff_item(**over)]
    return body


def test_read_keeps_the_block() -> None:
    found = tariff_includes.read(BLOCK)
    assert found is not None
    assert found.summary == "4 nights BB, 2 dinners"
    assert found.hotel_nights == (("BB", 4),)
    assert dict(found.meal_services) == {"breakfast": 0, "lunch": 0, "dinner": 2, "other": 0}
    assert found.inclusions == ("Accommodation in twin share", "Daily breakfast and 2 dinners")
    assert tariff_includes.view(found) == BLOCK


def test_hand_priced_tour_has_cis_lines_only() -> None:
    block = {"source": "none", "summary": None, "hotel_nights": [], "meal_services": {}, "inclusions": ["Guide"]}
    view = tariff_includes.view(tariff_includes.read(block))
    assert view == {
        "source": "none",
        "summary": None,
        "hotel_nights": [],
        "meal_services": {"breakfast": 0, "lunch": 0, "dinner": 0, "other": 0},
        "inclusions": ["Guide"],
        "exclusions": [],
    }


@pytest.mark.parametrize(
    "bad",
    [
        None,
        "4 nights BB",
        {**BLOCK, "source": "package"},
        {**BLOCK, "summary": 4},
        {**BLOCK, "hotel_nights": [{"meal_plan": "XX", "nights": 4}]},
        {**BLOCK, "hotel_nights": [{"meal_plan": "BB", "nights": 0}]},
        {**BLOCK, "hotel_nights": "BB"},
        {**BLOCK, "meal_services": {"dinner": -1}},
        {**BLOCK, "meal_services": {"dinner": True}},
        {**BLOCK, "meal_services": [2]},
        {**BLOCK, "inclusions": "Accommodation"},
    ],
)
def test_a_block_that_does_not_read_is_none(bad: Any) -> None:
    assert tariff_includes.read(bad) is None


def test_lines_are_bounded_and_folded() -> None:
    block = {**BLOCK, "inclusions": ["  a \n b  ", "", 7, *(f"line {i}" for i in range(40))], "exclusions": None}
    found = tariff_includes.read(block)
    assert found is not None
    assert found.inclusions[0] == "a b"
    assert len(found.inclusions) <= tariff_includes.MAX_LINES
    assert found.exclusions == ()
    long = tariff_includes.read({**BLOCK, "inclusions": ["x" * 900], "summary": "y" * 900})
    assert long is not None
    assert len(long.inclusions[0]) == tariff_includes.MAX_LINE_CHARS
    assert long.summary is not None and len(long.summary) == tariff_includes.MAX_SUMMARY


def test_tariff_reader_and_view_carry_includes() -> None:
    read = contract.tariff(_tariff(includes=BLOCK), "USD")
    assert tariff_includes.read(read.items[0].includes) == tariff_includes.read(BLOCK)
    item = aa_tariff.view(read)["items"][0]
    assert item["includes"] == BLOCK


def test_older_booking_and_broken_block_keep_the_row() -> None:
    older = aa_tariff.view(contract.tariff(_tariff(), "USD"))["items"][0]
    assert older["includes"] is None
    broken = aa_tariff.view(contract.tariff(_tariff(includes={"source": "components", "hotel_nights": 3}), "USD"))
    assert broken["items"][0]["includes"] is None
    assert broken["items"][0]["b2b_price_per_person"] == {"amount": "388.00", "currency": "USD"}


def test_margin_serializer_keeps_includes_for_every_role() -> None:
    body = aa_tariff.view(contract.tariff(_tariff(includes=BLOCK), "USD"))
    stripped = strip_margin(body)
    assert stripped["items"][0]["includes"] == BLOCK
    assert "b2b_price" not in stripped["items"][0]


def test_studio_view_passes_includes_on() -> None:
    import json

    body = json.dumps(aa_tariff.view(contract.tariff(_tariff(includes=BLOCK), "USD"))).encode()
    assert aa_tariff.studio_view(body)["items"][0]["includes"] == BLOCK
