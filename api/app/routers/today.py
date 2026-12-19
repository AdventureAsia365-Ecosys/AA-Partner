"""``/crm/v1`` agency Today, the owner's AA prices switch (route class AGENCY; AA-1395, root ADR 0025 d8) and the
owner's tabs by role (AA-1433).

=============================================  =============================================  ======================
Route                                          What                                           Who
=============================================  =============================================  ======================
``GET  /today``                                the caller's Today rows by role (counts only,  every role
                                               :mod:`app.today`)
``GET  /settings/aa-prices``                   the "AA prices for every member" switch        owner
``PUT  /settings/aa-prices``                   set it (one audit event)                       owner
``GET  /settings/role-tabs``                   the tabs each role sees (:mod:`app.role_tabs`) owner
``PUT  /settings/role-tabs``                   set them per role (one audit event)            owner
=============================================  =============================================  ======================

The switch (crm-105, :mod:`app.aa_prices`): on (the default), the agency's assistants read AA's prices to the agency
on screen and its Content studio viewers on the studio's AA prices page; off, only the owner and agents (studio owner
and editors). The agency's own margin and commission stay hidden from those roles either way. Changing it is owner
only (``team_manage``: it decides what the team sees) and is one ``update`` audit event on ``tenant_settings`` naming
the field (never the value), like the other owner switches.

AA-1433 (owner meeting 17/12/2026): the owner sets which tabs the agent and the assistant see (crm-107,
``crm.tenant_settings.role_tabs``; :mod:`app.role_tabs`). ``PUT`` takes ``{"role_tabs": {"agent": [...] | null,
"assistant": [...] | null}}``: a list replaces that role's tabs, ``null`` puts the role back on its standard tabs, a
role left out keeps what it had. Refused with 422: an unknown role (the owner always sees every tab), an unknown or
fixed tab, a tab the permission matrix keeps from the role (AA prices for the assistant only while the switch above is
on), a repeat. Owner only (``team_manage``: it decides what the
team sees), one ``update`` audit event on ``tenant_settings`` naming the field ``role_tabs`` (never the value). The
member's own tabs reach the web on ``GET /me`` (``tabs``).
"""

from __future__ import annotations

import uuid
from typing import Annotated, Any

from fastapi import Depends, Request
from pydantic import BaseModel, ConfigDict

from app import aa_prices, role_tabs
from app import today as today_rows
from app.auth.identity_config import AGENCY
from app.auth.route_guard import Caller, class_router, current_caller
from app.db import request_pool
from app.permissions import Action
from app.routers.agency import tenant_header
from app.tenancy import tenant_tx

router = class_router(AGENCY, tags=["today"])

CallerDep = Annotated[Caller, Depends(current_caller)]
TenantDep = Annotated[uuid.UUID, Depends(tenant_header)]


class RoleTabsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role_tabs: dict[str, list[str] | None]


class AaPricesIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    aa_prices_all_members: bool


@router.get("/today")
async def get_today(request: Request, caller: CallerDep, tenant_id: TenantDep) -> dict[str, Any]:
    """AA-1395: what waits on the caller now, by role (counts, times and links only)."""
    pool = await request_pool(request)
    async with tenant_tx(pool, caller, tenant_id, action=Action.TRIP_VIEW) as ctx:
        return await today_rows.today(ctx)


@router.get("/settings/aa-prices")
async def get_aa_prices_setting(request: Request, caller: CallerDep, tenant_id: TenantDep) -> dict[str, Any]:
    """AA-1395: the owner's "AA prices for every member" switch."""
    pool = await request_pool(request)
    async with tenant_tx(pool, caller, tenant_id, action=Action.TEAM_MANAGE) as ctx:
        return {"aa_prices_all_members": await aa_prices.switch(ctx)}


@router.put("/settings/aa-prices")
async def put_aa_prices_setting(
    request: Request, caller: CallerDep, tenant_id: TenantDep, body: AaPricesIn
) -> dict[str, Any]:
    """AA-1395: turn AA prices for every member on or off (applies at the next price read of each member)."""
    pool = await request_pool(request)
    async with tenant_tx(pool, caller, tenant_id, action=Action.TEAM_MANAGE) as ctx:
        await aa_prices.set_switch(ctx, body.aa_prices_all_members)
        ctx.audit("update", "allowed", "tenant_settings", None, fields=("aa_prices_all_members",))
        return {"aa_prices_all_members": body.aa_prices_all_members}


@router.get("/settings/role-tabs")
async def get_role_tabs(request: Request, caller: CallerDep, tenant_id: TenantDep) -> dict[str, Any]:
    """AA-1433: the tabs each agency role sees, the standard tabs and the tabs a role may be given."""
    pool = await request_pool(request)
    async with tenant_tx(pool, caller, tenant_id, action=Action.TEAM_MANAGE) as ctx:
        return role_tabs.matrix(await role_tabs.read(ctx), await aa_prices.switch(ctx))


@router.put("/settings/role-tabs")
async def put_role_tabs(request: Request, caller: CallerDep, tenant_id: TenantDep, body: RoleTabsIn) -> dict[str, Any]:
    """AA-1433: set the tabs of the agent and the assistant (applies at each member's next page)."""
    pool = await request_pool(request)
    async with tenant_tx(pool, caller, tenant_id, action=Action.TEAM_MANAGE) as ctx:
        aa_on = await aa_prices.switch(ctx)
        change = role_tabs.validate(body.role_tabs, aa_on)
        current = role_tabs.stored(await role_tabs.read(ctx))
        for role, tabs in body.role_tabs.items():
            if tabs is None:
                current.pop(role, None)
            else:
                current[role] = change[role]
        await role_tabs.save(ctx, current)
        ctx.audit("update", "allowed", "tenant_settings", None, fields=("role_tabs",))
        return role_tabs.matrix(current or None, aa_on)
