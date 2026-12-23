"""Reading ``booking.b2b.v1`` answers (root contract, minor 1.1; 1.2 for :func:`held_set`; 1.4 for :func:`tariff`) into
small typed values (AA-947, AA-952, AA-1030; :func:`fx_rates`, 1.0 ``GET /fx-rates``, for the S270 tariff currencies).
1.18 (AA-1359): :func:`hold` also reads the quote the hold holds and its ``final_quote`` (both tolerant), and events
carry ``final_status`` (``hold.final_quote``).

A **tolerant reader**: the fields the CRM uses are checked (type, pattern, enum); fields it does not use are ignored,
so an additive minor (contracts README rule 2) never breaks the CRM. A missing or malformed field the CRM needs raises
:class:`ContractError` (the caller treats it as a transient ``booking_contract`` failure: Booking is retried, nothing
half-read is stored). Events are read one by one (:func:`event`): an event of a type this build does not know is still
returned (``known = False``) so the feed records it as ignored and moves on.
"""

from __future__ import annotations

import datetime as dt
import re
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
from typing import Any

from app.booking import simulated_label
from app.booking.contract_final import FinalQuote, HoldQuote, final_quote, hold_quote

_ID = re.compile(r"^[A-Za-z0-9:_.-]{1,64}$")
_HASH = re.compile(r"^[a-f0-9]{64}$")
_CURRENCY = re.compile(r"^[A-Z]{3}$")
_AMOUNT = re.compile(r"^-?\d+(\.\d{1,2})?$")
_RATE = re.compile(r"^\d+(\.\d{1,8})?$")
_CODE = re.compile(r"^[a-z][a-z_]{0,39}$")
_TYPE = re.compile(r"^[a-z][a-z_.]{0,39}$")
AVAILABILITY = frozenset({"available", "on_request", "sold_out"})
HOLD_STATUSES = frozenset({"active", "confirmed", "expired", "released"})
BOOKING_LINE_STATUSES = frozenset({"confirmed", "on_request", "declined", "cancelled"})
EVENT_TYPES = frozenset(
    {
        "hold.expired",
        "hold.extended",
        "line.confirmed",
        "line.declined",
        "booking.cancelled",
        "departure.guaranteed",
        "departure.cancelled",
        "departure.incident",
        "departure.incident_cleared",
        "departure.time_change",
        "line.supplier_status",
        "hold.final_quote",  # 1.18 (AA-1359): AA priced the hold again and applied the final quote
    }
)
DECLINE_CODES = frozenset({"sold_out", "supplier_unavailable", "minimum_not_met", "other"})
# 1.1 Event.incident_code (departure.incident / departure.incident_cleared): a fixed list, never free text (AA-961).
INCIDENT_CODES = frozenset({"weather", "road", "health", "political", "supplier", "other"})
# 1.15 supplier request state of an AA line (AA-1357): QuoteLine.supplier_request.state and line.supplier_status.
SUPPLIER_STATES = frozenset({"waiting", "confirmed", "price_changed", "declined", "not_requested"})
# 1.18 (AA-1359): the status of a hold's final quote (Hold.final_quote.status, hold.final_quote final_status); applied
# only: every final price applies at once (business owner decision D4b = C). An unknown status reads as no final quote.
FINAL_STATUSES = frozenset({"applied"})
COMPONENT_KINDS = frozenset({"trip_plan", "hotel_room", "transfer", "guide", "activity", "entrance", "meal"})


class ContractError(ValueError):
    """An answer the CRM cannot read; the message names the field, never a value."""


def _obj(value: Any, name: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ContractError(f"{name} is not an object")
    return value


def _str(data: dict[str, Any], key: str, pattern: re.Pattern[str] | None = None, *, optional: bool = False) -> Any:
    value = data.get(key)
    if value is None and optional:
        return None
    if not isinstance(value, str) or (pattern is not None and not pattern.match(value)):
        raise ContractError(f"{key} is missing or malformed")
    return value


def _decimal(value: Any, pattern: re.Pattern[str], name: str) -> Decimal:
    if not isinstance(value, str) or not pattern.match(value):
        raise ContractError(f"{name} is not a decimal string")
    try:
        return Decimal(value)
    except InvalidOperation:  # pragma: no cover — the pattern already guarantees a decimal
        raise ContractError(f"{name} is not a decimal string") from None


def _datetime(value: Any, name: str) -> dt.datetime:
    if not isinstance(value, str):
        raise ContractError(f"{name} is not a date-time")
    try:
        parsed = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise ContractError(f"{name} is not a date-time") from None
    if parsed.tzinfo is None:
        raise ContractError(f"{name} has no offset")
    return parsed


def _date(value: Any, name: str) -> dt.date:
    if not isinstance(value, str):
        raise ContractError(f"{name} is not a date")
    try:
        return dt.date.fromisoformat(value)
    except ValueError:
        raise ContractError(f"{name} is not a date") from None


def money(value: Any, name: str) -> tuple[Decimal, str]:
    data = _obj(value, name)
    return _decimal(data.get("amount"), _AMOUNT, f"{name}.amount"), _str(data, "currency", _CURRENCY)


@dataclass(frozen=True)
class QuoteLine:
    quote_id: str
    price_hash: str
    valid_until: dt.datetime
    currency: str
    rate_per_usd: Decimal
    rate_date: dt.date
    b2b_price: Decimal
    unit: str
    availability: str
    departure_id: str | None
    supplier_state: str | None = None
    supplier_due_at: dt.datetime | None = None
    simulated_label: str | None = None  # 1.25 (AA-1471)


def supplier_request(value: Any) -> tuple[str | None, dt.datetime | None]:
    """A 1.15 ``SupplierRequestState`` read tolerantly: (state, due_at), (None, None) when absent or unknown; the due
    time only with ``waiting``."""
    state = value.get("state") if isinstance(value, dict) else None
    if state not in SUPPLIER_STATES:
        return None, None
    due = _occurred_at(value.get("due_at")) if state == "waiting" else None
    return state, due


def quote_line(data: Any, line_ref: str) -> QuoteLine:
    """The one line ``line_ref`` of a ``Quote`` (the CRM quotes one AA line per call)."""
    quote = _obj(data, "quote")
    fx = _obj(quote.get("fx"), "fx")
    lines = quote.get("lines")
    if not isinstance(lines, list):
        raise ContractError("lines is not a list")
    mine = [x for x in lines if isinstance(x, dict) and x.get("line_ref") == line_ref]
    if len(mine) != 1:
        raise ContractError("the quote does not answer the line exactly once")
    line = mine[0]
    amount, currency = money(line.get("b2b_price"), "b2b_price")
    quote_currency = _str(quote, "currency", _CURRENCY)
    if currency != quote_currency or amount < 0:
        raise ContractError("b2b_price is not in the quote currency")
    availability = _str(line, "availability")
    if availability not in AVAILABILITY:
        raise ContractError("availability is unknown")
    rate = _decimal(fx.get("rate_per_usd"), _RATE, "fx.rate_per_usd")
    if rate <= 0:
        raise ContractError("fx.rate_per_usd is not positive")
    supplier_state, supplier_due_at = supplier_request(line.get("supplier_request"))
    return QuoteLine(
        quote_id=_str(quote, "quote_id", _ID),
        price_hash=_str(quote, "price_hash", _HASH),
        valid_until=_datetime(quote.get("valid_until"), "valid_until"),
        currency=quote_currency,
        rate_per_usd=rate,
        rate_date=_date(fx.get("rate_date"), "fx.rate_date"),
        b2b_price=amount,
        unit=_str(line, "unit"),
        availability=availability,
        departure_id=_str(line, "departure_id", _ID, optional=True),
        supplier_state=supplier_state,
        supplier_due_at=supplier_due_at,
        simulated_label=simulated_label.read(line.get("simulated_label")),
    )


REPICK_REASON = "price_option_withdrawn"


@dataclass(frozen=True)
class RepickLine:
    """1.26 (AA-1466): a line Booking did not price because the price option it names is no longer offered to the
    agency; ``options`` = the prices the agency may pick now (opaque refs, the default first), never a DMC."""

    line_ref: str
    options: tuple[PriceOption, ...]


def repick_line(data: Any, line_ref: str) -> RepickLine | None:
    """The 1.26 ``Quote.lines_to_repick`` entry of ``line_ref``; None when the quote lists none for it (a 1.25 Booking,
    or the line was priced). Tolerant: an unknown reason is ignored (the line then reads as not answered), an option
    that does not read is dropped (the agency picks among the others), the price is not kept (the re-quote prices)."""
    quote = _obj(data, "quote")
    entries = quote.get("lines_to_repick")
    if not isinstance(entries, list):
        return None
    for entry in entries:
        if not isinstance(entry, dict) or entry.get("line_ref") != line_ref or entry.get("reason") != REPICK_REASON:
            continue
        options: list[PriceOption] = []
        for item in entry.get("price_options") or []:
            if isinstance(item, dict) and isinstance(item.get("default"), bool):
                ref = item.get("price_option_ref")
                if isinstance(ref, str) and _ID.match(ref):
                    options.append(PriceOption(ref, item["default"]))
        return RepickLine(line_ref, tuple(options[:PRICE_OPTIONS_MAX]))
    return None


@dataclass(frozen=True)
class Hold:
    hold_id: str
    status: str
    expires_at: dt.datetime
    line_status: str | None
    # AA-1358: how the hold holds each line (line_ref -> available | on_request), read tolerantly (unknown values left
    # out). A room the quote answered available can be held on request (its allotment was used up in between).
    line_statuses: dict[str, str] = field(default_factory=dict)
    quote: HoldQuote | None = None  # 1.2, read tolerantly (None from an older or partial answer)
    final: FinalQuote | None = None  # 1.18 (AA-1359), read tolerantly (None when absent or unreadable)


def hold(data: Any, line_ref: str | None = None) -> Hold:
    body = _obj(data, "hold")
    status = _str(body, "status")
    if status not in HOLD_STATUSES:
        raise ContractError("hold status is unknown")
    statuses = {
        line["line_ref"]: line["line_status"]
        for line in body.get("lines") or []
        if isinstance(line, dict) and isinstance(line.get("line_ref"), str) and line.get("line_status") in AVAILABILITY
    }
    return Hold(
        hold_id=_str(body, "hold_id", _ID),
        status=status,
        expires_at=_datetime(body.get("expires_at"), "expires_at"),
        line_status=statuses.get(line_ref) if line_ref is not None else None,
        line_statuses=statuses,
        quote=hold_quote(body),
        final=final_quote(body.get("final_quote")),
    )


@dataclass(frozen=True)
class Booking:
    booking_id: str
    hold_id: str
    trip_case_code: str
    line_status: str


def booking(data: Any, line_ref: str) -> Booking:
    body = _obj(data, "booking")
    mine = [x for x in body.get("lines") or [] if isinstance(x, dict) and x.get("line_ref") == line_ref]
    if len(mine) != 1 or mine[0].get("status") not in BOOKING_LINE_STATUSES:
        raise ContractError("the booking does not answer the line exactly once")
    code = _str(body, "trip_case_code")
    if not 1 <= len(code) <= 32 or any(ord(c) < 32 for c in code):
        raise ContractError("trip_case_code is malformed")
    return Booking(
        booking_id=_str(body, "booking_id", _ID),
        hold_id=_str(body, "hold_id", _ID),
        trip_case_code=code,
        line_status=mine[0]["status"],
    )


def booking_lines(data: Any) -> dict[str, str]:
    """Every line of a ``Booking`` answer: ``line_ref`` -> status (AA-952: one confirm answers a whole hold set, so the
    sync writes each line of the set from it). A line with an unknown status is left out."""
    body = _obj(data, "booking")
    out: dict[str, str] = {}
    for line in body.get("lines") or []:
        if (
            isinstance(line, dict)
            and isinstance(line.get("line_ref"), str)
            and line.get("status") in BOOKING_LINE_STATUSES
        ):
            out[line["line_ref"]] = line["status"]
    return out


@dataclass(frozen=True)
class HeldLine:
    b2b_price: Decimal
    line_status: str | None


@dataclass(frozen=True)
class HeldSet:
    """A ``Hold`` answer with the quote it holds (contract 1.2, AA-952): what the CRM needs to write the AA lines of an
    accepted proposal (the net = each line's ``b2b_price`` with the quote's FX lock) and to confirm it later."""

    hold_id: str
    quote_id: str
    status: str
    expires_at: dt.datetime
    price_hash: str
    currency: str
    rate_per_usd: Decimal
    rate_date: dt.date
    lines: dict[str, HeldLine]


def held_set(data: Any) -> HeldSet:
    """A 1.1 answer (no ``price_hash`` / ``fx`` / line prices) is a :class:`ContractError`: Booking is not on 1.2 yet,
    the caller retries later and writes nothing."""
    body = _obj(data, "hold")
    status = _str(body, "status")
    if status not in HOLD_STATUSES:
        raise ContractError("hold status is unknown")
    currency = _str(body, "currency", _CURRENCY)
    fx = _obj(body.get("fx"), "fx")
    rate = _decimal(fx.get("rate_per_usd"), _RATE, "fx.rate_per_usd")
    if rate <= 0:
        raise ContractError("fx.rate_per_usd is not positive")
    lines: dict[str, HeldLine] = {}
    for line in body.get("lines") or []:
        if not isinstance(line, dict):
            raise ContractError("a hold line is not an object")
        ref = _str(line, "line_ref", _ID)
        amount, line_currency = money(line.get("b2b_price"), "b2b_price")
        if line_currency != currency or amount < 0:
            raise ContractError("b2b_price is not in the hold currency")
        status_of_line = line.get("line_status") if line.get("line_status") in AVAILABILITY else None
        lines[ref] = HeldLine(b2b_price=amount, line_status=status_of_line)
    return HeldSet(
        hold_id=_str(body, "hold_id", _ID),
        quote_id=_str(body, "quote_id", _ID),
        status=status,
        expires_at=_datetime(body.get("expires_at"), "expires_at"),
        price_hash=_str(body, "price_hash", _HASH),
        currency=currency,
        rate_per_usd=rate,
        rate_date=_date(fx.get("rate_date"), "fx.rate_date"),
        lines=lines,
    )


@dataclass(frozen=True)
class Event:
    event_id: str
    type: str
    known: bool
    hold_id: str | None = None
    booking_id: str | None = None
    line_ref: str | None = None
    departure_id: str | None = None
    decline_code: str | None = None
    incident_code: str | None = None
    occurred_at: dt.datetime | None = None
    supplier_state: str | None = None
    supplier_due_at: dt.datetime | None = None
    quote_id: str | None = None  # 1.15: line.supplier_status, the Booking quote the state belongs to
    final_status: str | None = None  # 1.18 (AA-1359): hold.final_quote (quote_id = the final quote)


def _quote_id(value: Any) -> str | None:
    """The quote id of a ``line.supplier_status`` event; None when absent or malformed (tolerant: the event is then
    ``supplier_status_incomplete``, not a rejected page)."""
    return value if isinstance(value, str) and _ID.match(value) else None


def _occurred_at(value: Any) -> dt.datetime | None:
    """The event's ``occurred_at``; None when absent or unreadable (tolerant: only the incident flag uses it, and
    falls back to the time the CRM read the event)."""
    try:
        return _datetime(value, "occurred_at")
    except ContractError:
        return None


def event(item: Any) -> Event:
    """One feed item. Raises :class:`ContractError` when it has no usable id or type (recorded as rejected when the id
    is readable, see :func:`event_id`)."""
    body = _obj(item, "event")
    kind = _str(body, "type", _TYPE)
    decline = body.get("decline_code")
    incident = body.get("incident_code")
    supplier_state, supplier_due_at = supplier_request(
        {"state": body.get("supplier_state"), "due_at": body.get("supplier_due_at")}
    )
    return Event(
        event_id=_str(body, "event_id", _ID),
        type=kind,
        known=kind in EVENT_TYPES,
        hold_id=_str(body, "hold_id", _ID, optional=True),
        booking_id=_str(body, "booking_id", _ID, optional=True),
        line_ref=_str(body, "line_ref", _ID, optional=True),
        departure_id=_str(body, "departure_id", _ID, optional=True),
        decline_code=decline if decline in DECLINE_CODES else None,
        incident_code=incident if incident in INCIDENT_CODES else None,
        occurred_at=_occurred_at(body.get("occurred_at")),
        supplier_state=supplier_state,
        supplier_due_at=supplier_due_at,
        quote_id=_quote_id(body.get("quote_id")),
        final_status=body.get("final_status") if body.get("final_status") in FINAL_STATUSES else None,
    )


def event_id(item: Any) -> str | None:
    """The event id of a feed item, or None when it has none the CRM can key on."""
    value = item.get("event_id") if isinstance(item, dict) else None
    return value if isinstance(value, str) and _ID.match(value) else None


def event_page(data: Any) -> tuple[list[Any], str]:
    body = _obj(data, "event page")
    items = body.get("items")
    if not isinstance(items, list):
        raise ContractError("items is not a list")
    cursor = body.get("next_cursor")
    if not isinstance(cursor, str) or not 1 <= len(cursor) <= 200:
        raise ContractError("next_cursor is missing or malformed")
    return items, cursor


def from_price(data: Any, currency: str) -> Decimal | None:
    """The public "from" price per person of a ``PriceParity`` answer in ``currency`` (None when AA has none)."""
    body = _obj(data, "price parity")
    value = body.get("from_price")
    if value is None:
        return None
    amount, cur = money(value, "from_price")
    if cur != currency or amount < 0:
        raise ContractError("from_price is not in the asked currency")
    return amount


@dataclass(frozen=True)
class Component:
    component_id: str
    kind: str
    day_no: int | None


@dataclass(frozen=True)
class PriceOption:
    """1.24 (AA-1447, read by AA-1456): one price AA offers the calling agency for a tour several DMCs run. The ref is
    opaque (never the DMC's identity: the contract's field policy); ``default`` prices a quote line that names none."""

    price_option_ref: str
    default: bool


@dataclass(frozen=True)
class Product:
    source_id: str
    trip_plan_id: str
    sellable: bool
    has_fixed_departures: bool
    components: tuple[Component, ...]
    # 1.24: None = no choice on this tour (or a 1.23 Booking); () = AA offers this agency no price for it right now.
    price_options: tuple[PriceOption, ...] | None = None
    simulated_label: str | None = None  # 1.25 (AA-1471): a price of the tour is simulated


PRICE_OPTIONS_MAX = 50  # technical-constant: the contract's Product.price_options maxItems (booking.b2b.v1 1.24)


def price_options(value: Any) -> tuple[PriceOption, ...] | None:
    """A 1.24 ``Product.price_options``: None when absent or null; else every option must read (a ref that is a contract
    id, a boolean ``default``, no ref twice, at most one default), or :class:`ContractError` (a half-read choice is
    never shown: the agency could pick a price AA does not offer)."""
    if value is None:
        return None
    if not isinstance(value, list) or len(value) > PRICE_OPTIONS_MAX:
        raise ContractError("price_options is not a list of at most 50 options")
    out = []
    for item in value:
        option = _obj(item, "price option")
        if not isinstance(option.get("default"), bool):
            raise ContractError("price option default is not a boolean")
        out.append(PriceOption(_str(option, "price_option_ref", _ID), option["default"]))
    if len({o.price_option_ref for o in out}) != len(out) or sum(o.default for o in out) > 1:
        raise ContractError("price_options repeat a ref or name more than one default")
    return tuple(out)


def products_page(data: Any) -> tuple[list[Product], str | None]:
    body = _obj(data, "product page")
    items = body.get("items")
    if not isinstance(items, list):
        raise ContractError("items is not a list")
    out = []
    for item in items:
        product = _obj(item, "product")
        tour = _obj(product.get("tour"), "tour")
        components = []
        for c in product.get("components") or []:
            if (
                isinstance(c, dict)
                and isinstance(c.get("component_id"), str)
                and _ID.match(c["component_id"])
                and (c.get("kind") in COMPONENT_KINDS)
            ):
                day = c.get("day_no")
                components.append(Component(c["component_id"], c["kind"], day if isinstance(day, int) else None))
        out.append(
            Product(
                source_id=_str(tour, "source_id"),
                trip_plan_id=str(product.get("trip_plan_id") or ""),
                sellable=product.get("sellable") is True and product.get("withdrawn") is not True,
                has_fixed_departures=product.get("has_fixed_departures") is True,
                components=tuple(components),
                price_options=price_options(product.get("price_options")),
                simulated_label=simulated_label.read(product.get("simulated_label")),
            )
        )
    cursor = body.get("next_cursor")
    return out, cursor if isinstance(cursor, str) and cursor else None


@dataclass(frozen=True)
class Departure:
    departure_id: str
    start_date: dt.date
    available: int
    status: str
    auto_confirm: bool


def departures(data: Any) -> list[Departure]:
    body = _obj(data, "departure page")
    out = []
    for item in body.get("items") or []:
        d = _obj(item, "departure")
        available = d.get("available")
        out.append(
            Departure(
                departure_id=_str(d, "departure_id", _ID),
                start_date=_date(d.get("start_date"), "start_date"),
                available=available if isinstance(available, int) and available >= 0 else 0,
                status=_str(d, "status"),
                auto_confirm=d.get("auto_confirm") is True,
            )
        )
    return out


def problem_code(problem: dict[str, Any]) -> str | None:
    code = problem.get("error")
    return code if isinstance(code, str) and _CODE.match(code) else None


# ── AA-957 (C12): POST /bookings/{id}/cancel ────────────────────────────────────────────────────────────────────
CANCEL_REASONS = frozenset({"client_cancelled", "agency_cancelled", "departure_cancelled", "other"})


@dataclass(frozen=True)
class Cancellation:
    """A ``CancellationResult``: the fee Booking charges (in the quote currency), what it refunds the agency, and
    whether the booking is cancelled now (``cancelled_at``; None on a dry run)."""

    booking_id: str
    fee: Decimal
    currency: str
    refundable: Decimal
    fee_pct: str
    days_before_departure: int
    cancelled_at: dt.datetime | None


def cancellation(data: Any) -> Cancellation:
    body = _obj(data, "cancellation")
    fee, currency = money(body.get("fee"), "fee")
    refundable, refund_currency = money(body.get("refundable_b2b_amount"), "refundable_b2b_amount")
    if fee < 0 or refundable < 0 or refund_currency != currency:
        raise ContractError("fee / refundable_b2b_amount are not one non-negative currency")
    basis = _obj(body.get("fee_basis"), "fee_basis")
    pct = _str(basis, "fee_pct", re.compile(r"^\d+(\.\d{1,2})?$"))
    days = basis.get("days_before_departure")
    if not isinstance(days, int) or isinstance(days, bool):
        raise ContractError("fee_basis.days_before_departure is not an integer")
    raw_at = body.get("cancelled_at")
    return Cancellation(
        booking_id=_str(body, "booking_id", _ID),
        fee=fee,
        currency=currency,
        refundable=refundable,
        fee_pct=pct,
        days_before_departure=days,
        cancelled_at=None if raw_at is None else _datetime(raw_at, "cancelled_at"),
    )


# ── AA-1030 (contract 1.4): GET /tariff ─────────────────────────────────────────────────────────────────────────
_DISCOUNT = re.compile(r"^\d+(\.\d{1,4})?$")
_ISO_DAY = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_TIER = re.compile(r"^[a-z][a-z0-9_]{1,31}$")  # booking.partner_tiers.code
_SOURCE_ID = re.compile(r"^.{1,128}$")
TARIFF_BASES = frozenset({"per_person_band_min_twin_share"})
MAX_TARIFF_TEXT = 500


def _count(data: dict[str, Any], key: str, minimum: int = 1) -> int:
    value = data.get(key)
    if not isinstance(value, int) or isinstance(value, bool) or value < minimum:
        raise ContractError(f"{key} is missing or malformed")
    return value


def _count_or_none(data: dict[str, Any], key: str, minimum: int = 1) -> int | None:
    return None if data.get(key) is None else _count(data, key, minimum)


def _text(data: dict[str, Any], key: str) -> str | None:
    """An optional display text (title, country, season): None, or a string of at most 500 characters."""
    value = data.get(key)
    if value is None:
        return None
    if not isinstance(value, str) or len(value) > MAX_TARIFF_TEXT:
        raise ContractError(f"{key} is malformed")
    return value


def _day(value: Any, name: str) -> dt.date:
    if not isinstance(value, str) or not _ISO_DAY.match(value):
        raise ContractError(f"{name} is not a date")
    return _date(value, name)


@dataclass(frozen=True)
class TariffItem:
    """One window x pax band of a tour (``TariffItem``): every departure date from ``valid_from`` to ``valid_to``
    prices the same. ``price`` is the whole line for ``priced_for_pax`` travellers, in the tariff currency."""

    source_id: str
    title: str | None
    country: str | None
    duration_days: int | None
    season: str | None
    valid_from: dt.date
    valid_to: dt.date
    pax_min: int
    pax_max: int | None
    priced_for_pax: int
    priced_for_date: dt.date
    price: Decimal
    price_per_person: Decimal
    agency_discount_pct: Decimal
    rrp_per_person: Decimal | None
    rrp_currency: str | None
    # 1.7 (AA-1075): sell prices by age band and room, in the tariff currency (None = Booking did not price it).
    child_price_per_person: Decimal | None = None
    infant_price: Decimal | None = None
    single_supplement_per_person: Decimal | None = None
    # 1.12 (AA-1188): available | on_request (a band that reaches AA's group size); True when a departure inside the
    # row's dates carries a price adjustment. A 1.11 answer has neither: available, False.
    availability: str = "available"
    departure_adjusted: bool = False
    includes: Any = None  # 1.16 (AA-1369): the raw block, read tolerantly by app.booking.tariff_includes (display)
    # 1.24 (AA-1456): the price option of the row (one row set per option this agency is offered); None otherwise.
    price_option_ref: str | None = None
    simulated_label: str | None = None  # 1.25 (AA-1471)


@dataclass(frozen=True)
class Tariff:
    currency: str
    priced_on: dt.date
    basis: str
    tier_code: str
    rate_per_usd: Decimal
    rate_date: dt.date
    truncated: bool
    items: tuple[TariffItem, ...]
    # 1.12 (AA-1188): the group size quoted on request (None from 1.14, AA-1356), early-booking days, the tours with a
    # priced row and the tours AA serves (None when absent: a 1.11 Booking, or a one-tour read for catalog_tours).
    group_on_request_min_pax: int | None = None
    early_booking_days: int | None = None
    tours_priced: int | None = None
    catalog_tours: int | None = None


TARIFF_AVAILABILITY = frozenset({"available", "on_request"})


def _price_or_none(item: dict[str, Any], key: str, currency: str) -> Decimal | None:
    """A 1.7 sell price of a tariff row: None when absent or null, else a non-negative amount in the tariff currency."""
    if item.get(key) is None:
        return None
    amount, cur = money(item.get(key), key)
    if cur != currency or amount < 0:
        raise ContractError(f"{key} is not a non-negative amount in the tariff currency")
    return amount


def _tariff_item(value: Any, currency: str) -> TariffItem:
    item = _obj(value, "tariff item")
    tour = _obj(item.get("tour"), "tour")
    price, price_currency = money(item.get("price"), "price")
    per_person, per_person_currency = money(item.get("price_per_person"), "price_per_person")
    if price_currency != currency or per_person_currency != currency or price < 0 or per_person < 0:
        raise ContractError("price / price_per_person are not in the tariff currency")
    rrp_amount: Decimal | None = None
    rrp_currency: str | None = None
    if item.get("rrp_per_person") is not None:  # AA's public price (price.from.v1): its own currency, may differ
        rrp_amount, rrp_currency = money(item.get("rrp_per_person"), "rrp_per_person")
        if rrp_amount < 0:
            raise ContractError("rrp_per_person is negative")
    pax_min = _count(item, "pax_min")
    pax_max = _count_or_none(item, "pax_max")
    if pax_max is not None and pax_max < pax_min:
        raise ContractError("pax_max is below pax_min")
    valid_from = _day(item.get("valid_from"), "valid_from")
    valid_to = _day(item.get("valid_to"), "valid_to")
    if valid_to < valid_from:
        raise ContractError("valid_to is before valid_from")
    discount = _decimal(item.get("agency_discount_pct"), _DISCOUNT, "agency_discount_pct")
    if discount >= 1:
        raise ContractError("agency_discount_pct is not a fraction below 1")
    return TariffItem(
        source_id=_str(tour, "source_id", _SOURCE_ID),
        title=_text(item, "title"),
        country=_text(item, "country"),
        duration_days=_count_or_none(item, "duration_days", minimum=0),
        season=_text(item, "season"),
        valid_from=valid_from,
        valid_to=valid_to,
        pax_min=pax_min,
        pax_max=pax_max,
        priced_for_pax=_count(item, "priced_for_pax"),
        priced_for_date=_day(item.get("priced_for_date"), "priced_for_date"),
        price=price,
        price_per_person=per_person,
        agency_discount_pct=discount,
        rrp_per_person=rrp_amount,
        rrp_currency=rrp_currency,
        child_price_per_person=_price_or_none(item, "child_price_per_person", currency),
        infant_price=_price_or_none(item, "infant_price", currency),
        single_supplement_per_person=_price_or_none(item, "single_supplement_per_person", currency),
        availability=_availability(item),
        departure_adjusted=_flag(item, "departure_adjusted"),
        includes=item.get("includes"),
        price_option_ref=_str(item, "price_option_ref", _ID, optional=True),
        simulated_label=simulated_label.read(item.get("simulated_label")),
    )


def _availability(item: dict[str, Any]) -> str:
    value = item.get("availability", "available")
    if value not in TARIFF_AVAILABILITY:
        raise ContractError("availability is unknown")
    return value


def _flag(item: dict[str, Any], key: str) -> bool:
    value = item.get(key, False)
    if not isinstance(value, bool):
        raise ContractError(f"{key} is not a boolean")
    return value


def tariff(data: Any, currency: str | None = None) -> Tariff:
    """A 1.4 ``Tariff`` answer (the calling agency's own price per tour, season and pax band). Every row must read:
    a half-read tariff is never shown (the route answers 503, as a quote that breaks the contract). ``currency``: the
    one asked for; an answer in another currency is a :class:`ContractError`."""
    body = _obj(data, "tariff")
    tariff_currency = _str(body, "currency", _CURRENCY)
    if currency is not None and tariff_currency != currency:
        raise ContractError("the tariff is not in the asked currency")
    basis = _str(body, "basis")
    if basis not in TARIFF_BASES:
        raise ContractError("basis is unknown")
    tier = _str(body, "tier_code", _TIER)
    fx = _obj(body.get("fx"), "fx")
    rate = _decimal(fx.get("rate_per_usd"), _RATE, "fx.rate_per_usd")
    if rate <= 0:
        raise ContractError("fx.rate_per_usd is not positive")
    truncated = body.get("truncated")
    if not isinstance(truncated, bool):
        raise ContractError("truncated is not a boolean")
    items = body.get("items")
    if not isinstance(items, list):
        raise ContractError("items is not a list")
    return Tariff(
        currency=tariff_currency,
        priced_on=_day(body.get("priced_on"), "priced_on"),
        basis=basis,
        tier_code=tier,
        rate_per_usd=rate,
        rate_date=_date(fx.get("rate_date"), "fx.rate_date"),
        truncated=truncated,
        items=tuple(_tariff_item(x, tariff_currency) for x in items),
        group_on_request_min_pax=_count_or_none(body, "group_on_request_min_pax"),
        early_booking_days=_count_or_none(body, "early_booking_days", minimum=0),
        tours_priced=_count_or_none(body, "tours_priced", minimum=0),
        catalog_tours=_count_or_none(body, "catalog_tours", minimum=0),
    )


# ── S270 (AA-1029 / AA-1030 follow-up): GET /fx-rates (contract 1.0) ───────────────────────────────────────────────
@dataclass(frozen=True)
class FxRates:
    """The FX rates Booking has approved and in force on ``on`` (``FxRates``): the currencies that have one (USD, the
    base, is never listed)."""

    on: dt.date
    currencies: frozenset[str]


def fx_rates(data: Any, on: dt.date) -> FxRates:
    """A ``FxRates`` answer for the day asked (``on``). Only what the CRM uses is checked: the day, the base currency
    and each rate's currency and positive ``rate_per_usd``; ``as_of`` and ``source`` are not read."""
    body = _obj(data, "fx rates")
    if _day(body.get("date"), "date") != on:
        raise ContractError("the rates are not for the asked day")
    if body.get("base_currency") != "USD":
        raise ContractError("base_currency is not USD")
    rates = body.get("rates")
    if not isinstance(rates, list):
        raise ContractError("rates is not a list")
    currencies: set[str] = set()
    for value in rates:
        rate = _obj(value, "rate")
        if _decimal(rate.get("rate_per_usd"), _RATE, "rate_per_usd") <= 0:
            raise ContractError("rate_per_usd is not positive")
        currencies.add(_str(rate, "currency", _CURRENCY))
    return FxRates(on=on, currencies=frozenset(currencies - {"USD"}))
