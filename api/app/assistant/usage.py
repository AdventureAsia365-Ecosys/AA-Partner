"""The platform month cap of the assistant (AA-704, design section 6): held before a call is paid, under a row lock.

``crm.assistant_usage_monthly`` keeps one row per UTC month over every agency: the spend, and what the calls running now
have reserved. :func:`reserve` adds the reserve only while spend + reserved + this reserve stay within
``crm.assistant.month_cap_usd``, in one UPDATE, so calls at the same time queue on the row and cannot pass the cap
together. :func:`settle` gives the reserve back and adds the real cost.

A process that dies between the two leaves its reserve behind: it is dropped at the next reserve once no call has
reserved for :data:`STALE_MINUTES`.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

from app import platform_settings as ps
from app.tenancy import TenantContext

STALE_MINUTES = 10  # technical-constant: longer than any call can run (route deadline 20 s, long slot)

MONTH_SQL = """
INSERT INTO crm.assistant_usage_monthly (month)
VALUES (date_trunc('month', now() AT TIME ZONE 'UTC')::date) ON CONFLICT (month) DO NOTHING
"""
RESERVE_SQL = f"""
UPDATE crm.assistant_usage_monthly
   SET reserved_usd = CASE WHEN reserved_at < clock_timestamp() - interval '{STALE_MINUTES} minutes' THEN 0
                           ELSE reserved_usd END + $1,
       reserved_at = clock_timestamp(), turns = turns + $3, updated_at = now()
 WHERE month = date_trunc('month', now() AT TIME ZONE 'UTC')::date
   AND cost_usd + CASE WHEN reserved_at < clock_timestamp() - interval '{STALE_MINUTES} minutes' THEN 0
                       ELSE reserved_usd END + $1 <= $2
RETURNING month
"""  # noqa: S608 — a constant of ours
SETTLE_SQL = """
UPDATE crm.assistant_usage_monthly
   SET reserved_usd = greatest(0, reserved_usd - $2), cost_usd = cost_usd + $3, updated_at = now()
 WHERE month = $1
"""
# Both calls of a turn and their personal data filter rows carry the turn id (app.llm.gateway.CallMeta).
TURN_COST_SQL = "SELECT coalesce(sum(cost_usd_est), 0) FROM crm.llm_call WHERE job_id = $1"


@dataclass(frozen=True)
class Reservation:
    month: Any
    amount: Decimal


async def reserve(ctx: TenantContext, *, new_turn: bool) -> Reservation | None:
    """Hold the reserve of one call; None when the month cap would be passed (nothing is held)."""
    amount = ps.decimal(ps.ASSISTANT_TURN_RESERVE)
    await ctx.conn.execute(MONTH_SQL)
    month = await ctx.conn.fetchval(RESERVE_SQL, amount, ps.decimal(ps.ASSISTANT_MONTH_CAP), 1 if new_turn else 0)
    return None if month is None else Reservation(month, amount)


async def settle(ctx: TenantContext, held: Reservation, cost: Decimal) -> None:
    await ctx.conn.execute(SETTLE_SQL, held.month, held.amount, cost)


async def turn_cost(ctx: TenantContext, turn_id: uuid.UUID) -> Decimal:
    return Decimal(await ctx.conn.fetchval(TURN_COST_SQL, turn_id))
