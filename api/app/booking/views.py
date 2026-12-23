"""What the agency sees of an AA line (AA-947): the ``aa`` block of a line view and the AA-aware Lost hint.

Pure functions over the columns :mod:`app.ledger.lines` selects (crm-017), so the ledger and the trip's Bookings tab
show the same thing. Nothing here is margin-bearing: AA's public "from" price is public, and the money of an AA line
stays in the line's keyed ``money`` block (cost / sell), which the margin serializer handles.

``supplier`` (AA-1357, crm-093) is what AA's suppliers answered before the agency quotes: ``{state, due_at}`` with
state ``waiting`` (the line reads "Waiting for supplier" and the due time), ``confirmed``, ``price_changed``,
``declined`` or ``not_requested``; None when no supplier was asked.

The ``actions`` list is what a member may ask for now (the route checks again):

- ``hold``: a quoted line (or one whose hold expired) of an open trip, unless AA withdrew the price option it was
  quoted with (AA-1466, ``result_code`` ``price_option_withdrawn``: the agency picks a price again first);
- ``confirm``: a held line once the trip is booked or later (after the deposit, design F6), and (AA-1358) only when
  no supplier was asked or its suppliers confirmed (``confirmed`` / ``price_changed``): AA refuses the confirm while
  a supplier line is open, so the button is not offered;
- ``release``: any line Booking has not booked (a held one releases its seats; a quote is simply dropped);
- ``requote``: a line without an active hold (a new price, an expired quote, a sold-out answer to try again).

``final`` (AA-1359, crm-094): AA's final price of the line from its suppliers' confirmed nets, applied at once whichever
way it moved (business owner decision D4b = C; nothing for the agency to decide): ``status`` (applied), ``direction``,
``b2b_price``, ``b2b_provisional_price``, ``b2b_change`` (signed), ``currency``; None when AA never priced the hold
again. Until AA confirms, every AA price is provisional. No free-cancel right (S305): the agency reads the change and
decides. ``hold_kept_until`` (1.20, AA-1355): until when AA keeps the hold at the new price (the hold's end; releasing
it before is free).

``result_code`` ``final_quote_changed`` (1.20, AA-1355): a confirm presented the price from before AA's final price
rose; the line keeps its hold (``held``), already shows the new price (the sync re-read the hold) and ``confirm`` is
offered again.
"""

from __future__ import annotations

import datetime as dt
import json
from decimal import Decimal, InvalidOperation
from typing import Any

OPEN_STAGES = frozenset({"inquiry", "qualifying", "proposal", "booked", "pre_departure", "travelling"})
CONFIRM_STAGES = frozenset({"booked", "pre_departure", "travelling"})
HOLDABLE = frozenset({"quoted", "expired"})
REQUOTABLE = frozenset({"quoted", "sold_out", "expired", "failed", "not_served"})
SUPPLIER_OK = frozenset({None, "confirmed", "price_changed"})  # AA-1358: AA confirms only after its suppliers
DECLINE_TO_LOST = {"sold_out": "aa_sold_out"}
WITHDRAWN = "price_option_withdrawn"  # AA-1466 (1.26): AA no longer offers the price option the agency picked


def _iso(value: Any) -> str | None:
    return value.isoformat() if isinstance(value, dt.date | dt.datetime) else None


def _json(value: Any) -> Any:
    return json.loads(value) if isinstance(value, str) else value


def _supplier(row: Any) -> dict[str, Any] | None:
    state = row.get("aa_supplier_state")
    return None if state is None else {"state": state, "due_at": _iso(row.get("aa_supplier_due_at"))}


def _decimal(value: Any) -> Decimal | None:
    try:
        return Decimal(str(value)) if value is not None else None
    except InvalidOperation:
        return None


def _final(row: Any) -> dict[str, Any] | None:
    """AA-1359: AA's final price of the line (``b2b_*``: margin data, stripped for a role without view_margin) with
    the signed change from the provisional price; the hash and quote id stay in the CRM."""
    final = _json(row.get("aa_final"))
    if not isinstance(final, dict) or final.get("status") is None:
        return None
    price, provisional = _decimal(final.get("b2b_price")), _decimal(final.get("b2b_provisional_price"))
    return {
        "status": final["status"],
        "direction": final.get("direction"),
        "b2b_price": final.get("b2b_price"),
        "b2b_provisional_price": final.get("b2b_provisional_price"),
        "b2b_change": format(price - provisional, "f") if price is not None and provisional is not None else None,
        "currency": final.get("currency"),
        # 1.20 (AA-1355): until when AA keeps the hold at this price (a time, not margin data).
        "hold_kept_until": final.get("hold_kept_until"),
    }


def actions(row: Any, trip_stage: str | None) -> list[str]:
    if row["supplier_kind"] != "aa" or row["status"] != "planning" or row.get("aa_pending"):
        return []
    sub = row["aa_sub_status"]
    open_trip = trip_stage in OPEN_STAGES
    out: list[str] = []
    if open_trip and sub in HOLDABLE and row.get("aa_result_code") != WITHDRAWN:  # AA-1466: pick a price again first
        out.append("hold")
    if sub == "held" and trip_stage in CONFIRM_STAGES and row.get("aa_supplier_state") in SUPPLIER_OK:
        out.append("confirm")
    if row["bk_booking_id"] is None:
        out.append("release")
    if open_trip and sub in REQUOTABLE:
        out.append("requote")
    return out


def aa_block(row: Any, trip_stage: str | None) -> dict[str, Any] | None:
    """The ``aa`` block of an AA line (None for an agency line)."""
    if row["supplier_kind"] != "aa":
        return None
    pending = _json(row.get("aa_pending"))
    from_price = row["from_price"]
    return {
        "sub_status": row["aa_sub_status"],
        "tour_source_id": row["aa_tour_source_id"],
        "component_kind": row["aa_component_kind"],
        "currency": row["aa_currency"],
        "pax": _json(row["aa_pax"]),
        # AA-1456 (contract 1.24): the price option the agency picked (an opaque ref); None = AA's default price.
        "price_option_ref": (_json(row["aa_pax"]) or {}).get("price_option_ref"),
        # AA-1466 (1.26): AA no longer offers that price; the line keeps its price and waits for a new pick.
        "price_option_withdrawn": row["aa_result_code"] == WITHDRAWN,
        "quote_valid_until": _iso(row["quote_valid_until"]),
        "hold_expires_at": _iso(row["hold_expires_at"]),
        "hold_id": row["bk_hold_id"],
        "booking_id": row["bk_booking_id"],
        "from_price": ({"amount": str(from_price), "currency": row["aa_currency"]} if from_price is not None else None),
        "below_from_price": row["below_from_price"],
        "decline_code": row["aa_decline_code"],
        "result_code": row["aa_result_code"],
        # AA-1357 (crm-093): what AA's suppliers answered before the agency quotes; None = no supplier was asked.
        "supplier": _supplier(row),
        # AA-1359 (crm-094): AA's final price from its suppliers' confirmed nets; None = never priced again.
        "final": _final(row),
        "no_longer_offered": row.get("aa_catalog_state") == "retired",
        # "AA pending": a request waits for Booking (kind, attempts, the next try, the last transient error).
        "pending": pending,
        "actions": actions(row, trip_stage),
    }


def lost_reason_hint(rows: list[Any]) -> str | None:
    """The Lost reason the dialog pre-selects from the AA lines (design §2.7 side flows, R23): a declined line ->
    ``aa_sold_out`` when Booking said sold out, else ``aa_on_request_declined``; a line answered sold out ->
    ``aa_sold_out``. None when AA said nothing that explains a loss."""
    hint = None
    for row in rows:
        if row["supplier_kind"] != "aa":
            continue
        if row["aa_sub_status"] == "declined":
            return DECLINE_TO_LOST.get(row["aa_decline_code"] or "", "aa_on_request_declined")
        if row["aa_sub_status"] == "sold_out" or row["aa_result_code"] == "sold_out":
            hint = "aa_sold_out"
    return hint
