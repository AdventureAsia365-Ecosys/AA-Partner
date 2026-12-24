"""The builder AA drawer's quote preview (AA-1332, S300 UI audit T6 "quote to Add AA item"): the figures an agent reads
before "Add AA item" (agency net, AA's RRP, the suggested selling price and its margin), from the same plan and live
Booking quote as the add (:func:`app.proposals.builder.aa_plan`, :func:`app.proposals.aa_options.quote`), with
nothing written: read without the row lock and without the version's ``seq``.

The suggestion is the one :func:`app.proposals.builder.add_aa_option` stores when no sell is sent (the agency markup on
the B2B price, else AA's RRP x party, then the agency's price rules and its rounding), so the figure shown is the
figure an add stores. Net, margin and the suggestion are built only for a role that sees margin (owner, agent): the
assistant adds without a sell, and the margin serializer strips ``net_*`` / ``margin_*`` keys anyway.
"""

from __future__ import annotations

import datetime as dt
import uuid
from typing import Any

from app.margin import sees_margin
from app.proposals import builder, rules
from app.tenancy import TenantContext


async def plan(
    ctx: TenantContext, proposal_id: uuid.UUID, block_id: uuid.UUID, body: dict[str, Any]
) -> tuple[dict[str, Any], dict[str, Any]]:
    """What to quote (the add's checks: a served tour, a dated day, a hotel room's nights, the block not full) and what
    the suggestion needs (:func:`app.proposals.builder._retail_ctx`). Inside the transaction; Booking is asked after."""
    out = await builder.aa_plan(ctx, proposal_id, None, block_id, body)
    row = await builder._lock(ctx, proposal_id, None, lock=False)
    return out, await builder._retail_ctx(ctx, {"options": [{"source": "aa"}]}, row)


def figures(plan: dict[str, Any], rctx: dict[str, Any], quote: Any, *, role: str | None) -> dict[str, Any]:
    """The preview answer. ``priced`` False = AA has no agency price for the item (an add still works; an owner or agent
    prices it before Publish). ``rrp_*`` = AA's "from" price per traveller and for the party (a whole tour only).
    ``availability`` in the builder's words (``instant`` / ``on_request`` / ``sold_out``), as the add stores it."""
    amount = builder._amount
    net = rules.money(quote.b2b_price) if quote.b2b_price is not None else None
    rrp = rules.money(quote.from_price) if quote.from_price is not None else None
    party = int(plan["party"])
    out: dict[str, Any] = {
        "currency": plan["currency"],
        "party": party,
        "availability": builder.AVAILABILITY_FROM_QUOTE.get(quote.availability, quote.availability),
        "valid_until": quote.valid_until.isoformat(),
        "priced": net is not None,
        "rrp_per_person": amount(rrp),
        "rrp_amount": amount(rrp * party) if rrp is not None and party >= 1 else None,
        "suggested_sell": None,
        "suggested_basis": None,
        "warnings": list(quote.warnings),
        "simulated_label": quote.simulated_label,
    }
    if not sees_margin(role):
        return out
    option = {
        "source": "aa", "aa_component_kind": plan["component_kind"], "aa_tour_source_id": plan["tour_source_id"],
        "net_amount": net, "aa_from_price": rrp,
    }  # fmt: skip
    date = dt.date.fromisoformat(plan["service_date"]) if plan.get("service_date") else None
    suggested = builder._suggestion(option, party=party, rctx=rctx, service_date=date) if net is not None else None
    out["net_amount"] = amount(net)
    out["margin_amount"] = None
    if suggested is not None and net is not None:
        out["suggested_sell"], out["suggested_basis"] = amount(suggested[0]), suggested[1]
        out["margin_amount"] = amount(suggested[0] - net)
    return out
