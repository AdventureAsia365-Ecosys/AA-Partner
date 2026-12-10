"""AA-1398 (crm-100) end to end on PostgreSQL with the RDS role shape, as crm_app through ``tenant_tx()`` and the
daily ``crm_lifecycle`` run: accounting records never leave through the trash.

- A trip with a numbered (open) invoice, a booking line with a supplier bill line and a supplier with a supplier bill
  are refused at the trash (409, ``accounting`` true, the alternative the web offers) with a denied audit event.
- The trip view names the blockers (the web shows the reason instead of Delete).
- A plain trip goes to the trash and the live run purges it once its window passed; a booking line with a bill that
  was trashed before crm-100 is counted (``trash_restored_accounting_record``) by a DRY RUN and moved back out of the
  trash by a live run (no limbo: its restore window had passed), its bill untouched.
- An invoice PDF of a trip with a numbered invoice is an accounting voucher: both delete paths refuse it (409
  ``accounting_voucher``); another document of the trip still goes to the trash.
- Offboarding: with accounting records the export cannot be waived.
- crm-101 end to end: the client of a lost trip with a numbered invoice is erased; the receipt names the kept trip and
  the accounting exception (not signed evidence); the trip-level note and confirmation PDF (row and object) go, the
  invoice PDF stays; the invoice keeps the bill-to name it was issued to, sealed from the lead before the erase.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from typing import Any

import asyncpg
import pytest
import pytest_asyncio

from app.documents import service as documents
from app.documents.store import MemoryDocumentStore
from app.errors import Conflict
from app.invoices import service as invoices
from app.lifecycle import offboarding, trash
from app.lifecycle.job import ACTOR, run_agency
from app.pipeline import trip_detail
from app.portability import subject
from app.tenancy import lifecycle_tx, tenant_tx
from app.vault import Vault
from tests.integration.test_crm005_intake import _agency, _keys
from tests.integration.test_crm010_lifecycle import _inquiry
from tests.integration.test_crm051_schema import _as_owner, _bill, _invoice, _rates, purge_actual_cost
from tests.unit.slice_fakes import FakeVault

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]


@pytest_asyncio.fixture(autouse=True)
async def _no_actual_cost_left(admin: asyncpg.Connection) -> AsyncIterator[None]:
    yield
    await purge_actual_cost(admin)  # crm-035 re-run safety, see tests/integration/test_crm051_schema.py


async def _world(admin: asyncpg.Connection, pool: asyncpg.Pool) -> dict[str, Any]:
    """An agency (owner, agent) with: a trip with an open invoice; a trip whose planning line has a supplier bill
    line; a supplier with a recorded bill and no line; a plain trip."""
    await _rates(admin)
    tenant, people = await _agency(pool, "owner", "agent")
    ids: dict[str, Any] = {"tenant": tenant, "owner": people[0][0], "agent": people[1][0], "agent_id": people[1][1]}

    async def trip(title: str) -> uuid.UUID:
        return await _as_owner(
            admin, tenant,
            "INSERT INTO crm.trip (title, owner_member_id) VALUES ($1, $2) RETURNING trip_id", title, ids["agent_id"],
        )  # fmt: skip

    ids["invoiced"] = await trip("Mekong delta 4 days")
    await _invoice(admin, tenant, ids["invoiced"], "service_fee", "120", "12", "USD", status="open")
    ids["billed"] = await trip("Hill country 6 days")
    ids["lodge"] = await _as_owner(
        admin, tenant,
        "INSERT INTO crm.agency_supplier (kind, name, category) VALUES ('own', 'Cloud Ridge Lodge', 'other') "
        "RETURNING agency_supplier_id",
    )  # fmt: skip
    ids["line"] = await _as_owner(
        admin, tenant,
        "INSERT INTO crm.booking_line (trip_id, supplier_kind, agency_supplier_id, title) "
        "VALUES ($1, 'agency', $2, 'Cloud Ridge Lodge 2 nights') RETURNING booking_line_id",
        ids["billed"], ids["lodge"],
    )  # fmt: skip
    await _bill(pool, tenant, ids["lodge"], "CRL-88", "90", "1", {ids["line"]: "90"})
    ids["boats"] = await _as_owner(
        admin, tenant,
        "INSERT INTO crm.agency_supplier (kind, name, category) VALUES ('own', 'Jade River Boats', 'other') "
        "RETURNING agency_supplier_id",
    )  # fmt: skip
    await _bill(pool, tenant, ids["boats"], "JRB-3", "40", "1", {})
    ids["plain"] = await trip("Coastal weekend")
    return ids


async def test_accounting_records_keep_trips_lines_and_suppliers_out_of_the_trash(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    w = await _world(admin, app_pool)
    cases = (
        ("trip", w["invoiced"], "has_money", "cancel_trip"),
        ("trip", w["billed"], "has_supplier_bill", "cancel_trip"),
        ("booking_line", w["line"], "has_supplier_bill", "cancel_line"),
        ("agency_supplier", w["boats"], "has_supplier_bill", "keep"),
    )
    for kind, object_id, code, alternative in cases:
        async with tenant_tx(app_pool, w["agent"], w["tenant"]) as ctx:
            with pytest.raises(Conflict) as err:
                await trash.move_to_trash(ctx, kind, object_id)
            events = list(ctx.audit_events)
        assert err.value.code == code, kind
        assert err.value.extra["alternative"] == alternative and err.value.extra["accounting"] is True
        assert (events[-1].outcome, events[-1].reason) == ("denied", code)
    async with tenant_tx(app_pool, w["agent"], w["tenant"]) as ctx:
        view = await trip_detail(ctx, FakeVault(), w["invoiced"])
        assert view["delete_blockers"] == ["has_money"]
        assert (await trip_detail(ctx, FakeVault(), w["plain"]))["delete_blockers"] == []
    for table, n in (("trip", 3), ("booking_line", 1), ("agency_supplier", 2), ("supplier_bill", 2)):
        left = await _as_owner(
            admin,
            w["tenant"],
            f"SELECT count(*) FROM crm.{table} WHERE deleted_at IS NULL",  # noqa: S608 — fixed
        )
        assert left == n, table


async def test_a_plain_trip_still_purges_and_an_old_billed_line_is_kept(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    w = await _world(admin, app_pool)
    async with tenant_tx(app_pool, w["agent"], w["tenant"]) as ctx:
        moved = await trash.move_to_trash(ctx, "trip", w["plain"])
    assert moved["kind"] == "trip"
    # The window passed; and a billed line that went to the trash before crm-100 (as the owner, no check then).
    await _as_owner(
        admin, w["tenant"], "UPDATE crm.trip SET purge_after = now() - interval '1 day' WHERE trip_id = $1", w["plain"]
    )
    await _as_owner(
        admin, w["tenant"],
        "UPDATE crm.booking_line SET deleted_at = now() - interval '9 days', deleted_by = 'member:old', "
        "purge_after = now() - interval '2 days' WHERE booking_line_id = $1",
        w["line"],
    )  # fmt: skip
    trashed = "SELECT deleted_at IS NOT NULL FROM crm.booking_line WHERE booking_line_id = $1"
    for dry_run in (True, False):
        async with lifecycle_tx(app_pool, w["tenant"], actor=ACTOR) as ctx:
            counts = await run_agency(ctx, dry_run=dry_run, keys=_keys(), store=None)
        assert counts["trash_restored_accounting_record"] == 1, dry_run
        assert counts["trash_trip_purged"] == 1, dry_run
        assert await _as_owner(admin, w["tenant"], trashed, w["line"]) is dry_run  # live: back out of the trash
    assert await _as_owner(admin, w["tenant"], "SELECT count(*) FROM crm.trip WHERE trip_id = $1", w["plain"]) == 0
    assert await _as_owner(admin, w["tenant"], "SELECT count(*) FROM crm.supplier_bill_line") == 1


async def test_offboarding_with_accounting_records_needs_the_export(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    w = await _world(admin, app_pool)
    async with tenant_tx(app_pool, w["owner"], w["tenant"]) as ctx:
        assert await offboarding.accounting_records(ctx) == ["has_money", "has_supplier_bill"]
        with pytest.raises(Conflict) as err:
            await offboarding.request(ctx, export_waived=True)
    assert err.value.code == "accounting_export_required"
    other, people = await _agency(app_pool, "owner")
    async with tenant_tx(app_pool, people[0][0], other) as ctx:
        assert await offboarding.accounting_records(ctx) == []


async def _document(admin: asyncpg.Connection, tenant: uuid.UUID, trip: uuid.UUID, kind: str) -> uuid.UUID:
    """A document filed on the trip with no traveller, as the PDF job files the invoice and confirmation PDFs."""
    document = uuid.uuid4()
    await _as_owner(
        admin, tenant,
        "INSERT INTO crm.document (document_id, trip_id, kind, s3_key, sha256, size_bytes, content_type, filename_enc, "
        "uploaded_by_kind) VALUES ($1, $2, $3, $4, $5, 10, 'application/pdf', $6, 'member')",
        document, trip, kind, documents.object_key(tenant, document), b"\x01" * 32, b"\x02" * 40,
    )  # fmt: skip
    return document


async def test_an_invoice_pdf_of_a_numbered_invoice_is_a_voucher_both_delete_paths_keep(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    w = await _world(admin, app_pool)
    voucher = await _document(admin, w["tenant"], w["invoiced"], "invoice_pdf")
    other = await _document(admin, w["tenant"], w["invoiced"], "confirmation_pdf")
    for path in ("trash", "documents"):
        async with tenant_tx(app_pool, w["agent"], w["tenant"]) as ctx:
            with pytest.raises(Conflict) as err:
                if path == "trash":
                    await trash.move_to_trash(ctx, "document", voucher)
                else:
                    await documents.trash(ctx, voucher)
            events = list(ctx.audit_events)
        assert err.value.code == "accounting_voucher", path
        assert err.value.extra["accounting"] is True and err.value.extra["alternative"] == "keep"
        assert (events[-1].outcome, events[-1].reason) == ("denied", "accounting_voucher")
    async with tenant_tx(app_pool, w["agent"], w["tenant"]) as ctx:
        await documents.trash(ctx, other)  # not a voucher: the trash takes it
    left = await _as_owner(
        admin, w["tenant"], "SELECT count(*) FROM crm.document WHERE deleted_at IS NULL AND document_id = $1", voucher
    )
    assert left == 1


async def test_a_client_of_a_kept_trip_is_erased_with_an_honest_receipt(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    keys = _keys()
    a = await _inquiry(app_pool, keys)
    tenant, trip = a["tenant"], a["trip"]
    await _as_owner(admin, tenant, "UPDATE crm.trip SET stage = 'lost', lost_reason_code = 'price' WHERE trip_id = $1",
                    trip)  # fmt: skip
    invoice = await _invoice(admin, tenant, trip, "service_fee", "100", "0", "USD", status="open")
    # The lead travels alone (the intake may have added companions): the sole kept trip path.
    await _as_owner(admin, tenant, "DELETE FROM crm.trip_traveler WHERE trip_id = $1 AND traveler_id <> $2", trip,
                    a["lead"])  # fmt: skip
    note = await _as_owner(
        admin, tenant, "INSERT INTO crm.note (trip_id, kind, body_enc) VALUES ($1, 'internal', $2) RETURNING note_id",
        trip, b"\x03" * 40,
    )  # fmt: skip
    store = MemoryDocumentStore()
    pdf = await _document(admin, tenant, trip, "invoice_pdf")
    confirmation = await _document(admin, tenant, trip, "confirmation_pdf")
    for doc in (pdf, confirmation):
        await store.put(documents.object_key(tenant, doc), b"%PDF-1.4 test")
    async with tenant_tx(app_pool, a["owner"], tenant) as ctx:
        preview = await subject.erase_client(ctx, Vault(keys, ctx), store, a["lead"], dry_run=True,
                                             deletion_dry_run=False)  # fmt: skip
    assert preview["exceptions"] == ["closed_trip_kept", "accounting_records"]
    assert preview["kept"] == {"terms_acceptance": 0, "signature_event": 0}
    assert preview["kept_trips"] == [{"trip_id": str(trip), "shared": False, "codes": ["has_money"]}]
    async with tenant_tx(app_pool, a["owner"], tenant) as ctx:
        done = await subject.erase_client(ctx, Vault(keys, ctx), store, a["lead"], dry_run=False,
                                          deletion_dry_run=False)  # fmt: skip
    receipt = done["receipt"]
    assert receipt["verify"] == {"subject_gone": True}
    assert receipt["exceptions"] == ["closed_trip_kept", "accounting_records"]
    assert receipt["accounting"]["codes"] == ["has_money"] and receipt["accounting"]["vouchers_kept"] == 1
    assert "invoice.bill_to_name" in receipt["accounting"]["text_kept"]
    assert "kept_trips" not in receipt["counts"] and receipt["counts"]["note"] >= 1
    assert documents.object_key(tenant, confirmation) not in store.objects
    assert documents.object_key(tenant, pdf) in store.objects
    for table, column, value, n in (("note", "note_id", note, 0), ("document", "document_id", confirmation, 0),
                                    ("document", "document_id", pdf, 1), ("trip", "trip_id", trip, 1),
                                    ("traveler", "traveler_id", a["lead"], 0)):  # fmt: skip
        sql = f"SELECT count(*) FROM crm.{table} WHERE {column} = $1"  # noqa: S608 — fixed names
        assert await _as_owner(admin, tenant, sql, value) == n, table
    sealed = await _as_owner(admin, tenant, "SELECT bill_to_name_enc FROM crm.invoice WHERE invoice_id = $1", invoice)
    assert sealed is not None
    async with tenant_tx(app_pool, a["owner"], tenant) as ctx:
        page = await invoices.document(ctx, Vault(keys, ctx), invoice)
        name = await Vault(keys, ctx).decrypt("invoice", "bill_to_name_enc", invoice, sealed)
    assert name and name in page["html"]
