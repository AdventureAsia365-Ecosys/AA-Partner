"""``GET /crm/workqueue/v1/counts`` — what waits in the CRM for a staff member, for another app's Today (AA-1389,
root ADR 0025 decision 6, contract ``workqueue.counts.v1``; route class ``workqueue``, guard
:mod:`app.auth.workqueue_guard`).

Accepted: the person's own WORKFORCE token of ``cis-admin`` (the CIS relay) or ``booking-staff`` (the Booking relay).
The guard has refused every bad request already; this handler only answers:

- ``access``: ``granted`` (a Partner group, the person checks passed), ``none`` (no Partner group, a refused E2E
  identity), ``mfa_required`` (the administrator MFA rule). The CRM has no "never signed in" state for staff (no staff
  row), so it never answers ``link_required``.
- ``queues``: the CRM keys of the root registry ``docs/contracts/rules/workqueue.registry.v1.json`` (byte copy in this
  repo) that the person may act on. The CRM block is still empty, so ``queues`` is ``[]``: the counters exist
  (:mod:`app.staff_today`, the CRM staff Today), the registry keys and their mapping per group do not yet;
  :data:`QUEUES` and the registry test keep the two in step.

No database read, no write, no outbound call, no audit row (counts are not personal data); ``Cache-Control:
no-store``, no CORS header. Log line ``workqueue_counts_served``: client kind, ``sub``, access, number of queues,
reason, ms; never a token, e-mail, name or count value.
"""

from __future__ import annotations

import logging
import time
from datetime import UTC, datetime
from typing import Any, Literal

from fastapi import Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from app.auth.identity_config import WORKQUEUE
from app.auth.route_guard import class_router, current_caller
from app.auth.workqueue_guard import GRANTED, NO_STORE, NONE

log = logging.getLogger(__name__)

CONTRACT = "workqueue.counts.v1"
APP = "partner"
MAX_COUNT = 100_000  # technical-constant: the contract's bound on one count (workqueue.counts.v1)
# The CRM block of the root registry: key -> band. Empty until the queues of the CRM staff Today
# (app.staff_today) get their keys there.
QUEUES: dict[str, str] = {}

router = class_router(WORKQUEUE, tags=["workqueue"])


class QueueCount(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key: str = Field(pattern=r"^[a-z][a-z0-9_]{1,63}$")
    band: Literal["late", "due_today", "decide", "do", "watch"]
    counted: int | None = Field(default=None, ge=0, le=MAX_COUNT)
    late: int | None = Field(default=None, ge=0, le=MAX_COUNT)
    due_today: int | None = Field(default=None, ge=0, le=MAX_COUNT)
    available: bool


class WorkqueueCounts(BaseModel):
    """``workqueue.counts.v1``: counts only, never money, names, ids, links or free text."""

    model_config = ConfigDict(extra="forbid")
    contract: Literal["workqueue.counts.v1"] = CONTRACT
    app: Literal["cis", "booking", "partner"] = APP
    checked_at: str
    access: Literal["granted", "none", "link_required", "mfa_required"]
    queues: list[QueueCount] = Field(default_factory=list, max_length=64)


def count_queues(groups: tuple[str, ...]) -> list[dict[str, Any]]:
    """The person's CRM queues (none in the registry yet)."""
    return []


def body(access: str, queues: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "contract": CONTRACT,
        "app": APP,
        "checked_at": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "access": access,
        "queues": queues,
    }


@router.get(
    "/counts",
    response_model=WorkqueueCounts,
    summary="CRM open-item counts of a staff member of another app (counts only)",
)
async def workqueue_counts(request: Request) -> JSONResponse:
    started = time.monotonic()
    caller = current_caller(request)
    access, reason = getattr(request.state, "workqueue_access", (NONE, "unknown"))
    queues = count_queues(caller.groups) if access == GRANTED else []
    log.info(
        "workqueue_counts_served app=%s client=%s sub=%s access=%s queues=%s reason=%s ms=%s",
        APP,
        caller.client_kind,
        caller.sub,
        access,
        len(queues),
        reason,
        int((time.monotonic() - started) * 1000),
    )
    return JSONResponse(body(access, queues), headers=NO_STORE)
