"""``GET /crm/staff/v1/today``: what waits on this AA staff member (route class STAFF; AA-1340).

WORKFORCE ``crm-staff`` client, group ``crm-ops`` or ``crm-support`` (the class guard); each group gets only its own
rows. Read only, counts and times only, no audit event: the reasons and the rows are in :mod:`app.staff_today`.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from fastapi import Depends, Request
from pydantic import BaseModel, ConfigDict

from app import staff_today
from app.auth.identity_config import STAFF
from app.auth.route_guard import Caller, class_router, current_caller
from app.db import request_pool

router = class_router(STAFF, tags=["staff-today"])


class StaffQueue(BaseModel):
    """One row: never an agency name, a trip, a ticket or a person."""

    model_config = ConfigDict(extra="forbid")
    id: Literal["releases.missing", "extra_nights", "releases.withdrawn", "support.waiting", "sessions.mine"]
    kind: Literal["queue"]
    band: Literal["late", "due_today", "do", "watch"]
    count: int
    href: str
    oldest_at: str | None
    due_at: str | None


class StaffTodayOut(BaseModel):
    model_config = ConfigDict(extra="forbid")
    contract: Literal["crm.staff_today.v1"]
    generated_at: str
    rows: list[StaffQueue]


@router.get("/today", response_model=StaffTodayOut)
async def get_today(request: Request, caller: Annotated[Caller, Depends(current_caller)]) -> dict[str, Any]:
    return await staff_today.today(await request_pool(request), caller)
