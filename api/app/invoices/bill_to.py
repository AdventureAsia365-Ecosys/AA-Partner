"""The bill-to of an invoice (AA-1398, crm-101): the trip lead's display name, read now for a draft; for a numbered
invoice the name it was issued to, sealed once on the invoice (``crm.invoice.bill_to_name_enc``) at issue when the
route has the vault, or by every client erase before the lead goes (:func:`seal_for_client_erase`, called by
:func:`app.lifecycle.erase.erase`: the erasure request, the trash purge, the old-client purge). The printable invoice
and the invoice PDF read the seal first, so a kept invoice still names its buyer after the client was erased. Name
only: the CRM keeps no plain buyer address or country.
"""

from __future__ import annotations

import uuid

from app.tenancy import AnyContext
from app.vault import Vault

LEAD_NAME_SQL = """
SELECT t.traveler_id, t.display_name_enc
  FROM crm.trip_traveler tt JOIN crm.traveler t ON t.traveler_id = tt.traveler_id
 WHERE tt.trip_id = $1 AND tt.role = 'lead' AND tt.deleted_at IS NULL AND t.deleted_at IS NULL
 LIMIT 1
"""
# The erase seal reads the lead even when the client is in the trash (the purge erases a trashed client: trashing
# sets crm.traveler.deleted_at only, the trip link stays).
ERASE_LEAD_NAME_SQL = """
SELECT t.traveler_id, t.display_name_enc
  FROM crm.trip_traveler tt JOIN crm.traveler t ON t.traveler_id = tt.traveler_id
 WHERE tt.trip_id = $1 AND tt.role = 'lead' AND tt.deleted_at IS NULL
 ORDER BY t.deleted_at NULLS FIRST, t.traveler_id
 LIMIT 1
"""
# The closed trips that stay when this client is erased (crm-101); their numbered invoices are sealed first.
KEPT_TRIPS_SQL = "SELECT trip_id FROM crm.client_erase_kept_trips($1)"


# AA-1398 (crm-101): the bill-to name as issued, sealed once on a numbered invoice (crm.invoice.bill_to_name_enc).
SNAPSHOT_SQL = "SELECT bill_to_name_enc FROM crm.invoice WHERE invoice_id = $1"
UNSEALED_SQL = """
SELECT invoice_id FROM crm.invoice
 WHERE trip_id = $1 AND number IS NOT NULL AND bill_to_name_enc IS NULL AND ($2::uuid IS NULL OR invoice_id = $2)
 ORDER BY invoice_id
"""
SEAL_SQL = "UPDATE crm.invoice SET bill_to_name_enc = $2 WHERE invoice_id = $1 AND bill_to_name_enc IS NULL"


async def seal_bill_to(
    ctx: AnyContext,
    vault: Vault,
    trip_id: uuid.UUID,
    invoice_id: uuid.UUID | None = None,
    *,
    trashed_lead: bool = False,
) -> int:
    """AA-1398 (crm-101): seal the lead's display name on the trip's numbered invoices that have no bill-to yet (one
    invoice: ``invoice_id``). Called at issue and by the client erase before the lead goes, so a kept invoice still
    names the buyer it was issued to. ``trashed_lead``: a lead in the trash counts (the purge erases trashed clients).
    No lead or no name: nothing is sealed. Returns the invoices sealed."""
    pending = [r["invoice_id"] for r in await ctx.conn.fetch(UNSEALED_SQL, trip_id, invoice_id)]
    if not pending:
        return 0
    name = await _lead_name(ctx, vault, trip_id, ERASE_LEAD_NAME_SQL if trashed_lead else LEAD_NAME_SQL)
    if name is None:
        return 0
    for pid in pending:
        sealed = await vault.encrypt("invoice", "bill_to_name_enc", pid, name)
        await ctx.conn.execute(SEAL_SQL, pid, sealed)
    return len(pending)


async def seal_for_client_erase(ctx: AnyContext, vault: Vault, traveler_id: uuid.UUID) -> int:
    """AA-1398 (crm-101, review fix): before a client erase, seal the bill-to of every numbered invoice of the closed
    trips that stay (``crm.client_erase_kept_trips``) and have none yet: an invoice issued before crm-101, through a
    route without the vault, or the cancellation fee of a cancel run. Every client-erase path runs it
    (:func:`app.lifecycle.erase.erase`, scope ``traveler``, live), so the kept invoice still names its buyer after the
    lead is gone. Returns the invoices sealed."""
    sealed = 0
    for r in await ctx.conn.fetch(KEPT_TRIPS_SQL, traveler_id):
        sealed += await seal_bill_to(ctx, vault, r["trip_id"], trashed_lead=True)
    return sealed


async def _lead_name(ctx: AnyContext, vault: Vault, trip_id: uuid.UUID, sql: str = LEAD_NAME_SQL) -> str | None:
    lead = await ctx.conn.fetchrow(sql, trip_id)
    if lead is None or lead["display_name_enc"] is None:
        return None
    name = await vault.decrypt("traveler", "display_name_enc", lead["traveler_id"], lead["display_name_enc"],
                               tenant_id=ctx.tenant_id)  # fmt: skip
    return name.strip() or None


async def invoice_bill_to(ctx: AnyContext, vault: Vault, invoice_id: uuid.UUID, trip_id: uuid.UUID) -> str | None:
    """The bill-to of one invoice: the name sealed at issue (crm-101), else the trip lead now (a draft, or an invoice
    issued before the snapshot whose client is still there)."""
    blob = await ctx.conn.fetchval(SNAPSHOT_SQL, invoice_id)
    if blob is not None:
        name = await vault.decrypt("invoice", "bill_to_name_enc", invoice_id, blob, tenant_id=ctx.tenant_id)
        return name.strip() or None
    return await bill_to(ctx, vault, trip_id)


async def bill_to(ctx: AnyContext, vault: Vault, trip_id: uuid.UUID) -> str | None:
    """The trip lead's display name (what every agency view shows), read now (a draft has no sealed bill-to)."""
    return await _lead_name(ctx, vault, trip_id)
