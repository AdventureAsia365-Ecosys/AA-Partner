"""``/crm/v1/studio/aa-prices`` (route class AGENCY; AA-1189 D1): the agency's own AA prices for the Content studio,
read only, for every agency AA has activated for B2B, with or without the CRM add-on.

==============================================  ===================================================  ==============
Route                                           What                                                 Who (studio)
==============================================  ===================================================  ==============
``GET  /studio/aa-prices?currency=``            the agency's AA tariff (JSON; prices as              owner, editor;
                                                ``agency_*``)                                        viewer by switch
==============================================  ===================================================  ==============

Why here. Before D1 only an agency with a CRM plan saw its wholesale prices (``GET /crm/v1/aa/tariff``, CRM roles
owner / agent). The S295 pricing audit (decision D1) puts a read-only "AA prices for your agency" page in the Content
plan: an agency without the CRM has no CRM agency and no ``crm.member`` row, and only this API holds the M2M client
Booking trusts (``booking.b2b.v1`` ``GET /tariff``). The studio's server (``web/app/api/studio/aa-prices``) forwards the
person's own partner-pool access token here with the studio's tenant as ``X-AA-Tenant-Id``.

Who (checked server side, in this order, before Booking hears of it):

1. the currency is one the platform enables (AA-1191; USD by default), else 422;
2. CIS ``tenant.membership.v1`` says which ACTIVE Content studio membership the caller's ``(iss, sub)`` holds in that
   tenant (:mod:`app.cis.studio_member`, never the request): none -> 403 ``not_studio_member``; owner and editor
   read; AA-1395 (root ADR 0025 d8): a viewer reads while the agency's "AA prices for every member" switch is on
   (crm-105, :mod:`app.aa_prices`; the default, and always for a Content-only agency, which has no CRM settings),
   else 403 ``aa_prices_off``. The tenant is the header's, and
   the membership must be in that very tenant, so a member of agency A asking with agency B's id is refused here;
3. Booking answers for the tenant only (its ``b2b_partners`` row): an agency AA has not activated, or has suspended, is
   409 ``aa_partner_not_active`` (:func:`app.booking.tariff.booking_error`). No CRM feature is opened: no CRM table is
   read, no CRM role is granted.

Audit. Every allowed read and every viewer refusal is one ``aa_tariff_view`` event (object ``aa_tariff``, the currency
as its id, reason ``studio_view`` / ``all_members`` (a viewer by the switch) / ``aa_prices_off`` / ``role_forbidden``, actor ``studio-member:<CIS membership id>``, never an amount)
written in ``crm.audit_event`` through :func:`app.cis.studio_audit.studio_member_tx` when the CRM holds an agency with
that id (it shows in that agency's Access log). A Content-only agency has no CRM agency, and ``crm.audit_event``
references one, so its view is on record in the API log line ``crm_studio_aa_prices_view`` (ids and codes only),
like the studio Trip planner key rotation (AA-1139). The line is written in both cases (``audited=crm|log``).

Prices. Read through the same bounded :class:`app.booking.tariff.TariffReader` as the CRM page (one read per agency in
flight, two per process, 429 ``aa_tariff_busy``; a finished answer kept 60 s), so the studio and the CRM of one agency
share one Booking read. The JSON is :func:`app.booking.tariff.studio_view` (``b2b_*`` -> ``agency_*``: the margin
serializer strips ``b2b_*`` for a request without a CRM role). JSON only: the page builds the CSV of the rows it shows
and prints itself. ``Cache-Control: no-store``.
"""

from __future__ import annotations

import datetime as dt
import logging
import uuid
from typing import Annotated, Any

from fastapi import Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse

from app import aa_prices
from app.auth.identity_config import AGENCY
from app.auth.route_guard import Caller, class_router, current_caller
from app.booking import tariff as aa_tariff
from app.catalog import currencies
from app.cis import studio_member
from app.cis.studio_audit import studio_member_tx
from app.db import request_pool
from app.errors import UnavailableRetry
from app.permissions import Action
from app.routers.aa import _tariff_reader
from app.routers.agency import tenant_header

log = logging.getLogger(__name__)

router = class_router(AGENCY, tags=["aa"])

CallerDep = Annotated[Caller, Depends(current_caller)]
TenantDep = Annotated[uuid.UUID, Depends(tenant_header)]
NO_STORE = {"Cache-Control": "no-store"}
OBJECT_KIND = "aa_tariff"


async def _record(
    request: Request,
    tenant_id: uuid.UUID,
    member: studio_member.StudioMember,
    currency: str,
) -> bool:
    """The gate and its audit, in one transaction of the agency: AA-1395, a viewer reads while the agency's switch
    "AA prices for every member" is on (:mod:`app.aa_prices`, re-read here on every request; a Content-only agency
    has no CRM settings row: on). One audit event in the agency's audit when the CRM holds the agency, and always the
    log line. Returns whether the member may read."""
    pool = await request_pool(request)
    async with studio_member_tx(pool, tenant_id, membership_id=member.membership_id) as ctx:
        by_switch = member.role not in aa_prices.STUDIO_READERS
        switch_on = await aa_prices.switch(ctx.conn) if by_switch else True
        allowed = aa_prices.studio_reads(member.role, switch_on)
        if allowed:
            reason = aa_prices.REASON_SWITCH if by_switch else "studio_view"
        else:
            reason = aa_prices.REASON_OFF if member.role in aa_prices.SWITCHED_STUDIO_ROLES else "role_forbidden"
        ctx.audit(Action.AA_TARIFF_VIEW.value, "allowed" if allowed else "denied", OBJECT_KIND, currency, reason=reason)
        audited = "crm" if ctx.status is not None else "log"
    log.info(
        "crm_studio_aa_prices_view tenant_id=%s membership_id=%s role=%s currency=%s outcome=%s reason=%s audited=%s",
        tenant_id,
        member.membership_id,
        member.role,
        currency,
        "allowed" if allowed else "denied",
        reason,
        audited,
    )
    return allowed


@router.get("/studio/aa-prices")
async def get_studio_aa_prices(
    request: Request,
    caller: CallerDep,
    tenant_id: TenantDep,
    currency: Annotated[str, Query(pattern=r"^[A-Z]{3}$")] = "USD",
) -> JSONResponse:
    """AA-1189 D1: the agency's own AA price per tour, season and pax band, for its Content studio owner and editors."""
    currencies.refuse_unless_enabled(currency, await currencies.enabled(request.app.state))
    reader = _tariff_reader(request)
    member = await studio_member.lookup(
        getattr(request.app.state, "studio_activation", None), caller.iss, caller.sub, tenant_id
    )
    if member is None:
        log.warning("crm_studio_aa_prices_refused tenant_id=%s reason=not_studio_member", tenant_id)
        raise HTTPException(status_code=403, detail="not_studio_member")
    if not await _record(request, tenant_id, member, currency):
        off = member.role in aa_prices.SWITCHED_STUDIO_ROLES
        raise HTTPException(status_code=403, detail=aa_prices.REASON_OFF if off else "role_forbidden")
    # Booking is called after the membership check and the audit, outside the transaction (no connection held while it
    # answers), through the bounded reader shared with the CRM page.
    found = await reader.get(tenant_id, currency=currency, fmt="json", today=dt.datetime.now(dt.UTC).date())
    try:
        body: Any = aa_tariff.studio_view(found.body)
    except (ValueError, TypeError):
        raise UnavailableRetry(
            "booking_unavailable", aa_tariff.RETRY_AFTER_S, "AA cannot be reached right now; try again in a minute"
        ) from None
    return JSONResponse(body, headers=NO_STORE)
