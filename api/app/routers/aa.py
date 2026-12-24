"""``/crm/v1`` Adventure Asia supply (route class AGENCY; card CRM-19, AA-947: the trip's Bookings tab, AA items).

=============================================  =============================================  ======================
Route                                          What                                           Who
=============================================  =============================================  ======================
``GET  /aa/catalog``                           served AA tours from the catalog cache         every role
                                               (AA-1332 ``priced=true``: ``aa_priced`` each)
``GET  /aa/products/{source_id}``              components, departures, "from" price (live)    every role
``GET  /aa/simulated-labels``                  which of these tours have a simulated price    every role
``POST /trips/{id}/aa-lines``                  a new AA line from a quote ("AA pending")      every role (a sell
                                                                                              amount: owner, agent)
``POST /lines/{id}/aa/{action}``               hold / confirm / release / requote             every role (a new
                                                                                              sell: owner, agent;
                                                                                              confirm: owner, agent)
``GET  /aa/tariff``                            the agency's AA tariff (JSON or Booking's CSV)  owner, agent (JSON:
                                                                                              assistant by switch)
``GET  /aa/tariff/currencies``                 the currencies AA prices the tariff in today    owner, agent,
                                                                                              assistant by switch
``GET  /aa/terms``                             the agency's booking conditions with AA (live)  every role
``GET  /proposals/{id}/aa-final-quote``        AA's final price of the version's hold (live)   every role (amounts:
                                                                                              owner, agent)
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

AA-1395 (root ADR 0025 d8, crm-105, :mod:`app.aa_prices`): the assistant reads the same JSON while the agency's
switch "AA prices for every member" is on (the default): :func:`aa_price_gate` re-reads the switch on every request,
refuses the CSV, and the answer carries AA's price keys as ``agency_*`` (:func:`app.booking.tariff.studio_view`), so
the margin serializer keeps them and still strips every other margin key. Audit reason ``all_members`` (allowed) or
``aa_prices_off`` (refused).

AA-1189 D1: the Content studio reads the same tariff, through the same reader, for its owner and editors (an agency
with or without the CRM): ``GET /studio/aa-prices`` in :mod:`app.routers.studio_aa_prices`.

AA-1188: ``GET /aa/terms`` (booking.b2b.v1 ``GET /terms``, :mod:`app.booking.aa_terms`): the deposit %, balance days,
default cancellation fee tiers, AA's approved clauses and quote rules (quote validity, group size quoted on request,
child and infant ages). Every role (no price, no margin: what any agency member needs before quoting AA), read live
after the membership check, ``Cache-Control: no-store``.

AA-1359 (booking.b2b.v1 1.18, :mod:`app.booking.final_quote`): every AA price is provisional until AA confirms. When
AA's suppliers confirmed at a new net, Booking prices the hold again with the same margin and applies it at once,
lower or higher (business owner decision D4b = C: nothing for the agency to decide). The AA line shows the final
price (its ``aa.final``); ``GET /proposals/{id}/aa-final-quote`` reads a builder version's amounts live after the
membership check, outside the transaction (``b2b_*``: stripped for the assistant).
"""

from __future__ import annotations

import datetime as dt
import re
import uuid
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import Depends, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from app import aa_prices
from app.auth.identity_config import AGENCY
from app.auth.route_guard import Caller, class_router, current_caller
from app.booking import aa_lines, aa_terms, contract, final_quote, products
from app.booking import tariff as aa_tariff
from app.booking.assortment import member_offer
from app.booking.client import BookingRefusal, BookingUnavailable
from app.catalog import currencies
from app.catalog import store as catalog
from app.db import request_pool
from app.errors import Forbidden, Invalid, Unavailable, UnavailableRetry
from app.permissions import Action, require
from app.routers.agency import tenant_header
from app.tenancy import TenantContext, tenant_tx

router = class_router(AGENCY, tags=["aa"])

CallerDep = Annotated[Caller, Depends(current_caller)]
TenantDep = Annotated[uuid.UUID, Depends(tenant_header)]
NO_STORE = "no-store"
SourceId = Annotated[str, Field(min_length=1, max_length=128)]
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
    # AA-1456 (contract 1.24): one of the tour's price_options (GET /aa/products/{id}); None = AA's default price.
    price_option_ref: str | None = Field(default=None, pattern=r"^[A-Za-z0-9:_.-]{1,64}$")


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
    priced: bool = False,
) -> dict[str, Any]:
    pool = await request_pool(request)
    # AA-1189 D2: the cache is the same for every agency; the search keeps only the tours this agency's AA assortment
    # offers (Booking's rules, read after the membership check and outside the transaction).
    offer = await member_offer(request, pool, caller, tenant_id, Action.TRIP_VIEW, tx=tenant_tx)
    async with tenant_tx(pool, caller, tenant_id, action=Action.TRIP_VIEW) as ctx:
        tours = await catalog.search(ctx, (q or "").strip() or None, country, limit, offer)
    if not priced:
        return {"tours": tours}
    # AA-1332 (S300 UI audit T5, the builder's tour picker): each tour says whether AA has an agency price for it now
    # (Booking's product list, kept per agency, read after the transaction); None when AA cannot be reached.
    cache = getattr(request.app.state, "aa_products", None)
    ids = await products.priced_ids(cache, tenant_id) if cache is not None else None
    return {"tours": [{**t, "aa_priced": None if ids is None else t["source_id"] in ids} for t in tours]}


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


@router.get("/aa/simulated-labels")
async def get_simulated_labels(
    request: Request,
    caller: CallerDep,
    tenant_id: TenantDep,
    source_id: Annotated[list[SourceId], Query(min_length=1, max_length=50)],
) -> dict[str, Any]:
    """AA-1471: the tours (of those asked) whose AA price is simulated; no price, always 200 for a member."""
    pool = await request_pool(request)
    async with tenant_tx(pool, caller, tenant_id, action=Action.TRIP_VIEW):
        pass  # the membership check; Booking is read outside the transaction
    return await products.simulated_labels(getattr(request.app.state, "aa_products", None), tenant_id, source_id)


@router.post("/trips/{trip_id}/aa-lines", status_code=201)
async def post_aa_line(
    request: Request, caller: CallerDep, tenant_id: TenantDep, trip_id: uuid.UUID, body: AaLineIn
) -> dict[str, Any]:
    # AA-1219: an AA line (AA's quote and the agency's sell price) is in an enabled currency only
    currencies.refuse_unless_enabled(body.currency, await currencies.enabled(request.app.state))
    pool = await request_pool(request)
    if body.price_option_ref is not None:
        if body.component_kind != "trip_plan":
            raise Invalid("invalid_price_option_ref", "a price option applies to the whole tour only")
        # AA-1456: the membership check first, then Booking (cached, outside the transaction), then the line.
        async with tenant_tx(pool, caller, tenant_id, action=Action.TRIP_EDIT):
            pass
        cache = getattr(request.app.state, "aa_products", None)
        if cache is not None:
            await products.check_price_option(cache, tenant_id, body.tour_source_id, body.price_option_ref)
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
    action: Literal["hold", "confirm", "release", "requote"],
    body: AskIn | None = None,
) -> dict[str, Any]:
    pool = await request_pool(request)
    async with tenant_tx(pool, caller, tenant_id, action=Action.TRIP_EDIT) as ctx:
        if body is not None and body.sell_amount is not None:
            require(ctx, Action.MONEY_FIELDS_EDIT, object_kind="booking_line", object_id=str(line_id))
        return await aa_lines.ask(ctx, line_id, action, body.model_dump() if body is not None else None)


def _booking_client(request: Request) -> Any:
    client = getattr(request.app.state, "booking_client", None)
    if client is None:
        raise Unavailable("booking_not_configured", "AA products are not connected on this environment")
    return client


@router.get("/proposals/{proposal_id}/aa-final-quote")
async def get_aa_final_quote(
    request: Request, response: Response, caller: CallerDep, tenant_id: TenantDep, proposal_id: uuid.UUID
) -> dict[str, Any]:
    """AA-1359: AA's final price of the version's hold (status, direction, both B2B totals, the change), read live."""
    client = _booking_client(request)
    pool = await request_pool(request)
    async with tenant_tx(pool, caller, tenant_id, action=Action.TRIP_VIEW) as ctx:
        row = await final_quote.proposal_row(ctx, proposal_id)
    response.headers["Cache-Control"] = NO_STORE
    try:
        return await final_quote.proposal_view(client, tenant_id, row)
    except (BookingRefusal, BookingUnavailable, contract.ContractError) as exc:
        raise aa_terms.booking_error(exc) from None


def _tariff_reader(request: Request) -> aa_tariff.TariffReader:
    reader = getattr(request.app.state, "aa_tariff", None)
    if reader is None:
        raise Unavailable("booking_not_configured", "AA products are not connected on this environment")
    return reader


async def aa_price_gate(ctx: TenantContext, currency: str, *, fmt: str = "json") -> bool:
    """AA-1395 (:mod:`app.aa_prices`): may this member read AA's prices to the agency? Owner and agent always (the
    matrix); the assistant while the agency's switch is on, on screen only (the CSV file stays owner and agent). A
    refusal is one ``denied`` audit event and 403 (``role_forbidden``, or ``aa_prices_off`` when the owner turned the
    switch off). Returns True when the switch is what allowed it (the answer is then renamed, :func:`tariff_body`)."""
    role = ctx.member_role
    if aa_prices.crm_reads(role, switch_on=False):
        return False
    if not aa_prices.crm_by_switch(role) or fmt != "json":
        ctx.audit(Action.AA_TARIFF_VIEW.value, "denied", "permission", reason="role_forbidden")
        raise Forbidden("role_forbidden", f"the {role} role may not do {Action.AA_TARIFF_VIEW.value}")
    if not await aa_prices.switch(ctx):
        ctx.audit(Action.AA_TARIFF_VIEW.value, "denied", "aa_tariff", currency, reason=aa_prices.REASON_OFF)
        raise Forbidden(aa_prices.REASON_OFF, "the agency owner shows AA prices to the owner and agents only")
    return True


def tariff_body(body: bytes, by_switch: bool) -> bytes:
    """The JSON answer of a read the switch allowed: AA's price keys renamed ``agency_*`` (the studio's answer), so
    the margin serializer, which strips ``b2b_*`` for the assistant, keeps them; every other margin key is still
    stripped."""
    if not by_switch:
        return body
    try:
        return aa_tariff.encode(aa_tariff.studio_view(body))
    except (ValueError, TypeError):
        raise UnavailableRetry(
            "booking_unavailable", aa_tariff.RETRY_AFTER_S, "AA cannot be reached right now; try again in a minute"
        ) from None


@router.get("/aa/tariff")
async def get_tariff(
    request: Request,
    caller: CallerDep,
    tenant_id: TenantDep,
    currency: Annotated[str, Query(pattern=r"^[A-Z]{3}$")] = "USD",
    fmt: Annotated[Literal["json", "csv"], Query(alias="format")] = "json",
    source_id: Annotated[str | None, Query(min_length=1, max_length=128)] = None,
) -> Response:
    """AA-1030: the agency's own AA price per tour, season and pax band (owner and agent; AA-1395: the assistant too,
    on screen, while the agency's "AA prices for every member" switch is on)."""
    # AA-1191: AA prices are read in an enabled currency only (CIS Enabled currencies; USD only by default)
    currencies.refuse_unless_enabled(currency, await currencies.enabled(request.app.state))
    reader = _tariff_reader(request)
    pool = await request_pool(request)
    async with tenant_tx(pool, caller, tenant_id, action=Action.TRIP_VIEW) as ctx:
        by_switch = await aa_price_gate(ctx, currency, fmt=fmt)
        # The currency as the object, the tour (when asked for one) as its id, the format (or, for a read the switch
        # allowed, "all_members") as the reason: no amount.
        tours = (source_id,) if source_id and _AUDIT_ID.match(source_id) else ()
        reason = aa_prices.REASON_SWITCH if by_switch else f"format_{fmt}"
        ctx.audit(Action.AA_TARIFF_VIEW.value, "allowed", "aa_tariff", currency, reason=reason, object_ids=tours)
    # Booking is called after the membership check, outside the transaction (no connection held while it answers),
    # through the bounded reader: 429 aa_tariff_busy instead of a third read in flight or a second for this agency.
    today = dt.datetime.now(dt.UTC).date()
    found = await reader.get(tenant_id, currency=currency, fmt=fmt, source_id=source_id, today=today)
    headers = {"Cache-Control": NO_STORE}
    if found.filename is not None:
        headers["Content-Disposition"] = f'attachment; filename="{found.filename}"'
    return Response(content=tariff_body(found.body, by_switch), media_type=found.media_type, headers=headers)


@router.get("/aa/tariff/currencies")
async def get_tariff_currencies(request: Request, caller: CallerDep, tenant_id: TenantDep) -> dict[str, Any]:
    """S270: the currencies the AA prices page offers (USD + those AA has an approved FX rate for today)."""
    pool = await request_pool(request)
    async with tenant_tx(pool, caller, tenant_id, action=Action.TRIP_VIEW) as ctx:
        await aa_price_gate(ctx, "USD")  # the membership and the AA price gate; nothing is read here, no read event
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
