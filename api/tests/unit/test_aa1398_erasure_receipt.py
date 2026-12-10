"""AA-1398 (crm-101): the client erasure receipt when a closed trip of the client is kept for its records.

The crm-101 counts of what stays (``kept_trips``, ``kept_trips_shared``, ``kept_vouchers``) are neither deleted rows
nor signed evidence; a kept trip names ``closed_trip_kept``, the accounting exception follows crm-100's definition (the
accounting part of the trip's delete block, not "any invoice or payment"), and a shared trip names the content that
stays with the other travellers. Every live client erase (the erasure request, the trash purge) seals the bill-to of
the kept trips' numbered invoices first, from the lead even when that client is in the trash.
"""

from __future__ import annotations

import json
import uuid
from typing import Any

import pytest

from app.lifecycle import erase
from app.portability import subject
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import FakeVault, enc, tenant_ctx

EXPORT = uuid.UUID("00000000-0000-4000-8000-0000000000e7")
CLIENT = uuid.UUID("00000000-0000-4000-8000-0000000000c1")
TRIP = uuid.UUID("00000000-0000-4000-8000-0000000000a7")
INVOICE = uuid.UUID("00000000-0000-4000-8000-0000000000f1")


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


@pytest.mark.asyncio
async def test_every_live_client_erase_seals_the_kept_invoices_first() -> None:
    order: list[str] = []

    def erased(scope: str, *_: Any) -> str:
        order.append(f"erase:{scope}")
        return json.dumps({"counts": {"traveler": 1, "kept_trips": 1}})

    def sealed(*_: Any) -> None:
        order.append("seal")

    lead = {"traveler_id": CLIENT, "display_name_enc": enc("traveler", "display_name_enc", "Ines Varga")}
    conn = (
        ScriptedConn()
        .on("crm.client_erase_kept_trips", [{"trip_id": TRIP}])
        .on("AND bill_to_name_enc IS NULL AND", [{"invoice_id": INVOICE}])
        .on("ORDER BY t.deleted_at NULLS FIRST", lead)  # the client may be in the trash (the purge path)
        .on("SET bill_to_name_enc = $2", sealed)
        .on("crm.erase_subject", erased)
    )
    await erase.erase(tenant_ctx(conn), "traveler", CLIENT, dry_run=False, vault=FakeVault())
    assert order == ["seal", "erase:traveler"]
    assert conn.sql("SET bill_to_name_enc = $2") == [(INVOICE, b"enc:invoice.bill_to_name_enc:Ines Varga")]
    # A dry run (the preview, the verify) seals nothing.
    dry = ScriptedConn().on("crm.erase_subject", erased)
    await erase.erase(tenant_ctx(dry), "traveler", CLIENT, dry_run=True, vault=FakeVault())
    assert not dry.sql("client_erase_kept_trips") and not dry.sql("SET bill_to_name_enc")


@pytest.mark.asyncio
@pytest.mark.parametrize("dry_run", [False, True])
async def test_the_erase_states_it_handles_kept_trips_inside_the_eraser_savepoint(dry_run: bool) -> None:
    """crm-101 ship gap guard: crm.erase_subject erases a client of a kept trip only for a caller that set
    app.erase_kept_trips (this module, which lists the documents by crm.client_erase_document_ids and seals the
    bill-to); it is set as crm_eraser, after the document keys and before the erase."""
    conn = ScriptedConn().on("crm.erase_subject", json.dumps({"counts": {"traveler": 1}}))
    await erase.erase(tenant_ctx(conn), "traveler", CLIENT, dry_run=dry_run, vault=FakeVault())
    flat = [sql for sql, _ in conn.calls]
    keys = next(i for i, s in enumerate(flat) if "crm.client_erase_document_ids" in s)
    role = flat.index("SET LOCAL ROLE crm_eraser")
    flag = flat.index("SELECT set_config('app.erase_kept_trips', 'on', true)")
    call = next(i for i, s in enumerate(flat) if "crm.erase_subject" in s)
    assert keys < role < flag < call
