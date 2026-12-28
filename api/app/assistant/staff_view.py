"""How much the agency assistant is used and what it costs, for AA operations staff (AA-704 slice 3, root ADR 0026).

``GET /crm/staff/v1/assistant/usage`` (group ``crm-ops``): one UTC month, per agency, or per agency and day. How many
questions, how they ended, their cost; the platform's month spend against its cap; the last run of the purge.

Counts, codes and money only. The two texts are not selected (they are sealed anyway), and neither is the member, the
page, the trip or the topic. One agency at a time through :func:`app.tenancy.ops_tx`, with one ``assistant_usage_list``
audit event in each agency listed, so its owner sees that AA looked.

Two sources, which may differ: the agency rows count the questions still stored (the purge and an erase take some away),
the month's total is the running sum the cap is checked against (``crm.assistant_usage_monthly``), which nothing lowers.
"""

from __future__ import annotations

import datetime as dt
from collections import Counter
from decimal import Decimal
from typing import Any, Literal

import asyncpg

from app import platform_settings as ps
from app.assistant.service import TABLE
from app.audit_export import registry
from app.auth.route_guard import Caller
from app.errors import Forbidden, NotFound
from app.jobs import queue
from app.jobs.kinds import ASSISTANT_PURGE
from app.llm.usage import assistant_month
from app.tenancy import OpsContext, ops_tx

By = Literal["month", "day"]
COUNTS = ("questions", "answered", "refused", "capped", "not_found", "failed", "unfinished")
PURGE_COUNTS = ("due_count", "held_count", "deleted_count", "failed_count")

AGENCY_NAME_SQL = "SELECT display_name FROM crm.tenant WHERE tenant_id = $1"
USAGE_SQL = """
SELECT (created_at AT TIME ZONE 'UTC')::date AS day,
       count(*) AS questions,
       count(*) FILTER (WHERE outcome = 'answered') AS answered,
       count(*) FILTER (WHERE outcome = 'refused') AS refused,
       count(*) FILTER (WHERE outcome = 'capped') AS capped,
       count(*) FILTER (WHERE outcome = 'no_answer') AS not_found,
       count(*) FILTER (WHERE outcome = 'error') AS failed,
       count(*) FILTER (WHERE outcome IS NULL) AS unfinished,
       sum(cost_usd) AS cost_usd
  FROM crm.assistant_turn
 WHERE created_at >= $1 AND created_at < $2
 GROUP BY 1 ORDER BY 1
"""


def month_of(value: str | None, now: dt.datetime | None = None) -> dt.date:
    """``YYYY-MM`` -> its first day; None = the current UTC month."""
    if value is None:
        return (now or dt.datetime.now(dt.UTC)).date().replace(day=1)
    return dt.date.fromisoformat(f"{value}-01")


def next_month(month: dt.date) -> dt.date:
    return dt.date(month.year + month.month // 12, month.month % 12 + 1, 1)


async def usage(pool: asyncpg.Pool, caller: Caller, *, month: dt.date, by: By) -> dict[str, Any]:
    items: list[dict[str, Any]] = []
    for agency in await registry.agencies(pool):
        try:
            async with ops_tx(pool, caller, agency.tenant_id) as ctx:
                items.extend(await _agency(ctx, month, by))
        except (NotFound, Forbidden):
            continue  # offboarding or gone; the Dev-only E2E staff identity on a non-synthetic agency
    items.sort(key=lambda i: (i["day"] or "", (i["agency_name"] or "").casefold(), i["tenant_id"]))
    current = month == month_of(None)
    return {
        "month": month.isoformat()[:7],
        "by": by,
        "items": items,
        # The cap of a past month is not kept: today's value would be a guess.
        "total": {
            **await assistant_month(pool, month),
            "cap_usd": str(ps.decimal(ps.ASSISTANT_MONTH_CAP)) if current else None,
        },
        "retention_days": int(ps.get(ps.ASSISTANT_RETENTION_DAYS)),
        "purge": await _purge(pool),
    }


async def _agency(ctx: OpsContext, month: dt.date, by: By) -> list[dict[str, Any]]:
    start, end = (dt.datetime.combine(d, dt.time(), tzinfo=dt.UTC) for d in (month, next_month(month)))
    rows = await ctx.conn.fetch(USAGE_SQL, start, end)
    if not rows:
        return []
    name = await ctx.conn.fetchval(AGENCY_NAME_SQL, ctx.tenant_id)
    ctx.audit("assistant_usage_list", "allowed", TABLE)
    who = {"tenant_id": str(ctx.tenant_id), "agency_name": name}
    if by == "day":
        return [{**who, "day": r["day"].isoformat(), **_numbers([r])} for r in rows]
    return [{**who, "day": None, **_numbers(rows)}]


def _numbers(rows: list[Any]) -> dict[str, Any]:
    counts: Counter[str] = Counter()
    for r in rows:
        counts.update({key: int(r[key]) for key in COUNTS})
    cost = sum((Decimal(r["cost_usd"]) for r in rows), Decimal(0))
    return {**{key: counts[key] for key in COUNTS}, "cost_usd": f"{cost:.6f}"}


async def _purge(pool: asyncpg.Pool) -> dict[str, Any] | None:
    """The purge's last finished run; None before the first one."""
    run = await queue.latest_run(pool, ASSISTANT_PURGE)
    if run is None:
        return None
    result = run["result"]
    return {
        "finished_at": run["finished_at"].isoformat(),
        "status": run["status"],
        "dry_run": result.get("dry_run"),
        "reason_code": result.get("reason_code"),
        "retention_days": result.get("retention_days"),
        **{key: result.get(key) for key in PURGE_COUNTS},
    }
