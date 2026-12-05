"""AA-1262 fix pass: the "New trip" drawer's choices are the admin-editable setting ``crm.intake.member_trip_sources``
(crm-095, :mod:`app.intake.trip_sources`), not a code literal: the seeded default, the shape rule the registry
enforces on a change, an agency's own list, and the fallback when a stored value breaks the rule.
"""

from __future__ import annotations

import uuid
from typing import Any

import pytest

from app import platform_settings as ps
from app.errors import ServiceError
from app.intake import trip_sources
from app.intake.trip_sources import Source
from app.platform_settings import service
from app.platform_settings.reader import _Row

TENANT = uuid.UUID("00000000-0000-4000-8000-0000000012b1")


@pytest.fixture(autouse=True)
def _clean() -> Any:
    ps.invalidate()
    ps.READER._snapshot = {}
    yield
    ps.invalidate()
    ps.READER._snapshot = None


def approved(value: Any) -> None:
    ps.READER._snapshot[(ps.MEMBER_TRIP_SOURCES, None)] = _Row(value=value, version=2)  # type: ignore[index]


def test_the_seeded_default_is_the_five_choices_the_drawer_shipped_with() -> None:
    d = ps.definition(ps.MEMBER_TRIP_SOURCES)
    assert (d.scope_kind, d.value_type, d.enforced) == ("platform+tenant", "json", True)
    assert trip_sources.default() == [
        Source(code="phone", channel="phone"),
        Source(code="walk_in"),
        Source(code="email", channel="email"),
        Source(code="whatsapp", channel="whatsapp"),
        Source(code="agent_created", label={"en": "Other", "vi": "Khác"}),
    ]
    assert trip_sources.problem(d.default_value) is None


@pytest.mark.parametrize(
    ("value", "needle"),
    [
        ({"code": "phone"}, "a list"),
        ([], "a list"),
        ([{"code": f"c{i}", "label": {"en": "C"}} for i in range(21)], "a list"),
        (["phone"], "an object"),
        ([{"code": "phone", "colour": "red"}], "an object"),
        ([{"code": "Phone"}], "lowercase"),
        ([{"code": "a" * 41, "label": {"en": "Long"}}], "lowercase"),
        ([{"code": "website_form"}], "another intake path"),
        ([{"code": "import"}], "another intake path"),
        ([{"code": "phone"}, {"code": "phone"}], "twice"),
        ([{"code": "phone", "channel": "sms"}], "channel"),
        ([{"code": "zalo"}], "label {en, vi} is required"),
        ([{"code": "zalo", "label": {"vi": "Zalo"}}], "label.en is required"),
        ([{"code": "zalo", "label": {"de": "Zalo"}}], "en and / or vi"),
        ([{"code": "zalo", "label": {"en": " "}}], "printable"),
        ([{"code": "zalo", "label": {"en": "Z" * 41}}], "printable"),
        ([{"code": "zalo", "label": {"en": "Za\nlo"}}], "printable"),
    ],
)
def test_the_shape_rule_refuses(value: Any, needle: str) -> None:
    found = trip_sources.problem(value)
    assert found is not None and needle in found, found


def test_the_shape_rule_accepts_an_agency_list() -> None:
    value = [
        {"code": "zalo", "channel": "phone", "label": {"en": "Zalo", "vi": "Zalo"}},
        {"code": "trade_fair", "label": {"en": "Trade fair"}},
        {"code": "phone", "label": {"vi": "Điện thoại"}},  # a known code may relabel one language only
    ]
    assert trip_sources.problem(value) is None
    assert trip_sources.parse(value)[0] == Source(code="zalo", channel="phone", label={"en": "Zalo", "vi": "Zalo"})


@pytest.mark.asyncio
async def test_the_agency_reads_the_value_in_force_and_falls_back_on_a_broken_one() -> None:
    assert await trip_sources.for_agency(object(), TENANT) == trip_sources.default()
    approved([{"code": "zalo", "label": {"en": "Zalo"}}, {"code": "phone", "channel": "phone"}])
    assert [s.code for s in await trip_sources.for_agency(object(), TENANT)] == ["zalo", "phone"]
    approved([{"code": "website_form"}])  # written around the registry: the default is served
    assert await trip_sources.for_agency(object(), TENANT) == trip_sources.default()


def test_the_registry_refuses_a_change_that_breaks_the_shape() -> None:
    d = ps.definition(ps.MEMBER_TRIP_SOURCES)
    service.check_value(d, [{"code": "zalo", "label": {"en": "Zalo"}}])
    with pytest.raises(ServiceError) as err:
        service.check_value(d, [{"code": "zalo"}])
    assert err.value.status_code == 422 and err.value.code == "out_of_bounds"
    with pytest.raises(ServiceError):
        service.check_value(d, {"en": "not a list"})
