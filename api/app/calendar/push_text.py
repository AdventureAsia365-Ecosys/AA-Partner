"""The text of a pushed calendar event (AA-1011, S310): a title the member reads at a glance and a short description
with a link back to the CRM.

=============  =====================================================  ==============================================
kind           title (EN)                                             title (VI)
=============  =====================================================  ==============================================
``departure``  ``Departure: <trip title> (<n> travellers)``           ``Khởi hành: <trip title> (<n> khách)``
``task``       ``Task: <task kind> · <trip title>``                    ``Việc: <task kind> · <trip title>``
=============  =====================================================  ==============================================

Only what the CRM already shows the member on that trip: the trip title (every role sees every trip of the agency,
``Action.TRIP_VIEW``), the party size and the task's kind. Never a client's name from the client record, an e-mail,
an amount or a task's own sealed title (``title_enc``, a custom task reads "Task"). The task kind is the code made
readable (``collect_deposit`` -> "Collect deposit"); the worded EN / VI labels live in the web
(``web/lib/i18nTripCodes.ts``), not here. A missing trip title falls back to the short trip reference.

This text is written into the member's own calendar only. The ICS feed (:mod:`app.calendar.ics`) keeps its fixed
labels: its URL is a bearer link that may be shared, the push goes to an account the member signed in to.

The locale is EN unless the caller passes ``vi``; the push passes none today (no member locale is stored server side).
"""

from __future__ import annotations

import re
from typing import Any

LOCALES = ("en", "vi")
TRIP_TITLE_MAX = 60  # technical-constant: characters of the trip title in an event title (then "…")
TITLE_MAX = 120  # technical-constant: characters of a whole event title
SHORT_REF = 8  # the short trip reference (the ICS feed's)
_SPACE = re.compile(r"\s+")
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")

TEXT = {
    "en": {
        "departure": "Departure",
        "task": "Task",
        "trip": "trip",
        "travellers_one": "1 traveller",
        "travellers": "{n} travellers",
        "open": "Open in the CRM: {url}",
        "fallback": "From your partner CRM",
    },
    "vi": {
        "departure": "Khởi hành",
        "task": "Việc",
        "trip": "chuyến",
        "travellers_one": "1 khách",
        "travellers": "{n} khách",
        "open": "Mở trong CRM: {url}",
        "fallback": "Từ CRM đối tác của bạn",
    },
}


def _locale(locale: str | None) -> dict[str, str]:
    return TEXT[locale if locale in LOCALES else "en"]


def clip(text: str, limit: int) -> str:
    """One line (control characters and runs of white space become one space), at most ``limit`` characters."""
    flat = _SPACE.sub(" ", _CONTROL.sub(" ", text)).strip()
    return flat if len(flat) <= limit else flat[: limit - 1].rstrip() + "…"


def _trip_name(event: dict[str, Any], words: dict[str, str]) -> str | None:
    title = clip(str(event.get("title") or ""), TRIP_TITLE_MAX)
    if title:
        return title
    trip = event.get("trip_id")
    return f"{words['trip']} {str(trip)[:SHORT_REF]}" if trip else None


def _travellers(event: dict[str, Any], words: dict[str, str]) -> str | None:
    n = event.get("travellers")
    if not isinstance(n, int) or isinstance(n, bool) or n < 1:
        return None
    return words["travellers_one"] if n == 1 else words["travellers"].format(n=n)


def _task_kind(kind: Any) -> str | None:
    if not isinstance(kind, str) or not kind or kind.startswith("custom_"):
        return None
    words = kind.replace("_", " ").strip()
    return words[:1].upper() + words[1:]


def title(event: dict[str, Any], locale: str | None = None) -> str:
    """The event title (see the module table)."""
    words = _locale(locale)
    trip = _trip_name(event, words)
    if event.get("kind") == "departure":
        party = _travellers(event, words)
        text = f"{words['departure']}: {trip or '-'}" + (f" ({party})" if party else "")
        return clip(text, TITLE_MAX)
    parts = [p for p in (_task_kind(event.get("task_kind")), trip) if p]
    return clip(f"{words['task']}: {' · '.join(parts)}" if parts else words["task"], TITLE_MAX)


def description(event: dict[str, Any], web_origin: str, locale: str | None = None) -> str:
    """One line: the deep link to the trip (or to the task list for a task without a trip) on the agency host."""
    words = _locale(locale)
    if not web_origin:
        return words["fallback"]
    trip = event.get("trip_id")
    url = f"{web_origin}/pipeline/{trip}" if trip else f"{web_origin}/tasks"
    return words["open"].format(url=url)
