"""Who reads AA's prices to the agency (AA-1395, root ADR 0025 decision 8 and its Note S308 decision 6; crm-105).

The tech lead's rule: every agency member knows what they sell and at what price. AA's prices to the agency (the
agency tariff, ``GET /crm/v1/aa/tariff``; the Content studio's ``GET /crm/v1/studio/aa-prices``) are read by:

=================================  ==============================================  ==================================
Member                             Reads AA prices                                 Never
=================================  ==============================================  ==================================
CRM owner, agent                   always (``aa_tariff_view`` in the matrix)       —
CRM assistant                      when the agency's switch is on (the default)    the CSV file, the agency's own
                                                                                   margin and commission
Studio owner, editor               always                                          —
Studio viewer                      when the agency's switch is on (the default)    —
=================================  ==============================================  ==================================

The switch is ``crm.tenant_settings.aa_prices_all_members`` (crm-105, the owner's Settings > Team), re-read on every
request inside the request's own agency context (never cached, so "off" holds at the next read). A Content-only agency
has no CRM settings row: the default (on) applies.

The switch never grants :data:`app.permissions.Action.VIEW_MARGIN`: an assistant's answer still passes the margin
serializer, and only the listed AA price keys are renamed ``agency_*`` (:func:`app.booking.tariff.studio_view`, the
same answer the studio reads), so a later margin-bearing key stays stripped. Every read and every refusal is one
``aa_tariff_view`` audit event (the routes write it; reason ``all_members`` for a read the switch allowed,
``aa_prices_off`` for one it refused).
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from app.permissions import Action, may

if TYPE_CHECKING:
    from app.cis.studio_audit import StudioMemberContext
    from app.tenancy import TenantContext

SWITCH_SQL = "SELECT aa_prices_all_members FROM crm.tenant_settings"
SWITCH_UPSERT_SQL = """
INSERT INTO crm.tenant_settings (aa_prices_all_members) VALUES ($1)
ON CONFLICT (tenant_id) DO UPDATE SET aa_prices_all_members = EXCLUDED.aa_prices_all_members
"""
DEFAULT_ON = True
# The roles the switch opens AA prices to (the roles that read them always are in the matrix / STUDIO_READERS).
SWITCHED_CRM_ROLES = frozenset({"assistant"})
STUDIO_READERS = frozenset({"owner", "editor"})
SWITCHED_STUDIO_ROLES = frozenset({"viewer"})
REASON_SWITCH = "all_members"
REASON_OFF = "aa_prices_off"


async def switch(ctx: TenantContext | StudioMemberContext) -> bool:
    """The agency's switch, read in the caller's agency context (RLS). No settings row = the default (on)."""
    value = await ctx.conn.fetchval(SWITCH_SQL)
    return DEFAULT_ON if value is None else bool(value)


async def set_switch(ctx: TenantContext, on: bool) -> None:
    await ctx.conn.execute(SWITCH_UPSERT_SQL, on)


def crm_reads(role: str | None, switch_on: bool) -> bool:
    """Whether a CRM member of ``role`` reads AA prices: the matrix (owner, agent), else the switch (assistant)."""
    if role is None:
        return False
    if may(role, Action.AA_TARIFF_VIEW):
        return True
    return switch_on and role in SWITCHED_CRM_ROLES


def crm_by_switch(role: str | None) -> bool:
    """True when ``role`` reads AA prices only because of the switch (the answer is renamed, the CSV refused)."""
    return role is not None and not may(role, Action.AA_TARIFF_VIEW) and role in SWITCHED_CRM_ROLES


def studio_reads(role: str | None, switch_on: bool) -> bool:
    """Whether a Content studio member of ``role`` reads AA prices: owner and editor always, a viewer by the switch."""
    if role in STUDIO_READERS:
        return True
    return switch_on and role in SWITCHED_STUDIO_ROLES
