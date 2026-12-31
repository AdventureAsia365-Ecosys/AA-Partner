"""The agency's trash window (AA-942; design §3.5, Fix E3): ``crm.tenant_settings.trash_days``; an agency without a
settings row gets the platform default (AA-1096 L4: ``crm.agency_defaults.trash_days``, 30 since AA-1268 crm-104,
admin-editable). A leaf module (only type imports from the app, and the settings reader) so every module that trashes a
row can read it.

It also holds the accounting period (AA-1398): the years an agency keeps its accounting records, the CRM setting
``crm.retention.accounting_years`` (floor 10, Accounting Law 88/2015 Art. 41(5)), which the trash refusals, the trip
view, the lifecycle answers and the offboarding receipt name; it never makes the CRM delete a record earlier; and
the days unmatched mail waits before the daily run moves it to the trash (AA-1336)."""

from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:  # pragma: no cover
    from app.tenancy import LifecycleContext, TenantContext

from app import platform_settings as ps

TRASH_DAYS_SQL = "SELECT trash_days FROM crm.tenant_settings WHERE tenant_id = $1"


async def trash_days(ctx: TenantContext | LifecycleContext) -> int:
    days = await ctx.conn.fetchval(TRASH_DAYS_SQL, ctx.tenant_id)
    return int(days) if days is not None else ps.clamped_default(ps.TRASH_DAYS_DEFAULT)


def accounting_years() -> int:
    """AA-1398: the years the agency is told to keep its accounting records (``crm.retention.accounting_years``)."""
    return int(ps.get(ps.ACCOUNTING_RETENTION_YEARS))


def unmatched_message_days() -> int:
    """AA-1336: the days without a change after which unmatched mail moves to the trash
    (``crm.retention.unmatched_message_days``)."""
    return int(ps.get(ps.RETENTION_UNMATCHED_MESSAGE_DAYS))
