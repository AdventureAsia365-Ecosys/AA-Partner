"""B2B data filter policy in the CRM, both directions (root data standards, "B2B data filter policy"; tech lead S305).
All names and references are invented.

- Agency to AA: the quote bodies of an AA line and of a builder option carry party size, dates, the room set-up and
  the component only, even when the stored line or plan carries a traveller's identity next to them (an extra key in
  the stored room set-up is dropped too).
- AA to agency: what the CRM keeps and shows of AA's final price carries prices and the direction only, even when the
  hold answer carries supplier data or the removed free-cancel fields.
"""

from __future__ import annotations

import datetime as dt
import json
import uuid
from typing import Any

import pytest

from app.booking import contract, data_filter, final_quote, sync, views
from app.proposals import aa_options
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import system_ctx

LINE = uuid.UUID("00000000-0000-4000-8000-00000000f171")
TRAVELLER = ("Tamsin Ardwell", "tamsin.ardwell@example.test", "+61 400 900 171", "PA7734105", "12 Invented Lane")
SUPPLIER = ("Invented Copperleaf Resort Co", "CLR-CONF-55190", "res@copperleaf.test", "Invented note: weak on time")


def flat(sql: str) -> str:
    return " ".join(sql.split())


def _no(values: tuple[str, ...], payload: Any) -> list[str]:
    text = json.dumps(payload, default=str)
    return [v for v in values if v in text]


def _identity_pax() -> dict[str, Any]:
    return {"adult": 2, "child": 1, "infant": 0, "nights": 3, "lead_name": TRAVELLER[0], "email": TRAVELLER[1],
            "rooms": [{"occupancy": "double", "count": 1, "guest_name": TRAVELLER[0], "phone": TRAVELLER[2]},
                      "not a room"]}  # fmt: skip


def test_rooms_out_keeps_only_the_contract_room_keys() -> None:
    rooms = [{"room_type_id": "rt-1", "occupancy": "twin", "count": 2, "passport": TRAVELLER[3]}, 7, None]
    assert data_filter.rooms_out(rooms) == [{"room_type_id": "rt-1", "occupancy": "twin", "count": 2}]
    assert data_filter.rooms_out(None) == [] and data_filter.rooms_out("double") == []


def test_an_aa_line_quote_body_carries_no_traveller_identity() -> None:
    line = {"booking_line_id": LINE, "aa_component_id": "tp:1", "service_from": dt.date(2027, 3, 1),
            "departure_id": None, "aa_currency": "USD", "aa_pax": json.dumps(_identity_pax()),
            "lead_traveller": TRAVELLER[0], "notes": TRAVELLER[4]}  # fmt: skip
    body = sync.quote_body(line, 1)
    assert _no(TRAVELLER, body) == []
    assert body["lines"][0]["pax"] == {"adult": 2, "child": 1, "infant": 0}
    assert body["lines"][0]["rooms"] == [{"occupancy": "double", "count": 1}]


def test_a_builder_option_quote_body_carries_no_traveller_identity() -> None:
    plan = {"option_id": "opt-1", "component_id": "rt:1", "service_date": "2027-03-01", "nights": 3,
            "pax": _identity_pax(), "proposal_id": uuid.uuid4(), "version": 2, "currency": "USD",
            "client_name": TRAVELLER[0]}  # fmt: skip
    body = aa_options.quote_body(plan)
    assert _no(TRAVELLER, body) == []
    assert body["lines"][0]["rooms"] == [{"occupancy": "double", "count": 1}]


def _hold_with_supplier_data() -> dict[str, Any]:
    final = {
        "status": "applied", "direction": "higher", "provisional_quote_id": "q-p", "quote_id": "q-f",
        "price_hash": "e" * 64, "provisional_total": {"amount": "500.00", "currency": "USD"},
        "total_b2b_price": {"amount": "560.00", "currency": "USD"},
        "lines": [{"line_ref": str(LINE), "b2b_price": {"amount": "560.00", "currency": "USD"},
                   "provisional_b2b_price": {"amount": "500.00", "currency": "USD"}, "supplier_name": SUPPLIER[0]}],
        # fields a careless or older answer could carry: never kept
        "free_cancel": True, "free_cancel_above_pct": "8", "supplier_ref": SUPPLIER[1],
        "supplier_contact": SUPPLIER[2], "dmc_notes": SUPPLIER[3],
    }  # fmt: skip
    return {"hold_id": "h1", "quote_id": "q-f", "status": "active", "expires_at": "2027-02-01T00:00:00Z",
            "extended_count": 0, "price_hash": "e" * 64, "currency": "USD", "final_quote": final,
            "lines": [{"line_ref": str(LINE), "line_status": "on_request",
                       "b2b_price": {"amount": "560.00", "currency": "USD"}}]}  # fmt: skip


@pytest.mark.asyncio
async def test_what_the_crm_keeps_and_shows_of_a_final_price_has_no_supplier_data() -> None:
    conn = ScriptedConn()
    line = {"booking_line_id": LINE, "trip_id": None, "aa_price_hash": "e" * 64, "aa_final": None}
    await final_quote.apply_hold(system_ctx(conn), line, contract.hold(_hold_with_supplier_data(), str(LINE)))
    stored = json.loads(conn.sql(flat(final_quote.LINE_FINAL_SQL))[0][1])
    assert _no(SUPPLIER, stored) == [] and "free_cancel" not in json.dumps(stored)
    row = {
        "supplier_kind": "aa", "status": "planning", "aa_sub_status": "held", "aa_tour_source_id": "T-100",
        "aa_component_kind": "trip_plan", "aa_currency": "USD", "aa_pax": {"adult": 2}, "quote_valid_until": None,
        "hold_expires_at": None, "bk_hold_id": "h1", "bk_booking_id": None, "from_price": None,
        "below_from_price": None, "aa_decline_code": None, "aa_result_code": None, "aa_final": json.dumps(stored),
    }  # fmt: skip
    shown = views.aa_block(row, "booked")
    assert shown is not None and _no(SUPPLIER, shown) == []
    assert shown["final"]["b2b_change"] == "60.00"  # type: ignore[index]
