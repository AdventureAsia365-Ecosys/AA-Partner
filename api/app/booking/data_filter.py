"""B2B data filter, agency to AA (root data standards, "B2B data filter policy"; tech lead S305).

What the CRM sends AA for a quote or a hold is the party size, ages, dates, the room set-up and the services: never a
traveller's name, e-mail, phone, passport or address. The quote bodies (:func:`app.booking.sync.quote_body`,
:func:`app.proposals.aa_options.quote_body`) pick their keys one by one; the room set-up is stored as JSON on the line,
so it is copied through :func:`rooms_out`, which keeps only the contract's ``Room`` keys (an extra key, even one a
later screen adds, never reaches AA and its suppliers).
"""

from __future__ import annotations

from typing import Any

ROOM_KEYS = ("room_type_id", "occupancy", "count")  # contract booking.b2b.v1 Room (additionalProperties: false)


def rooms_out(rooms: Any) -> list[dict[str, Any]]:
    """The room set-up as the contract's ``Room`` objects: only :data:`ROOM_KEYS`, other keys and non-objects
    dropped."""
    if not isinstance(rooms, list):
        return []
    return [{k: room[k] for k in ROOM_KEYS if k in room} for room in rooms if isinstance(room, dict)]
