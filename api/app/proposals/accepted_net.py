"""The AA net of an accepted builder version, as it is now (AA-1355).

A version keeps the AA price it was priced with (``crm.option.net_amount``). After the client accepted, the AA lines of
the trip carry AA's price: the held quote first, then AA's final price once the supplier answered
(:mod:`app.booking.final_quote` writes it as the line's cost). An AA line has the id of its option, so the builder
header of an accepted version reads the cost of those lines for its net and margin. Nothing is written: the version, its
price hash, the client's price and the client's page stay as accepted.

Margin data: call it only for a role that sees margins (the database returns no money row to anyone else).
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any

from app.proposals import rules
from app.tenancy import AnyContext

OPEN_FOR_PICKS = ("published", "sent")
ACCEPTED = "accepted"
# A cancelled line keeps its last price: the header shows what AA asked, not whether the line still runs.
LINE_COST_SQL = """
SELECT l.booking_line_id, m.amount
  FROM crm.booking_line l
  JOIN crm.v_booking_line_money_current m ON m.booking_line_id = l.booking_line_id AND m.kind = 'cost'
 WHERE l.trip_id = $1 AND l.supplier_kind = 'aa' AND l.deleted_at IS NULL AND l.booking_line_id = ANY($2::uuid[])
   AND m.currency = $3
"""


def effective_picks(s: Mapping[str, Any], picks: Mapping[str, str]) -> dict[str, str]:
    """The client's picks as the accept counted them: a pick that sold out falls back to the block's default."""
    live = {str(o["option_id"]) for o in s["options"] if o["availability"] != "sold_out"}
    return {block: option for block, option in picks.items() if option in live}


async def line_costs(ctx: AnyContext, row: Any, s: Mapping[str, Any], choice: Mapping[str, str]) -> dict[str, Decimal]:
    """option id -> the current cost of its AA line, in the version's currency, for the AA items of the choice."""
    chosen = set(choice.values())
    ids = [o["option_id"] for o in s["options"] if o["source"] == "aa" and str(o["option_id"]) in chosen]
    if not ids:
        return {}
    rows = await ctx.conn.fetch(LINE_COST_SQL, row["trip_id"], ids, row["currency"])
    return {str(r["booking_line_id"]): Decimal(r["amount"]) for r in rows}


def with_costs(s: dict[str, Any], costs: Mapping[str, Decimal]) -> dict[str, Any]:
    """The structure with the AA lines' costs as the net of their options (a copy; sells untouched)."""
    if not costs:
        return s
    options = [
        {**o, "net_amount": costs[str(o["option_id"])]} if str(o["option_id"]) in costs else o for o in s["options"]
    ]
    return {**s, "options": options}


def change(s: Mapping[str, Any], costs: Mapping[str, Decimal]) -> tuple[Decimal, Decimal] | None:
    """(AA's price in the version, AA's price now) over the charged AA items that have a line; None when it did not
    change or a price of the version is not known."""
    old = new = Decimal(0)
    for o in s["options"]:
        cost = costs.get(str(o["option_id"]))
        if cost is None or o.get("pay_on_arrival"):
            continue
        if o["net_amount"] is None:
            return None
        old += Decimal(o["net_amount"])
        new += cost
    return None if rules.money(old) == rules.money(new) else (rules.money(old), rules.money(new))


@dataclass(frozen=True)
class Priced:
    """What the builder header sums: the structure (an accepted version: with the AA lines' costs), the picks that
    count, and ``aa_net_sent`` / ``aa_net_now`` when AA's price changed after the version was sent."""

    structure: dict[str, Any]
    picks: dict[str, str] | None
    aa_net: dict[str, str] = field(default_factory=dict)


async def priced(
    ctx: AnyContext, row: Any, s: dict[str, Any], defaults: Mapping[str, str | None], picks: dict[str, str], *,
    sees_margin: bool,
) -> Priced:  # fmt: skip
    """The version as its header shows it: only an accepted one follows the trip's AA lines."""
    if row["status"] != ACCEPTED:
        return Priced(s, picks if row["status"] in OPEN_FOR_PICKS else None)
    kept = effective_picks(s, picks)
    costs = await line_costs(ctx, row, s, rules.chosen(defaults, kept)) if sees_margin else {}
    moved = change(s, costs)
    aa_net = {} if moved is None else {"aa_net_sent": str(moved[0]), "aa_net_now": str(moved[1])}
    return Priced(with_costs(s, costs), kept, aa_net)
