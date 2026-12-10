"""AA-1398 (crm-101, review fixes) end to end on PostgreSQL with the RDS role shape: every client-erase path keeps the
kept invoice's buyer, and the receipt of a shared kept trip names everything that stays.

- The trash path: a client whose only trip is a lost trip with an issued invoice that has no bill-to snapshot (issued
  before crm-101, or through a route without the vault) goes to the trash and the daily ``crm_lifecycle`` run purges
  them. The purge seals the bill-to from the trashed lead before the erase, so the invoice still names its buyer.
- A shared kept trip: a trip-level ticket stays with the other traveller, and the receipt lists ``document`` (and every
  other trip-level kind that stays) under ``shared_content_kept``.
"""

from __future__ import annotations

import os
import uuid
from typing import Any

import asyncpg
import pytest

from app.documents.store import MemoryDocumentStore
from app.invoices import service as invoices
from app.lifecycle import trash
from app.lifecycle.job import ACTOR, run_agency
from app.portability import subject
from app.tenancy import lifecycle_tx, tenant_tx
from app.vault import Vault
from tests.integration.test_aa1398_accounting_trash import _document
from tests.integration.test_crm005_intake import _keys
from tests.integration.test_crm010_lifecycle import _inquiry
from tests.integration.test_crm051_schema import _as_owner, _invoice

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

SEALED_SQL = "SELECT bill_to_name_enc FROM crm.invoice WHERE invoice_id = $1"


async def _lost_trip_with_invoice(admin: asyncpg.Connection, a: dict[str, Any], *, alone: bool) -> uuid.UUID:
    tenant, trip = a["tenant"], a["trip"]
    await _as_owner(admin, tenant, "UPDATE crm.trip SET stage = 'lost', lost_reason_code = 'price' WHERE trip_id = $1",
                    trip)  # fmt: skip
    invoice = await _invoice(admin, tenant, trip, "service_fee", "100", "0", "USD", status="open")
    if alone:  # the intake may have added companions
        await _as_owner(admin, tenant, "DELETE FROM crm.trip_traveler WHERE trip_id = $1 AND traveler_id <> $2", trip,
                        a["lead"])  # fmt: skip
    assert await _as_owner(admin, tenant, SEALED_SQL, invoice) is None  # issued without a snapshot
    return invoice


async def test_the_trash_purge_of_a_client_seals_the_kept_invoice_bill_to(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    keys = _keys()
    a = await _inquiry(app_pool, keys)
    tenant = a["tenant"]
    invoice = await _lost_trip_with_invoice(admin, a, alone=True)
    async with tenant_tx(app_pool, a["owner"], tenant) as ctx:
        await trash.move_to_trash(ctx, "traveler", a["lead"])  # a closed kept trip no longer refuses the trash
    due = "UPDATE crm.traveler SET purge_after = now() - interval '1 day' WHERE traveler_id = $1"
    await _as_owner(admin, tenant, due, a["lead"])
    async with lifecycle_tx(app_pool, tenant, actor=ACTOR) as ctx:
        counts = await run_agency(ctx, dry_run=False, keys=keys, store=MemoryDocumentStore())
    assert counts["trash_traveler_purged"] == 1
    assert await _as_owner(admin, tenant, "SELECT count(*) FROM crm.traveler WHERE traveler_id = $1", a["lead"]) == 0
    sealed = await _as_owner(admin, tenant, SEALED_SQL, invoice)
    assert sealed is not None
    async with tenant_tx(app_pool, a["owner"], tenant) as ctx:
        vault = Vault(keys, ctx)
        name = await vault.decrypt("invoice", "bill_to_name_enc", invoice, sealed)
        assert name and await invoices.invoice_bill_to(ctx, vault, invoice, a["trip"]) == name
        page = await invoices.document(ctx, vault, invoice)
    assert name in page["html"]


async def test_a_shared_kept_trip_receipt_names_every_kind_that_stays(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    keys = _keys()
    a = await _inquiry(app_pool, keys)
    tenant, trip = a["tenant"], a["trip"]
    invoice = await _lost_trip_with_invoice(admin, a, alone=False)
    companion, token = uuid.uuid4(), uuid.uuid4()
    await _as_owner(admin, tenant, "INSERT INTO crm.traveler_profile (traveler_token) VALUES ($1)", token)
    await _as_owner(
        admin, tenant,
        "INSERT INTO crm.traveler (traveler_id, display_name_enc, profile_token_enc) VALUES ($1, $2, $3)",
        companion, os.urandom(40), os.urandom(40),
    )  # fmt: skip
    await _as_owner(
        admin, tenant, "INSERT INTO crm.trip_traveler (trip_id, traveler_id, role) VALUES ($1, $2, 'companion')",
        trip, companion,
    )  # fmt: skip
    ticket = await _document(admin, tenant, trip, "ticket")
    async with tenant_tx(app_pool, a["owner"], tenant) as ctx:
        done = await subject.erase_client(ctx, Vault(keys, ctx), MemoryDocumentStore(), a["lead"], dry_run=False,
                                          deletion_dry_run=False)  # fmt: skip
    receipt = done["receipt"]
    assert receipt["kept_trips"] == [{"trip_id": str(trip), "shared": True, "codes": ["has_money"]}]
    assert "shared_trip_content" in receipt["exceptions"]
    assert set(receipt["shared_content_kept"]) >= {"document", "trip.title", "task", "note", "message", "proposal.body"}
    # The trip-level ticket stays with the companion, and the receipt says documents stay.
    assert await _as_owner(admin, tenant, "SELECT count(*) FROM crm.document WHERE document_id = $1", ticket) == 1
    assert await _as_owner(admin, tenant, SEALED_SQL, invoice) is not None
