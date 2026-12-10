"""Accounting vouchers among the documents (AA-1398, crm-101): an invoice PDF on a trip with a numbered invoice, or a
supplier confirmation filed on a booking line a supplier bill line bills (``crm.document_is_accounting_voucher``,
SECURITY DEFINER: the bill lines are hidden from an assistant). The agency keeps them as long as the records they
support (Accounting Law 88/2015 Art. 41(5), the CRM setting ``crm.retention.accounting_years``): the trash refuses
them (both delete paths: Settings > Trash and the trip's documents), the daily purge never erases one, and a client
erase keeps them. A leaf module (errors, the window and type imports only) so the document service and the trash can
both ask it without an import cycle.
"""

from __future__ import annotations

import uuid
from typing import TYPE_CHECKING

from app.errors import Conflict
from app.lifecycle.window import accounting_years

if TYPE_CHECKING:  # pragma: no cover
    from app.tenancy import LifecycleContext, TenantContext

VOUCHER_SQL = "SELECT crm.document_is_accounting_voucher($1)"
CODE = "accounting_voucher"


async def is_voucher(ctx: TenantContext | LifecycleContext, document_id: uuid.UUID) -> bool:
    return bool(await ctx.conn.fetchval(VOUCHER_SQL, document_id))


async def refuse_voucher(ctx: TenantContext, document_id: uuid.UUID) -> None:
    """409 ``accounting_voucher`` (``alternative = keep``, ``accounting = true``, the years) for a voucher, with a
    committed ``denied`` audit event; nothing for any other document."""
    if not await is_voucher(ctx, document_id):
        return
    ctx.audit("delete", "denied", "document", str(document_id), reason=CODE)
    raise Conflict(
        CODE,
        "this document backs an accounting record (an issued invoice or a billed supplier line), so it is kept",
        blockers=[CODE],
        alternative="keep",
        accounting=True,
        accounting_retention_years=accounting_years(),
    )
