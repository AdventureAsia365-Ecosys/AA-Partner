"""AA-1356 (booking.b2b.v1 1.14; Jira PR-33 rule R1: AA tours are private, FIT): a 1.14 Booking answers no group size
quoted on request. The terms reader takes ``quote_rules.group_on_request_min_pax`` null or absent (and still a
number from a 1.12 / 1.13 Booking, so the CRM can ship first), and the tariff reader a null top-level value. Invented
values only."""

from __future__ import annotations

from typing import Any

import pytest

from app.booking import contract, terms_contract
from tests.aa_fakes import tariff_body, terms_body

AGES = {"child_age_max": 11, "infant_age_max": 1}


@pytest.mark.parametrize(
    ("rules", "expected"),
    [
        ({"quote_validity_days": 14, "group_on_request_min_pax": None, "age_bands": AGES}, None),  # 1.14
        ({"quote_validity_days": 14, "age_bands": AGES}, None),  # the field left out
        ({"quote_validity_days": 14, "group_on_request_min_pax": 9, "age_bands": AGES}, 9),  # a 1.12 / 1.13 Booking
    ],
)
def test_terms_read_a_null_or_missing_group_size(rules: dict[str, Any], expected: int | None) -> None:
    terms = terms_contract.partner_terms(terms_body(quote_rules=rules))
    assert terms["quote_rules"]["group_on_request_min_pax"] == expected
    assert terms["quote_rules"]["quote_validity_days"] == 14 and terms["quote_rules"]["age_bands"] == AGES


@pytest.mark.parametrize("bad", [0, "9", True, -3])
def test_a_group_size_that_is_sent_must_still_be_a_count(bad: Any) -> None:
    rules = {"quote_validity_days": 14, "group_on_request_min_pax": bad, "age_bands": AGES}
    with pytest.raises(contract.ContractError):
        terms_contract.partner_terms(terms_body(quote_rules=rules))


def test_the_tariff_reads_a_null_group_size() -> None:
    body = tariff_body("USD")
    body["group_on_request_min_pax"] = None
    assert contract.tariff(body, "USD").group_on_request_min_pax is None
