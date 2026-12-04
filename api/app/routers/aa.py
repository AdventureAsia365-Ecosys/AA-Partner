"""``/crm/v1`` Adventure Asia supply (route class AGENCY; card CRM-19, AA-947: the trip's Bookings tab, AA items).

=============================================  =============================================  ======================
Route                                          What                                           Who
=============================================  =============================================  ======================
``GET  /aa/catalog``                           served AA tours from the catalog cache         every role
``GET  /aa/products/{source_id}``              components, departures, "from" price (live)    every role
``POST /trips/{id}/aa-lines``                  a new AA line from a quote ("AA pending")      every role (a sell
                                                                                              amount: owner, agent)
``POST /lines/{id}/aa/{action}``               hold / confirm / release / requote             every role (a new
                                                                                              sell: owner, agent;
                                                                                              confirm: owner, agent)
``GET  /aa/tariff``                            the agency's AA tariff (JSON or Booking's CSV)  owner, agent
``GET  /aa/tariff/currencies``                 the currencies AA prices the tariff in today    owner, agent
``GET  /aa/terms``                             the agency's booking conditions with AA (live)  every role
``GET  /proposals/{id}/aa-final-quote``        AA's final price of the version's hold (live)   every role (amounts:
                                                                                              owner, agent)
``POST /proposals/{id}/aa-final-quote``        accept / decline AA's higher final price        owner, agent
=============================================  =============================================  ======================

Every ask is queued in ``crm.aa_request`` and sent by ``crm_booking_sync`` (:mod:`app.booking.sync`); the answer is
the line as it stands (``aa.pending`` while Booking has not answered). An AA line is never edited (403
``aa_line_read_only`` on the ledger routes). A confirm creates a real AA booking, so it needs ``aa_confirm`` (owner
and agent; the assistant gets 403 ``role_forbidden``, checked in :func:`app.booking.aa_lines.ask`). The product
look-up calls Booking live after the membership check, outside the database transaction.

AA-1030: ``GET /aa/tariff?currency=&format=json|csv&source_id=`` (booking.b2b.v1 1.4, :mod:`app.booking.tariff`) needs
``aa_tariff_view`` (owner, agent; the assistant 403 ``role_forbidden``), writes one ``aa_tariff_view`` audit event
(the currency, the format and the tour asked for, never an amount) and answers ``Cache-Control: no-store``; the CSV
is Booking's file, with its file name. Booking is read through :class:`app.booking.tariff.TariffReader` (at most two
reads in flight per process and one per agency, else 429 ``aa_tariff_busy``; a finished answer kept 60 s).
S270: ``GET /aa/tariff/currencies`` (same gate, no audit event: no price) answers ``{currencies, rate_date, checked}``,
USD plus the quote currencies Booking has an approved FX rate for today (:class:`app.booking.tariff.TariffCurrencies`,
10 min per process); Booking down or not connected -> every quote currency with ``checked: false``, never a 5xx.

AA-1189 D1: the Content studio reads the same tariff, through the same reader, for its owner and editors (an agency
with or without the CRM): ``GET /studio/aa-prices`` in :mod:`app.routers.studio_aa_prices`.

AA-1188: ``GET /aa/terms`` (booking.b2b.v1 ``GET /terms``, :mod:`app.booking.aa_terms`): the deposit %, balance days,
default cancellation fee tiers, AA's approved clauses and quote rules (quote validity, group size quoted on request,
child and infant ages). Every role (no price, no margin: what any agency member needs before quoting AA), read live
after the membership check, ``Cache-Control: no-store``.

AA-1359 (booking.b2b.v1 1.18, :mod:`app.booking.final_quote`): every AA price is provisional until AA confirms. When
AA's suppliers confirmed at a new net, Booking prices the hold again with the same margin; a higher final price waits
for the agency. An AA line answers it with ``POST /lines/{id}/aa/accept_final`` or ``decline_final`` (queued like any
ask); a builder version whose client choice AA holds with ``POST /proposals/{id}/aa-final-quote`` (``decision``
accept | decline, owner and agent: Booking is called after the membership check, outside the transaction, then the
version is updated in a second one). ``GET`` reads the amounts live (``b2b_*``: stripped for the assistant).
"""

from __future__ import annotations

import datetime as dt
import re
import uuid
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import Depends, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from app.auth.identity_config import AGENCY
from app.auth.route_guard import Caller, class_router, current_caller
from app.booking import aa_lines, aa_terms, contract, final_quote, products
from app.booking import tariff as aa_tariff
from app.booking.assortment import member_offer
from app.booking.client import BookingRefusal, BookingUnavailable
from app.catalog import currencies
from app.catalog import store as catalog
from app.db import request_pool
from app.errors import Unavailable
from app.permissions import Action, require
from app.routers.agency import tenant_header
from app.tenancy import tenant_tx

router = class_router(AGENCY, tags=["aa"])

CallerDep = Annotated[Caller, Depends(current_caller)]
TenantDep = Annotated[uuid.UUID, Depends(tenant_header)]
NO_STORE = "no-store"
_AUDIT_ID = re.compile(r"^[A-Za-z0-9:_-]{1,80}$")
ComponentKind = Literal["trip_plan", "hotel_room", "transfer", "guide", "activity", "entrance", "meal"]


class _Body(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PaxIn(_Body):
    adult: int = Field(ge=1, le=60)
    child: int = Field(default=0, ge=0, le=60)
    infant: int = Field(default=0, ge=0, le=20)


class RoomIn(_Body):
    occupancy: Literal["single", "double", "twin", "triple", "family"]
    count: int = Field(default=1, ge=1, le=30)


class AaLineIn(_Body):
    tour_source_id: str = Field(min_length=1, max_length=128)
    component_id: str = Field(pattern=r"^[A-Za-z0-9:_.-]{1,64}$")
    component_kind: ComponentKind
    departure_id: str | None = Field(default=None, pattern=r"^[A-Za-z0-9:_.-]{1,64}$")
    service_date: dt.date
    nights: int | None = Field(default=None, ge=1, le=60)
    pax: PaxIn
    rooms: list[RoomIn] | None = Field(default=None, max_length=30)
    currency: str = Field(pattern=r"^[A-Z]{3}$")
    sell_amount: Decimal | None = Field(default=None, ge=0, le=Decimal("999999999999.99"))


class AskIn(_Body):
    sell_amount: Decimal | None = Field(default=None, ge=0, le=Decimal("999999999999.99"))


def _booking(request: Request) -> tuple[Any, Any]:
    client = getattr(request.app.state, "booking_client", None)
    cache = getattr(request.app.state, "aa_products", None)
    if client is None or cache is None:
        raise Unavailable("booking_not_configured", "AA products are not connected on this environment")
    return client, cache


@router.get("/aa/catalog")
async def get_catalog(
    request: Request,
    caller: CallerDep,
    tenant_id: TenantDep,
    q: Annotated[str | None, Query(max_length=80)] = None,
    country: Annotated[str | None, Query(pattern=r"^[A-Z]{2}$")] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> dict[str, Any]:
    pool = await request_pool(request)
    # AA-1189 D2: the cache is the same for every agency; the search keeps only the tours this agency's AA assortment
    # offers (Booking's rules, read after the membership check and outside the transaction).
    offer = await member_offer(request, pool, caller, tenant_id, Action.TRIP_VIEW, tx=tenant_tx)
    async with tenant_tx(pool, caller, tenant_id, action=Action.TRIP_VIEW) as ctx:
        return {"tours": await catalog.search(ctx, (q or "").strip() or None, country, limit, offer)}


@router.get("/aa/products/{source_id}")
async def get_product(
    request: Request,
    caller: CallerDep,
    tenant_id: TenantDep,
    source_id: str,
    currency: Annotated[str | None, Query(pattern=r"^[A-Z]{3}$")] = None,
) -> dict[str, Any]:
    client, cache = _booking(request)
    pool = await request_pool(request)
    async with tenant_tx(pool, caller, tenant_id, action=Action.TRIP_VIEW) as ctx:
        tour = await catalog.tour(ctx, source_id)
    # Booking is called after the membership check, outside the transaction (no connection held while it answers).
    out = await products.lookup(cache, client, tenant_id, source_id, currency, today=dt.datetime.now(dt.UTC).date())
    return {**out, "tour": tour}


@router.post("/trips/{trip_id}/aa-lines", status_code=201)
async def post_aa_line(
    request: Request, caller: CallerDep, tenant_id: TenantDep, trip_id: uuid.UUID, body: AaLineIn
) -> dict[str, Any]:
    # AA-1219: an AA line (AA's quote and the agency's sell price) is in an enabled currency only
    currencies.refuse_unless_enabled(body.currency, await currencies.enabled(request.app.state))
    pool = await request_pool(request)
    async with tenant_tx(pool, caller, tenant_id, action=Action.TRIP_EDIT) as ctx:
        if body.sell_amount is not None:
            require(ctx, Action.MONEY_FIELDS_EDIT, object_kind="booking_line")
        return await aa_lines.request_line(ctx, trip_id, body.model_dump(mode="python"))


@router.post("/lines/{line_id}/aa/{action}")
async def post_aa_action(
    request: Request,
    caller: CallerDep,
    tenant_id: TenantDep,
    line_id: uuid.UUID,
    action: Literal["hold", "confirm", "release", "requote", "accept_final", "decline_final"],
    body: AskIn | None = None,
) -> dict[str, Any]:
    pool = await request_pool(request)
    async with tenant_tx(pool, caller, tenant_id, action=Action.TRIP_EDIT) as ctx:
        if body is not None and body.sell_amount is not None:
            require(ctx, Action.MONEY_FIELDS_EDIT, object_kind="booking_line", object_id=str(line_id))
        return await aa_lines.ask(ctx, line_id, action, body.model_dump() if body is not None else None)


class FinalDecisionIn(_Body):
    decision: Literal["accept", "decline"]


def _booking_client(request: Request) -> Any:
    client = getattr(request.app.state, "booking_client", None)
    if client is None:
        raise Unavailable("booking_not_configured", "AA products are not connected on this environment")
    return client


@router.get("/proposals/{proposal_id}/aa-final-quote")
async def get_aa_final_quote(
    request: Request, response: Response, caller: CallerDep, tenant_id: TenantDep, proposal_id: uuid.UUID
) -> dict[str, Any]:
    """AA-1359: AA's final price of the version's hold (status, both B2B totals, currency), read live."""
    client = _booking_client(request)
    pool = await request_pool(request)
    async with tenant_tx(pool, caller, tenant_id, action=Action.TRIP_VIEW) as ctx:
        row = await final_quote.proposal_row(ctx, proposal_id)
    response.headers["Cache-Control"] = NO_STORE
    try:
        return await final_quote.proposal_view(client, tenant_id, row)
    except (BookingRefusal, BookingUnavailable, contract.ContractError) as exc:
        raise aa_terms.booking_error(exc) from None


@router.post("/proposals/{proposal_id}/aa-final-quote")
async def post_aa_final_quote(
    request: Request, caller: CallerDep, tenant_id: TenantDep, proposal_id: uuid.UUID, body: FinalDecisionIn
) -> dict[str, Any]:
    """AA-1359: the agency accepts AA's higher final price of the version's hold, or declines it (the hold goes)."""
    client = _booking_client(request)
    pool = await request_pool(request)
    async with tenant_tx(pool, caller, tenant_id, action=Action.TRIP_EDIT) as ctx:
        require(ctx, Action.AA_CONFIRM, object_kind="proposal", object_id=str(proposal_id))
        row = await final_quote.proposal_row(ctx, proposal_id)
    try:
        hold, status = await final_quote.decide_proposal(client, tenant_id, row, body.decision)
    except (BookingRefusal, BookingUnavailable, contract.ContractError) as exc:
        raise aa_terms.booking_error(exc) from None
    async with tenant_tx(pool, caller, tenant_id, action=Action.TRIP_EDIT) as ctx:
        await final_quote.record_decision(ctx, row, hold, status)
        ctx.audit("aa_final_quote", "allowed", "proposal", str(proposal_id), reason=status)
    return {"status": status}


def _tariff_reader(request: Request) -> aa_tariff.TariffReader:
    reader = getattr(request.app.state, "aa_tariff", None)
    if reader is None:
        raise Unavailable("booking_not_configured", "AA products are not connected on this environment")
    return reader


@router.get("/aa/tariff")
async def get_tariff(
    request: Request,
    caller: CallerDep,
    tenant_id: TenantDep,
    currency: Annotated[str, Query(pattern=r"^[A-Z]{3}$")] = "USD",
    fmt: Annotated[Literal["json", "csv"], Query(alias="format")] = "json",
    source_id: Annotated[str | None, Query(min_length=1, max_length=128)] = None,
) -> Response:
    """AA-1030: the agency's own AA price per tour, season and pax band (B2B prices: owner and agent only)."""
    # AA-1191: AA prices are read in an enabled currency only (CIS Enabled currencies; USD only by default)
    currencies.refuse_unless_enabled(currency, await currencies.enabled(request.app.state))
    reader = _tariff_reader(request)
    pool = await request_pool(request)
    async with tenant_tx(pool, caller, tenant_id, action=Action.AA_TARIFF_VIEW) as ctx:
        # The currency as the object, the tour (when asked for one) as its id, the format as the reason: no amount.
        tours = (source_id,) if source_id and _AUDIT_ID.match(source_id) else ()
        ctx.audit(
            Action.AA_TARIFF_VIEW.value, "allowed", "aa_tariff", currency, reason=f"format_{fmt}", object_ids=tours
        )
    # Booking is called after the membership check, outside the transaction (no connection held while it answers),
    # through the bounded reader: 429 aa_tariff_busy instead of a third read in flight or a second for this agency.
    today = dt.datetime.now(dt.UTC).date()
    found = await reader.get(tenant_id, currency=currency, fmt=fmt, source_id=source_id, today=today)
    headers = {"Cache-Control": NO_STORE}
    if found.filename is not None:
        headers["Content-Disposition"] = f'attachment; filename="{found.filename}"'
    return Response(content=found.body, media_type=found.media_type, headers=headers)


@router.get("/aa/tariff/currencies")
async def get_tariff_currencies(request: Request, caller: CallerDep, tenant_id: TenantDep) -> dict[str, Any]:
    """S270: the currencies the AA prices page offers (USD + those AA has an approved FX rate for today)."""
    pool = await request_pool(request)
    async with tenant_tx(pool, caller, tenant_id, action=Action.AA_TARIFF_VIEW):
        pass  # the membership and the role; nothing is read here
    allowed = await currencies.enabled(request.app.state)
    offer = getattr(request.app.state, "aa_tariff_currencies", None)
    # Booking is asked after the membership check, outside the transaction (no connection held while it answers).
    out = aa_tariff.static_currencies() if offer is None else await offer.get(tenant_id, dt.datetime.now(dt.UTC).date())
    # AA-1191: only the currencies the platform enables (USD always)
    return {**out, "currencies": [c for c in out["currencies"] if c in allowed]}


@router.get("/currencies")
async def get_currencies(request: Request, caller: CallerDep, tenant_id: TenantDep) -> dict[str, Any]:
    """AA-1191: the currencies the platform enables (CIS Enabled currencies, USD first); the web hides the others."""
    pool = await request_pool(request)
    async with tenant_tx(pool, caller, tenant_id, action=Action.TRIP_VIEW):
        pass  # the membership; nothing is read here
    return {"enabled": list(await currencies.enabled(request.app.state)), "base": currencies.BASE}


@router.get("/aa/terms")
async def get_aa_terms(request: Request, response: Response, caller: CallerDep, tenant_id: TenantDep) -> dict[str, Any]:
    """AA-1188: the agency's booking conditions with AA (payment, cancellation fees, clauses, quote rules)."""
    client = getattr(request.app.state, "booking_client", None)
    if client is None:
        raise Unavailable("booking_not_configured", "AA products are not connected on this environment")
    pool = await request_pool(request)
    async with tenant_tx(pool, caller, tenant_id, action=Action.TRIP_VIEW):
        pass  # the membership and the role; nothing is read here
    # Booking is called after the membership check, outside the transaction (no connection held while it answers).
    response.headers["Cache-Control"] = NO_STORE
    return await aa_terms.read(client, tenant_id)
