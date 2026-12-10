"""AA-1011 S310: the title and description of a pushed calendar event (:mod:`app.calendar.push_text`)."""

from __future__ import annotations

import pytest

from app.calendar import push_text

TRIP = "00000000-0000-4000-8000-00000000a001"


def _departure(**over: object) -> dict[str, object]:
    return {"kind": "departure", "id": f"departure-{TRIP}", "trip_id": TRIP, "title": "Lotus coast", "travellers": 4,
            **over}  # fmt: skip


@pytest.mark.parametrize(
    ("event", "locale", "want"),
    [
        (_departure(), None, "Departure: Lotus coast (4 travellers)"),
        (_departure(), "en", "Departure: Lotus coast (4 travellers)"),
        (_departure(), "vi", "Khởi hành: Lotus coast (4 khách)"),
        (_departure(), "fr", "Departure: Lotus coast (4 travellers)"),  # an unknown locale reads EN
        (_departure(travellers=1), None, "Departure: Lotus coast (1 traveller)"),
        (_departure(travellers=None), None, "Departure: Lotus coast"),
        (_departure(travellers=0), "vi", "Khởi hành: Lotus coast"),
        (_departure(title=""), None, "Departure: trip 00000000 (4 travellers)"),
        (_departure(title=None), "vi", "Khởi hành: chuyến 00000000 (4 khách)"),
        (
            {"kind": "task", "task_kind": "collect_deposit", "trip_id": TRIP, "title": "Lotus coast"},
            None,
            "Task: Collect deposit · Lotus coast",
        ),  # fmt: skip
        (
            {"kind": "task", "task_kind": "collect_deposit", "trip_id": TRIP, "title": "Lotus coast"},
            "vi",
            "Việc: Collect deposit · Lotus coast",
        ),  # fmt: skip
        ({"kind": "task", "task_kind": "reply_inquiry", "trip_id": None, "title": None}, None, "Task: Reply inquiry"),
        (
            {"kind": "task", "task_kind": "custom_9f2a", "trip_id": TRIP, "title": "Lotus coast"},
            None,
            "Task: Lotus coast",
        ),  # fmt: skip
        ({"kind": "task", "task_kind": "custom_9f2a", "trip_id": None, "title": None}, "vi", "Việc"),
    ],
)
def test_titles_en_and_vi(event: dict[str, object], locale: str | None, want: str) -> None:
    assert push_text.title(event, locale) == want


def test_long_names_are_truncated_and_flattened() -> None:
    long = "Grand " + "Mekong " * 40 + "family journey"
    got = push_text.title(_departure(title=long, travellers=12))
    trip_part = got.removeprefix("Departure: ").removesuffix(" (12 travellers)")
    assert len(trip_part) == push_text.TRIP_TITLE_MAX and trip_part.endswith("…")
    assert got.endswith("(12 travellers)") and len(got) <= push_text.TITLE_MAX
    messy = _departure(title="Lotus\n\tcoast\x00  trip", travellers=None)
    assert push_text.title(messy) == "Departure: Lotus coast trip"
    task = {"kind": "task", "task_kind": "x_" * 100, "trip_id": TRIP, "title": long}
    assert len(push_text.title(task)) == push_text.TITLE_MAX


def test_description_links_the_trip_or_the_task_list_on_the_agency_host() -> None:
    origin = "https://portal.test"
    assert push_text.description(_departure(), origin) == f"Open in the CRM: {origin}/pipeline/{TRIP}"
    assert push_text.description({"kind": "task", "trip_id": None}, origin, "vi") == f"Mở trong CRM: {origin}/tasks"
    assert push_text.description(_departure(), "") == "From your partner CRM"
    assert "Lotus" not in push_text.description(_departure(), origin)  # the title stays in the title only
