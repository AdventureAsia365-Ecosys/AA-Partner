"""``/crm/ops/v1/tenants/{tenant_id}/members/{member_id}/authenticator-reset`` (AA-1397, root ADR 0006b amendment A2,
crm.ops.v1 1.19): AA support resets a member's lost authenticator app, for an only owner who lost the phone or an
agency whose owner cannot do it. ``crm-platform-admin`` only, with a ticket reference (``ticket_ref``) that goes on the
agency's ``member_mfa_reset`` audit row. Same checks, Cognito call, sign-out and notice mail as the owner's reset on
the Team page (:mod:`app.members.authenticator`). AA-1399: AA support may also reset a member the agency removed
(``disabled``), for a person who lost the phone and is invited back; every CRM session of the person ends
(``crm.session_revocation``) besides Cognito's sign-out (``signed_out``).

Answers ``{member_id, authenticator: "reset", signed_out, notified}``; 404 ``member_not_found`` /
``account_not_found``, 409 ``member_not_active`` (a member who never joined) / ``not_partner_account``, 503
``reset_not_configured`` (before the Infra grant), 502 ``reset_failed``.
"""

from __future__ import annotations

import uuid
from typing import Literal

from fastapi import Request

from app.auth.identity_config import OPS
from app.auth.route_guard import class_router
from app.db import request_pool
from app.members import recovery
from app.routers.ops import PlatformAdmin, TicketIn, _Out

router = class_router(OPS, tags=["ops"])


class MemberAuthenticatorReset(_Out):
    """The member's authenticator was deleted; a new one is enrolled at their next sign-in."""

    member_id: str
    authenticator: Literal["reset"]
    signed_out: bool
    notified: bool


@router.post("/tenants/{tenant_id}/members/{member_id}/authenticator-reset", response_model=MemberAuthenticatorReset)
async def reset_member_authenticator(
    request: Request, tenant_id: uuid.UUID, member_id: uuid.UUID, body: TicketIn, caller: PlatformAdmin
) -> dict:
    pool = await request_pool(request)
    return await recovery.reset_member_authenticator(
        pool,
        tenant_id,
        member_id,
        staff_sub=caller.sub,
        directory=request.app.state.directory,
        mailer=request.app.state.mailer,
        ticket_ref=body.ticket_ref,
    )
