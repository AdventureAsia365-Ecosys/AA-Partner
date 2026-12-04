"""The warnings of an AA quote line (AA-1369; ``booking.b2b.v1`` 1.16 ``QuoteLine.warnings``).

Booking answers each quote line with ``warnings``: today only ``double_dinner`` (``{code, date, meal_plan}``): the
hotel night of ``date`` is on ``meal_plan`` (HB, FB or AI, a board with dinner) and a dinner service is also priced
that day, so the travellers may get two dinners. A warning only: the price is as quoted, AA checks it with its
supplier.

**Tolerant read** (:func:`of_line`): display text, never a price, so an entry that does not read (an unknown code, a
bad date, a board outside the contract's list) is left out and the quote is never failed by it (a reader ignores a
code it does not know, as the contract says). An older Booking without the field reads as no warning. Kept out of
:mod:`app.booking.contract` (that file sits at its 800-line ratchet); the strict price reader there has already
checked that the quote answers the line exactly once.

Where the CRM shows it: the proposal builder, at quote time (adding an AA item, "Refresh AA prices"): the answer
carries ``aa_warnings`` and the page says "Possible double dinner". Nothing is stored (no CRM column holds it yet).
"""

from __future__ import annotations

import datetime as dt
from typing import Any

CODES = frozenset({"double_dinner"})
BOARDS = frozenset({"RO", "BB", "HB", "FB", "AI"})
MAX_WARNINGS = 60  # technical-constant: at most one warning per night of a 60-night line (a reader bound)


def _one(raw: Any) -> dict[str, str] | None:
    if not isinstance(raw, dict) or raw.get("code") not in CODES:
        return None
    date, board = raw.get("date"), raw.get("meal_plan")
    if not isinstance(date, str) or board not in BOARDS:
        return None
    try:
        day = dt.date.fromisoformat(date)
    except ValueError:
        return None
    return {"code": str(raw["code"]), "date": day.isoformat(), "meal_plan": str(board)}


def read(raw: Any) -> tuple[dict[str, str], ...]:
    """A line's ``warnings`` list, the entries that read (in Booking's order, at most :data:`MAX_WARNINGS`)."""
    if not isinstance(raw, list):
        return ()
    return tuple(w for w in (_one(x) for x in raw[:MAX_WARNINGS]) if w is not None)


def of_line(data: Any, line_ref: str) -> tuple[dict[str, str], ...]:
    """The warnings of the line ``line_ref`` of a ``Quote`` answer (none when the answer has no such line)."""
    # Booking's POST /b2b/v1/quotes answers the Quote object itself (contract.quote_line reads it the same way);
    # a {"quote": {...}} wrapper is still read for a caller that wraps it (S304: the wrapped-only read missed every
    # live warning).
    quote = data.get("quote", data) if isinstance(data, dict) else None
    lines = quote.get("lines") if isinstance(quote, dict) else None
    for line in lines if isinstance(lines, list) else []:
        if isinstance(line, dict) and line.get("line_ref") == line_ref:
            return read(line.get("warnings"))
    return ()
