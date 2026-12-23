"""AA-1477 (booking.b2b.v1 1.27): a tariff row without an end date reads as ``valid_to`` None, whether Booking sends
null (1.27) or the 9999-12-31 of an older Booking, and the CRM's view says null (the page shows "no end date"); the
count of tours Booking left out (``skipped``) is passed on, None from an older Booking."""

from __future__ import annotations

import datetime as dt
import json
import re
from pathlib import Path

import pytest
import yaml
from jsonschema import Draft202012Validator

from app.booking import contract
from app.booking import tariff as aa_tariff
from tests.aa_fakes import tariff_body, tariff_item

SPEC = Path(__file__).resolve().parents[3] / "docs" / "contracts" / "booking.b2b.v1.openapi.yaml"


def _body(**over: object) -> dict[str, object]:
    return {**tariff_body(), "items": [tariff_item(**over)]}


@pytest.mark.parametrize("valid_to", [None, "9999-12-31"])
def test_a_row_without_an_end_date_reads_as_none_and_is_viewed_as_null(valid_to: str | None) -> None:
    t = contract.tariff(_body(valid_to=valid_to))
    assert t.items[0].valid_to is None
    view = aa_tariff.view(t)
    assert view["items"][0]["valid_to"] is None
    assert re.search(r"\b9999\b", json.dumps(view)) is None


def test_a_dated_row_keeps_its_end_and_an_end_before_the_start_is_still_refused() -> None:
    assert contract.tariff(_body(valid_to="2031-03-31")).items[0].valid_to == dt.date(2031, 3, 31)
    with pytest.raises(contract.ContractError):
        contract.tariff(_body(valid_from="2031-03-31", valid_to="2031-01-05"))


def test_the_count_of_skipped_tours_is_passed_on() -> None:
    assert aa_tariff.view(contract.tariff({**tariff_body(), "skipped": 2}))["skipped"] == 2
    assert aa_tariff.view(contract.tariff(tariff_body()))["skipped"] is None  # an older Booking says nothing
    with pytest.raises(contract.ContractError):
        contract.tariff({**tariff_body(), "skipped": -1})


def test_a_1_27_body_with_no_end_date_and_skipped_tours_meets_the_contract_copy() -> None:
    doc = yaml.safe_load(SPEC.read_text(encoding="utf-8"))
    assert doc["info"]["version"] == "1.27"
    schemas = doc["components"]["schemas"]
    text = json.dumps({"$defs": schemas, **schemas["Tariff"]}).replace("#/components/schemas/", "#/$defs/")
    known = {k: v for k, v in tariff_body().items() if k in schemas["Tariff"]["properties"]}  # no fake future field
    body = {**known, "items": [tariff_item(valid_to=None)], "skipped": 1}
    assert not list(Draft202012Validator(json.loads(text)).iter_errors(body))
    assert list(Draft202012Validator(json.loads(text)).iter_errors({**body, "skipped": -1}))
