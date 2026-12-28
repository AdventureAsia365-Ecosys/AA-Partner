"""What the trips on the pipeline board are worth (AA-1331): the USD amounts of the cards and of the open stages.

A trip's value is the client price of its live USD proposal: the accepted one, else the sent one, else the published
one (``accepted_total_amount`` when the client chose options, else ``total_amount``). A draft, a proposal in another
currency (nothing is converted) and a trashed proposal never count; a trip without one has no value and is counted in
``value_missing`` instead. Totals are money data: only a role holding ``Action.VIEW_MARGIN`` (owner, agent) gets the
fields, for the others no query runs and the keys are absent.
"""

from __future__ import annotations

import uuid
from decimal import Decimal
from typing import Any

from app.catalog.currencies import BASE
from app.margin import sees_margin
from app.tenancy import TenantContext

# The first live USD proposal of the trip ``t`` (at most one per status: proposal_one_*_uq).
_LIVE_JOIN = f"""
  LEFT JOIN LATERAL (
      SELECT coalesce(p.accepted_total_amount, p.total_amount) AS value_usd FROM crm.proposal p
       WHERE p.trip_id = t.trip_id AND p.status IN ('accepted', 'sent', 'published') AND p.currency = '{BASE}'
         AND p.deleted_at IS NULL
       ORDER BY array_position(ARRAY['accepted', 'sent', 'published'], p.status) LIMIT 1
  ) live ON true
"""  # noqa: S608 (a constant of the code)
CARD_VALUES_SQL = f"""
SELECT t.trip_id, live.value_usd FROM crm.trip t {_LIVE_JOIN}
 WHERE t.trip_id = ANY($1::uuid[]) AND t.deleted_at IS NULL
"""  # noqa: S608 (constants of this module)
# The same trips as the board's stage counts (app.pipeline STAGE_COUNTS_SQL), not only the cards it loads.
STAGE_VALUES_SQL = f"""
SELECT t.stage, coalesce(sum(live.value_usd), 0) AS value_usd,
       count(*) FILTER (WHERE live.value_usd IS NULL)::int AS value_missing
  FROM crm.trip t {_LIVE_JOIN}
 WHERE t.deleted_at IS NULL AND t.stage = ANY($1::text[]) AND ($2::text IS NULL OR t.waiting_on = $2)
   AND ($3::uuid IS NULL OR t.owner_member_id = $3)
 GROUP BY t.stage
"""  # noqa: S608 (constants of this module)


def _money(value: Decimal | None) -> str | None:
    return f"{value:.2f}" if value is not None else None


async def add_values(ctx: TenantContext, view: dict[str, Any], owner: uuid.UUID | None) -> None:
    """Put ``value_usd`` on the open cards, ``value_usd`` and ``value_missing`` on the open stages of a board answer.

    With an issue filter a stage sums the cards that are left, as its count does."""
    if not sees_margin(ctx.member_role):
        return
    ids = [uuid.UUID(c["trip_id"]) for s in view["stages"] for c in s["cards"]]
    rows = await ctx.conn.fetch(CARD_VALUES_SQL, ids) if ids else []
    values: dict[str, Decimal | None] = {str(r["trip_id"]): r["value_usd"] for r in rows}
    for s in view["stages"]:
        for c in s["cards"]:
            c["value_usd"] = _money(values.get(c["trip_id"]))
    if view["filter"]["issue"]:
        totals = {s["stage"]: _sum_cards([values.get(c["trip_id"]) for c in s["cards"]]) for s in view["stages"]}
    else:
        stages = [s["stage"] for s in view["stages"]]
        found = await ctx.conn.fetch(STAGE_VALUES_SQL, stages, view["filter"]["waiting_on"], owner)
        totals = {r["stage"]: (r["value_usd"], r["value_missing"]) for r in found}
    for s in view["stages"]:
        total, missing = totals.get(s["stage"], (Decimal(0), 0))
        s["value_usd"], s["value_missing"] = _money(total), missing


def _sum_cards(values: list[Decimal | None]) -> tuple[Decimal, int]:
    known = [v for v in values if v is not None]
    return sum(known, Decimal(0)), len(values) - len(known)
