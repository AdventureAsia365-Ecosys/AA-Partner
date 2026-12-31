"""The report cohort (``COHORT_SQL``) reads the stage history of its trips once instead of once per trip. This test
pins that the answer did not change: on a fixture with every edge of the rule (lost after a proposal, an undone move,
a move back, a stage outside the forward list, no history, a trashed trip, another agency, the owner filter, trips
created outside the window), the statement returns exactly the rows of the one it replaced (kept below as the
reference), as ``crm_app`` through ``tenant_tx()``.
"""

from __future__ import annotations

import datetime as dt
import json
import uuid
from collections import Counter
from typing import Any

import asyncpg
import pytest

from app.reports import queries as q
from app.tenancy import tenant_tx
from tests.integration.test_aa1460_report_first_booked import DAY, TZ, _history, _seed
from tests.integration.test_crm005_intake import _agency

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

REF_COHORT_SQL = f"""
WITH cohort AS (
    SELECT t.trip_id, t.stage, t.owner_member_id, coalesce(t.lead_source, '') AS lead_source,
           (t.budget_band IS NOT NULL AND t.budget_band <> 'not_sure') AS has_budget
      FROM crm.trip t
     WHERE t.deleted_at IS NULL AND {q.in_window("t.created_at")} AND {q.OWNER}
)
SELECT c.stage, c.owner_member_id, c.lead_source, c.has_budget,
       greatest(coalesce(array_position($5::text[], c.stage), 0),
                coalesce((SELECT max(array_position($5::text[], h.to_stage)) FROM crm.trip_stage_history h
                           WHERE h.trip_id = c.trip_id AND {q._NOT_UNDONE}), 0)) AS max_rank,
       count(*)::int AS n
  FROM cohort c
 GROUP BY 1, 2, 3, 4, 5
"""


async def _trip(
    pool: asyncpg.Pool,
    tenant: uuid.UUID,
    stage: str,
    *,
    owner: uuid.UUID | None = None,
    source: str | None = None,
    budget: str | None = None,
    days: int = 0,
) -> uuid.UUID:
    return await _seed(
        pool,
        tenant,
        "INSERT INTO crm.trip (title, stage, waiting_on, owner_member_id, created_at, destinations, party_adults, "
        "lead_source, budget_band, lost_reason_code) VALUES ('Lotus loop', $1, 'none', $2, $3, ARRAY['vietnam'], 2, "
        "$4, $5, $6) RETURNING trip_id",
        stage, owner, DAY + dt.timedelta(days=days), source, budget, "price" if stage == "lost" else None,
    )  # fmt: skip


async def _fixture(pool: asyncpg.Pool, admin: asyncpg.Connection) -> dict[str, Any]:
    tenant, people = await _agency(pool, "owner", "agent")
    who, agent = people[0][0], people[1][1]

    lost = await _trip(pool, tenant, "lost", owner=agent, source="referral", budget="1000_2000")  # reached proposal
    for i, stage in enumerate(("inquiry", "qualifying", "proposal", "lost")):
        await _history(admin, tenant, lost, stage, i)
    undone = await _trip(pool, tenant, "proposal", owner=agent, source="website_form", budget="not_sure")
    await _history(admin, tenant, undone, "proposal", 1)
    move = await _history(admin, tenant, undone, "booked", 2)  # undone: does not count as reached
    await _history(admin, tenant, undone, "proposal", 3, undo_of=move)
    back = await _trip(pool, tenant, "qualifying", source="referral")  # moved back by hand: booked still counts
    await _history(admin, tenant, back, "booked", 1)
    await _history(admin, tenant, back, "qualifying", 2)
    await _trip(pool, tenant, "inquiry")  # no history at all
    await _trip(pool, tenant, "lost", source="referral")  # no history and no forward stage: rank 0
    odd = await _trip(pool, tenant, "inquiry", owner=agent)  # a history stage outside the forward list
    await _history(admin, tenant, odd, "on_hold", 1)
    for _ in range(3):  # equal rows are counted together
        await _history(admin, tenant, await _trip(pool, tenant, "booked", owner=agent), "booked", 1)
    before = await _trip(pool, tenant, "booked", days=-40)  # created before March, moved in March
    await _history(admin, tenant, before, "booked", 1)
    await _trip(pool, tenant, "proposal", days=60)
    trashed = await _trip(pool, tenant, "booked", owner=agent)
    await _history(admin, tenant, trashed, "completed", 1)
    await _seed(
        pool, tenant,
        "UPDATE crm.trip SET deleted_at = now(), deleted_by = 'seed:test', purge_after = now() + interval '7 days' "
        "WHERE trip_id = $1 RETURNING trip_id", trashed,
    )  # fmt: skip

    other, _ = await _agency(pool, "owner")
    foreign = await _trip(pool, other, "completed")
    await _history(admin, other, foreign, "completed", 1)
    return {"tenant": tenant, "who": who, "agent": agent}


def _args(start: str, end: str, owner: uuid.UUID | None) -> tuple[Any, ...]:
    last = dt.date.fromisoformat(end) + dt.timedelta(days=1)
    return dt.date.fromisoformat(start), last, TZ, owner, list(q.FORWARD_STAGES)


async def test_the_cohort_answers_as_before(app_pool: asyncpg.Pool, admin: asyncpg.Connection) -> None:
    f = await _fixture(app_pool, admin)
    windows = (("2026-03-01", "2026-03-31"), ("2026-01-01", "2026-12-31"), ("2026-01-01", "2026-02-28"),
               ("2025-01-01", "2025-01-31"))  # fmt: skip
    async with tenant_tx(app_pool, f["who"], f["tenant"]) as ctx:
        for start, end in windows:
            for owner in (None, f["agent"]):
                args = _args(start, end, owner)
                new = Counter(tuple(r) for r in await ctx.conn.fetch(q.COHORT_SQL, *args))
                assert new == Counter(tuple(r) for r in await ctx.conn.fetch(REF_COHORT_SQL, *args))


async def test_the_furthest_stage_of_each_trip(app_pool: asyncpg.Pool, admin: asyncpg.Connection) -> None:
    """The values themselves, so the comparison above cannot pass on two empty or two equally wrong answers."""
    f = await _fixture(app_pool, admin)
    async with tenant_tx(app_pool, f["who"], f["tenant"]) as ctx:
        rows = await ctx.conn.fetch(q.COHORT_SQL, *_args("2026-03-01", "2026-03-31", None))
    agent = f["agent"]
    got = {(r["stage"], r["owner_member_id"], r["lead_source"], r["has_budget"], r["max_rank"]): r["n"] for r in rows}
    assert got == {
        ("lost", agent, "referral", True, 3): 1,
        ("proposal", agent, "website_form", False, 3): 1,
        ("qualifying", None, "referral", False, 4): 1,
        ("inquiry", None, "", False, 1): 1,
        ("lost", None, "referral", False, 0): 1,
        ("inquiry", agent, "", False, 1): 1,
        ("booked", agent, "", False, 4): 3,
    }


def _nodes(plan: dict[str, Any]) -> list[dict[str, Any]]:
    return [plan, *(n for child in plan.get("Plans", []) for n in _nodes(child))]


async def test_a_generic_plan_builds_the_reached_stages_once(app_pool: asyncpg.Pool, admin: asyncpg.Connection) -> None:
    """The driver reuses the statement, so PostgreSQL may plan it without the values and expect one trip. The grouping
    of the history and the scan of the history must still run once, not once per trip of the window."""
    f = await _fixture(app_pool, admin)
    stages = "{" + ",".join(q.FORWARD_STAGES) + "}"
    async with tenant_tx(app_pool, f["who"], f["tenant"]) as ctx:
        await ctx.conn.execute("SET LOCAL plan_cache_mode = force_generic_plan")
        await ctx.conn.execute(f"PREPARE cohort_generic (date, date, text, uuid, text[]) AS {q.COHORT_SQL}")
        try:
            raw = await ctx.conn.fetchval(
                "EXPLAIN (ANALYZE, FORMAT JSON) EXECUTE cohort_generic "
                f"('2026-01-01', '2027-01-01', '{TZ}', NULL, '{stages}')"
            )
        finally:
            await ctx.conn.execute("DEALLOCATE cohort_generic")
    nodes = _nodes(json.loads(raw)[0]["Plan"])
    trips = max(n["Actual Rows"] for n in nodes if n.get("CTE Name") == "cohort")
    assert trips > 5, "the window needs several trips for this test to mean something"
    repeated = [
        n["Node Type"]
        for n in nodes
        if n["Actual Loops"] > 1 and (n["Node Type"] == "Aggregate" or "history" in n.get("Relation Name", ""))
    ]
    assert repeated == []
