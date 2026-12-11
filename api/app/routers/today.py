"""``/crm/v1`` agency Today and the owner's AA prices switch (route class AGENCY; AA-1395, root ADR 0025 d8).

=============================================  =============================================  ======================
Route                                          What                                           Who
=============================================  =============================================  ======================
``GET  /today``                                the caller's Today rows by role (counts only,  every role
                                               :mod:`app.today`)
``GET  /settings/aa-prices``                   the "AA prices for every member" switch        owner
``PUT  /settings/aa-prices``                   set it (one audit event)                       owner
=============================================  =============================================  ======================

The switch (crm-105, :mod:`app.aa_prices`): on (the default), the agency's assistants read AA's prices to the agency
on screen and its Content studio viewers on the studio's AA prices page; off, only the owner and agents (studio owner
and editors). The agency's own margin and commission stay hidden from those roles either way. Changing it is owner
only (``team_manage``: it decides what the team sees) and is one ``update`` audit event on ``tenant_settings`` naming
the field (never the value), like the other owner switches.
"""

from __future__ import annotations

import uuid
from typing import Annotated, Any

from fastapi import Depends, Request
from pydantic import BaseModel, ConfigDict

from app import aa_prices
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
        return {"aa_prices_all_members": await aa_prices.switch(ctx.conn)}


@router.put("/settings/aa-prices")
async def put_aa_prices_setting(
    request: Request, caller: CallerDep, tenant_id: TenantDep, body: AaPricesIn
) -> dict[str, Any]:
    """AA-1395: turn AA prices for every member on or off (applies at the next price read of each member)."""
    pool = await request_pool(request)
    async with tenant_tx(pool, caller, tenant_id, action=Action.TEAM_MANAGE) as ctx:
        await aa_prices.set_switch(ctx.conn, body.aa_prices_all_members)
        ctx.audit("update", "allowed", "tenant_settings", None, fields=("aa_prices_all_members",))
        return {"aa_prices_all_members": body.aa_prices_all_members}
