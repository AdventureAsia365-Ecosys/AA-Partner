"""Platform reads for ``/crm/ops/v1`` (crm.ops.v1): the LLM usage rollup (``crm.llm_usage_daily``, crm-005), and for
the staff console the assistant's month (``crm.assistant_usage_monthly``, crm-111).

Platform tables (no tenant column, no personal data, summed over every agency), so they are read on a pool connection
outside any tenant context; listed in the DB lint's platform modules.
"""

from __future__ import annotations

from datetime import date
from typing import Any

import asyncpg

MAX_DAYS = 92

USAGE_SQL = """
SELECT day, stage, model, calls, failed_calls, input_tokens, output_tokens, cost_usd
  FROM crm.llm_usage_daily WHERE day >= $1 AND day <= $2 ORDER BY day, stage, model
"""


async def llm_usage(pool: asyncpg.Pool, start: date, end: date) -> list[dict[str, Any]]:
    async with pool.acquire() as conn:
        rows = await conn.fetch(USAGE_SQL, start, end)
    return [
        {
            "day": r["day"].isoformat(),
            "stage": r["stage"],
            "model": r["model"],
            "calls": r["calls"],
            "failed_calls": r["failed_calls"],
            "input_tokens": int(r["input_tokens"]),
            "output_tokens": int(r["output_tokens"]),
            "cost_usd": f"{r['cost_usd']:.6f}",
        }
        for r in rows
    ]


ASSISTANT_MONTH_SQL = "SELECT turns, cost_usd, reserved_usd FROM crm.assistant_usage_monthly WHERE month = $1"


async def assistant_month(pool: asyncpg.Pool, month: date) -> dict[str, Any]:
    """AA-704: the assistant's questions and spend of one UTC month over every agency; zero without a row."""
    async with pool.acquire() as conn:
        row = await conn.fetchrow(ASSISTANT_MONTH_SQL, month)
    turns, cost, reserved = (row["turns"], row["cost_usd"], row["reserved_usd"]) if row is not None else (0, 0, 0)
    return {"questions": int(turns), "cost_usd": f"{cost:.6f}", "reserved_usd": f"{reserved:.6f}"}
