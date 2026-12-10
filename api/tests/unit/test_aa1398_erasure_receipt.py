"""AA-1398 (crm-101): the client erasure receipt when a closed trip of the client is kept for its records.

The crm-101 counts of what stays (``kept_trips``, ``kept_trips_shared``, ``kept_vouchers``) are neither deleted rows
nor signed evidence; a kept trip names ``closed_trip_kept``, the accounting exception follows crm-100's definition (the
accounting part of the trip's delete block, not "any invoice or payment"), and a shared trip names the content that
stays with the other travellers.
"""

from __future__ import annotations

import uuid

from app.portability import subject

EXPORT = uuid.UUID("00000000-0000-4000-8000-0000000000e7")
CLIENT = uuid.UUID("00000000-0000-4000-8000-0000000000c1")


def test_the_erasure_receipt_names_what_is_kept_and_why() -> None:
    counts = {"traveler": 1, "consent": 2, "signature_event_kept": 1, "terms_acceptance_kept": 0, "kept_trips": 2,
              "kept_trips_shared": 1, "kept_vouchers": 3}  # fmt: skip
    deleted, kept = subject.split(counts)
    assert deleted == {"traveler": 1, "consent": 2} and kept == {"signature_event": 1, "terms_acceptance": 0}
    assert subject.retained(counts) == {"trips": 2, "trips_shared": 1, "vouchers": 3}
    assert subject.exceptions(kept, []) == ["signed_agreements_claim_period"]
    assert subject.exceptions({}, []) == []
    # AA-1398 (crm-101): a kept trip is not signed evidence; the accounting exception follows crm-100's definition.
    money = {"trip_id": EXPORT, "shared": False, "codes": ["has_money"], "accounting": ["has_money"]}
    signed = {"trip_id": CLIENT, "shared": True, "codes": ["has_signature"], "accounting": []}
    assert subject.exceptions({"signature_event": 0}, [signed]) == ["closed_trip_kept", "shared_trip_content"]
    assert subject.exceptions({}, [money, signed]) == ["closed_trip_kept", "accounting_records", "shared_trip_content"]
    assert subject.accounting_view([signed], counts) is None
    view = subject.accounting_view([money, signed], counts)
    assert view is not None and (view["codes"], view["trips"], view["vouchers_kept"]) == (["has_money"], 1, 3)
    assert "invoice.bill_to_name" in view["text_kept"] and view["years"] == 10
    assert subject.trips_view([signed]) == [{"trip_id": str(CLIENT), "shared": True, "codes": ["has_signature"]}]
