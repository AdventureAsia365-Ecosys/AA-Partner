"""1.18 (AA-1359) parts of a ``booking.b2b.v1`` hold answer: the quote a hold holds (1.2, :class:`HoldQuote`) and its
final quote (:class:`FinalQuote`), both read tolerantly (None when absent or unreadable). Split out of
:mod:`app.booking.contract` (file size limit); it uses that module's readers at call time.
"""

from __future__ import annotations

import datetime as dt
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
    # 1.19 (S305, tech lead): no free-cancel right; the CRM reads neither the 1.18 free_cancel fields (deprecated,
    # never sent) nor stage / held_total / increase_pct (the notice shows the first quote and the new price).
    # 1.20 (AA-1355, ADR 0024 7c / 12): until when AA keeps the agency's hold at this price (None: absent, unreadable
    # or a final quote made before 1.20).
    hold_kept_until: dt.datetime | None = None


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
            hold_kept_until=_kept(value.get("hold_kept_until")),
        )
    except contract.ContractError:
        return None


def _kept(value: Any) -> dt.datetime | None:
    """1.20 ``FinalQuote.hold_kept_until``, tolerant: an absent or unreadable time reads as unknown, never a failure."""
    if value is None:
        return None
    try:
        return contract._datetime(value, "hold_kept_until")
    except contract.ContractError:
        return None
