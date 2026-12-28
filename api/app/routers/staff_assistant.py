"""``/crm/staff/v1/assistant/usage``: the use and cost of the agency assistant (route class STAFF; AA-704 slice 3).

WORKFORCE ``crm-staff`` client (the class guard), then group ``crm-ops``, the operations desk that already reads across
agencies on this console; ``crm-support`` and any other group: 403 ``missing_group``. Read only. The work is in
:mod:`app.assistant.staff_view`: counts and money, never a question, an answer or a member.
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import Depends, Query, Request

from app.assistant import staff_view
from app.auth.identity_config import GROUP_CRM_OPS, STAFF
from app.auth.route_guard import Caller, class_router, require_group
from app.db import request_pool

router = class_router(STAFF, tags=["staff-assistant"])

Ops = Annotated[Caller, Depends(require_group(GROUP_CRM_OPS))]


@router.get("/assistant/usage")
async def get_assistant_usage(
    request: Request,
    caller: Ops,
    month: Annotated[str | None, Query(pattern=r"^20\d\d-(0[1-9]|1[0-2])$")] = None,
    by: staff_view.By = "month",
) -> dict[str, Any]:
    pool = await request_pool(request)
    return await staff_view.usage(pool, caller, month=staff_view.month_of(month), by=by)
