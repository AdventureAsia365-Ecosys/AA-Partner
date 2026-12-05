"""1.18 (AA-1359) parts of a ``booking.b2b.v1`` hold answer: the quote a hold holds (1.2, :class:`HoldQuote`) and its
final quote (:class:`FinalQuote`), both read tolerantly (None when absent or unreadable). Split out of
:mod:`app.booking.contract` (file size limit); it uses that module's readers at call time.
"""

from __future__ import annotations

import datetime as dt
import re
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any

from app.booking import contract


@dataclass(frozen=True)
class FinalQuote:
    """1.18 (AA-1359): the hold's quote priced again from its suppliers' confirmed nets (``Hold.final_quote``),
    applied at once whichever way the price moved (business owner decision D4b = C)."""

    status: str
    price_hash: str
    currency: str
    total: Decimal
    provisional_total: Decimal
    line_prices: dict[str, Decimal] = field(default_factory=dict)
    quote_id: str | None = None
    direction: str | None = None  # lower | higher | unchanged (None when absent or unknown)
    provisional_line_prices: dict[str, Decimal] = field(default_factory=dict)
    # The legal guard (Booking bk-083, Pricing > Policy final_quote_free_cancel_increase_pct): the total the agency
    # held at, the rise over it after the hold (%), the policy value it was judged with, and the agency's right to
    # cancel at no charge (True only when Booking says so; an older answer without it reads False).
    held_total: Decimal | None = None
    increase_pct: Decimal | None = None
    free_cancel_above_pct: Decimal | None = None
    free_cancel: bool = False


@dataclass(frozen=True)
class HoldQuote:
    """1.2 (AA-952): the quote a hold holds now (its hash and each line's ``b2b_price`` with the FX lock); after a
    final quote applied or was accepted (1.18) it is the final quote."""

    quote_id: str
    price_hash: str
    currency: str
    rate_per_usd: Decimal
    rate_date: dt.date
    line_prices: dict[str, Decimal] = field(default_factory=dict)


DIRECTIONS = frozenset({"lower", "higher", "unchanged"})
_PCT = re.compile(r"^-?\d{1,9}(\.\d{1,4})?$")


def _pct(value: Any) -> Decimal | None:
    """A percentage of the hold answer read tolerantly (None when absent or not a plain number)."""
    return Decimal(value) if isinstance(value, str) and _PCT.match(value) else None


def _held(value: Any, currency: str) -> Decimal | None:
    try:
        amount, held_currency = contract.money(value, "held_total")
    except contract.ContractError:
        return None
    return amount if held_currency == currency else None


def _line_prices(lines: Any, currency: str, key: str = "b2b_price") -> dict[str, Decimal]:
    out: dict[str, Decimal] = {}
    for line in lines if isinstance(lines, list) else []:
        if not isinstance(line, dict) or not isinstance(line.get("line_ref"), str) or line.get(key) is None:
            continue
        amount, line_currency = contract.money(line.get(key), key)
        if line_currency == currency and amount >= 0:
            out[line["line_ref"]] = amount
    return out


def hold_quote(body: dict[str, Any]) -> HoldQuote | None:
    """The quote a hold answer holds (1.2), or None when the answer does not carry it readably."""
    try:
        currency = contract._str(body, "currency", contract._CURRENCY)
        fx = contract._obj(body.get("fx"), "fx")
        rate = contract._decimal(fx.get("rate_per_usd"), contract._RATE, "fx.rate_per_usd")
        if rate <= 0:
            return None
        return HoldQuote(
            quote_id=contract._str(body, "quote_id", contract._ID),
            price_hash=contract._str(body, "price_hash", contract._HASH),
            currency=currency,
            rate_per_usd=rate,
            rate_date=contract._date(fx.get("rate_date"), "fx.rate_date"),
            line_prices=_line_prices(body.get("lines"), currency),
        )
    except contract.ContractError:
        return None


def final_quote(value: Any) -> FinalQuote | None:
    """A 1.18 ``FinalQuote`` read tolerantly: None when absent, of an unknown status or unreadable."""
    if not isinstance(value, dict) or value.get("status") not in contract.FINAL_STATUSES:
        return None
    try:
        total, currency = contract.money(value.get("total_b2b_price"), "total_b2b_price")
        provisional, provisional_currency = contract.money(value.get("provisional_total"), "provisional_total")
        if provisional_currency != currency:
            return None
        direction = value.get("direction")
        return FinalQuote(
            status=value["status"],
            price_hash=contract._str(value, "price_hash", contract._HASH),
            currency=currency,
            total=total,
            provisional_total=provisional,
            line_prices=_line_prices(value.get("lines"), currency),
            quote_id=contract._str(value, "quote_id", contract._ID, optional=True),
            direction=direction if direction in DIRECTIONS else None,
            provisional_line_prices=_line_prices(value.get("lines"), currency, "provisional_b2b_price"),
            held_total=_held(value.get("held_total"), currency) if value.get("held_total") is not None else None,
            increase_pct=_pct(value.get("increase_pct")),
            free_cancel_above_pct=_pct(value.get("free_cancel_above_pct")),
            free_cancel=value.get("free_cancel") is True,
        )
    except contract.ContractError:
        return None
