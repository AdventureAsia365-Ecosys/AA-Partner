"""What an AA tour price includes (AA-1369; ``booking.b2b.v1`` 1.16 ``TariffItem.includes``; root business owner answer
#2 of 2026-12-02: each AA tour price already includes its hotels and meals, and the price is a reference for the buyer).

Booking sends one block per tour on every tariff row: ``summary`` ("4 nights BB, 2 dinners"; null when the tour is not
priced from hotel nights and meals), ``hotel_nights`` (nights per board: RO, BB, HB, FB, AI), ``meal_services``
(counted by kind: breakfast, lunch, dinner, other), ``source`` (``components``, or ``none`` for a tour AA prices without
components: only the CIS lines) and the CIS ``inclusions`` / ``exclusions`` lines of the tour.

**Tolerant read** (:func:`read`): the block is display text, never a price, so a block that does not read (an older
Booking without it, a malformed part) is ``None`` and the row is shown without it; it never fails the tariff the way a
broken price does (:func:`app.booking.contract.tariff`). Lines are kept as Booking bounds them (30 x 300 characters),
cut again here so a wrong answer cannot grow the page.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

SOURCES = frozenset({"components", "none"})
BOARDS = frozenset({"RO", "BB", "HB", "FB", "AI"})
MEAL_KINDS: tuple[str, ...] = ("breakfast", "lunch", "dinner", "other")
MAX_LINES = 30  # technical-constant: booking.b2b.v1 1.16 TourIncludes.inclusions maxItems (a reader bound)
MAX_LINE_CHARS = 300  # technical-constant: Booking's bound on one CIS line (a reader bound)
MAX_SUMMARY = 300  # technical-constant: booking.b2b.v1 1.16 TourIncludes.summary maxLength
MAX_BOARDS = 5  # technical-constant: one entry per board at most


@dataclass(frozen=True)
class TourIncludes:
    source: str
    summary: str | None
    hotel_nights: tuple[tuple[str, int], ...]  # (board, nights) in Booking's order
    meal_services: tuple[tuple[str, int], ...]  # (kind, count), every kind of MEAL_KINDS
    inclusions: tuple[str, ...]
    exclusions: tuple[str, ...]


def _count(value: Any) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        return None
    return value


def _lines(value: Any) -> tuple[str, ...] | None:
    if value is None:
        return ()
    if not isinstance(value, list):
        return None
    out = [" ".join(v.split())[:MAX_LINE_CHARS] for v in value[:MAX_LINES] if isinstance(v, str)]
    return tuple(v for v in out if v)


def _nights(value: Any) -> tuple[tuple[str, int], ...] | None:
    if value is None:
        return ()
    if not isinstance(value, list):
        return None
    out: list[tuple[str, int]] = []
    for entry in value[:MAX_BOARDS]:
        board = entry.get("meal_plan") if isinstance(entry, dict) else None
        nights = _count(entry.get("nights")) if isinstance(entry, dict) else None
        if board not in BOARDS or not nights:
            return None
        out.append((board, nights))
    return tuple(out)


def _meals(value: Any) -> tuple[tuple[str, int], ...] | None:
    data = value if isinstance(value, dict) else {}
    if value is not None and not isinstance(value, dict):
        return None
    out: list[tuple[str, int]] = []
    for kind in MEAL_KINDS:
        n = _count(data.get(kind, 0))
        if n is None:
            return None
        out.append((kind, n))
    return tuple(out)


def read(value: Any) -> TourIncludes | None:
    """A 1.16 ``TourIncludes`` block, or None when absent or when any part of it does not read (see the module doc)."""
    if not isinstance(value, dict) or value.get("source") not in SOURCES:
        return None
    summary = value.get("summary")
    if summary is not None and not isinstance(summary, str):
        return None
    nights, meals = _nights(value.get("hotel_nights")), _meals(value.get("meal_services"))
    inclusions, exclusions = _lines(value.get("inclusions")), _lines(value.get("exclusions"))
    if nights is None or meals is None or inclusions is None or exclusions is None:
        return None
    text = " ".join(summary.split())[:MAX_SUMMARY] if summary else None
    return TourIncludes(str(value["source"]), text or None, nights, meals, inclusions, exclusions)


def view(found: TourIncludes | None) -> dict[str, Any] | None:
    """The CRM's JSON of the block (the same keys as the contract; no price in it, so no ``b2b_*`` name)."""
    if found is None:
        return None
    return {
        "source": found.source,
        "summary": found.summary,
        "hotel_nights": [{"meal_plan": board, "nights": n} for board, n in found.hotel_nights],
        "meal_services": dict(found.meal_services),
        "inclusions": list(found.inclusions),
        "exclusions": list(found.exclusions),
    }
