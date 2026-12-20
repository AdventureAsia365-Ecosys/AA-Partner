"""AA-1460 (C4.3 W52): the two report statements that look up each trip's first move to Booked
(``CYCLE_SQL``, ``MESSAGES_PER_BOOKED_SQL``) now take the window first and look up the first booked move only for the
trips with a booked move in the window. This test pins that the answers did not change: on a fixture with every edge
of the rule (booked before the window and again inside it, an undone booked move, a rebook after an undo, a trashed
trip, another agency, the owner filter, messages that do and do not count), the new statements return exactly what the
statements before AA-1460 return (kept below as the reference), for several windows and owner filters, as ``crm_app``
through ``tenant_tx()``.
"""

from __future__ import annotations

import datetime as dt
import uuid
from typing import Any

import asyncpg
import pytest

from app.reports import queries as q
from app.tenancy import tenant_tx
from tests.integration.test_crm005_intake import _agency

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

TZ = "Asia/Ho_Chi_Minh"
DAY = dt.datetime(2026, 3, 1, 9, 0, tzinfo=dt.UTC)  # fixed: the windows below are dates around it

# The statements as they were before AA-1460 (a LATERAL per trip of the agency), the reference for the new ones.
REF_FIRST_BOOKED = f"""
  JOIN LATERAL (SELECT min(h.at) AS at FROM crm.trip_stage_history h
                 WHERE h.trip_id = t.trip_id AND h.to_stage = 'booked' AND {q._NOT_UNDONE}) b ON b.at IS NOT NULL"""
REF_CYCLE_SQL = f"""
SELECT count(*)::int AS n,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM b.at - t.created_at) / 86400.0) AS median_days
  FROM crm.trip t {REF_FIRST_BOOKED}
 WHERE t.deleted_at IS NULL AND {q.in_window("b.at")} AND {q.OWNER}
"""
REF_MESSAGES_PER_BOOKED_SQL = f"""
SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY coalesce(x.n, 0)) AS median, count(*)::int AS trips
  FROM crm.trip t {REF_FIRST_BOOKED}
  LEFT JOIN LATERAL (SELECT count(*) AS n FROM crm.message g JOIN crm.conversation c
                       ON c.conversation_id = g.conversation_id
                      WHERE c.trip_id = t.trip_id AND g.deleted_at IS NULL AND NOT g.imported
                        AND g.status IN ('received', 'sent')) x ON true
 WHERE t.deleted_at IS NULL AND {q.in_window("b.at")} AND {q.OWNER}
"""


async def _seed(pool: asyncpg.Pool, tenant: uuid.UUID, sql: str, *args: Any) -> Any:
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant))
        await conn.execute("SELECT set_config('app.actor', 'seed:test', true)")
        return await conn.fetchval(sql, *args)


async def _trip(pool: asyncpg.Pool, tenant: uuid.UUID, owner: uuid.UUID | None, created: dt.datetime) -> uuid.UUID:
    return await _seed(
        pool,
        tenant,
        "INSERT INTO crm.trip (title, stage, waiting_on, owner_member_id, created_at, destinations, party_adults) "
        "VALUES ('Lotus loop', 'booked', 'none', $1, $2, ARRAY['vietnam'], 2) RETURNING trip_id",
        owner,
        created,
    )


async def _history(
    admin: asyncpg.Connection,
    tenant: uuid.UUID,
    trip: uuid.UUID,
    to: str,
    days: float,
    *,
    undo_of: uuid.UUID | None = None,
) -> uuid.UUID:
    """A stage move at DAY + ``days`` (as crm_owner: crm_app's rows are pinned to now())."""
    async with admin.transaction():
        await admin.execute("SET LOCAL ROLE crm_owner")
        await admin.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant))
        await admin.execute("SELECT set_config('app.actor', 'seed:test', true)")
        return await admin.fetchval(
            "INSERT INTO crm.trip_stage_history (tenant_id, trip_id, from_stage, to_stage, reason_code, override, at, "
            "undo_of) VALUES ($1, $2, $3, $4, $5, false, $6, $7) RETURNING history_id",
            tenant, trip, "booked" if undo_of else "proposal", to, "undo" if undo_of else "manual",
            DAY + dt.timedelta(days=days), undo_of,
        )  # fmt: skip


async def _messages(pool: asyncpg.Pool, tenant: uuid.UUID, trip: uuid.UUID, statuses: tuple[str, ...]) -> None:
    conversation = await _seed(
        pool, tenant, "INSERT INTO crm.conversation (trip_id) VALUES ($1) RETURNING conversation_id", trip
    )
    for status in statuses:
        direction = "in" if status == "received" else "out"
        await _seed(
            pool,
            tenant,
            "INSERT INTO crm.message (conversation_id, direction, status, sender_kind, sent_at) "
            "VALUES ($1, $2, $3, $4, CASE WHEN $3 = 'sent' THEN now() END) "
            "RETURNING message_id",
            conversation, direction, status, None if direction == "in" else "agency_mailbox",
        )  # fmt: skip


async def _fixture(pool: asyncpg.Pool, admin: asyncpg.Connection) -> dict[str, Any]:
    tenant, people = await _agency(pool, "owner", "agent")
    who = people[0][0]
    agent = people[1][1]
    created = DAY - dt.timedelta(days=20)

    async def trip(owner: uuid.UUID | None = None, days_before: int = 20) -> uuid.UUID:
        return await _trip(pool, tenant, owner, DAY - dt.timedelta(days=days_before))

    plain = await trip(agent)  # booked once, day 2
    await _history(admin, tenant, plain, "booked", 2)
    await _messages(pool, tenant, plain, ("received", "sent", "sent"))
    early = await trip()  # booked before every window, booked again on day 3: never counted after the first window
    await _history(admin, tenant, early, "booked", -40)
    await _history(admin, tenant, early, "booked", 3)
    redo = await trip(agent, 30)  # booked day 1, undone, booked again day 6: the first move that counts is day 6
    await _history(admin, tenant, redo, "booked", 6, undo_of=await _history(admin, tenant, redo, "booked", 1))
    await _messages(pool, tenant, redo, ("received", "draft_autosaved"))
    old_undone = await trip(None, 60)  # booked before the window but undone, rebooked day 4: counted on day 4
    await _history(
        admin, tenant, old_undone, "booked", -30, undo_of=await _history(admin, tenant, old_undone, "booked", -31)
    )
    await _history(admin, tenant, old_undone, "booked", 4)
    never = await trip()  # booked and undone, never again: never counted
    await _history(admin, tenant, never, "booked", 3, undo_of=await _history(admin, tenant, never, "booked", 2))
    late = await trip(agent)  # booked after the windows
    await _history(admin, tenant, late, "booked", 90)
    trashed = await trip(agent)  # booked day 2, then trashed
    await _history(admin, tenant, trashed, "booked", 2)
    await _seed(
        pool, tenant,
        "UPDATE crm.trip SET deleted_at = now(), deleted_by = 'seed:test', purge_after = now() + interval '7 days' "
        "WHERE trip_id = $1 RETURNING trip_id", trashed,
    )  # fmt: skip
    for i in range(5):  # a spread of cycle times, half owned by the agent
        t = await trip(agent if i % 2 else None, 10 + i * 7)
        await _history(admin, tenant, t, "booked", 5 + i)

    other, _ = await _agency(pool, "owner")  # another agency booked inside the window: never visible
    foreign = await _trip(pool, other, None, created)
    await _history(admin, other, foreign, "booked", 2)
    return {"tenant": tenant, "who": who, "agent": agent}


@pytest.mark.parametrize(
    ("start", "end", "by_agent"),
    [
        ("2026-03-01", "2026-03-31", False),
        ("2026-03-01", "2026-03-31", True),
        ("2026-03-03", "2026-03-08", False),
        ("2026-01-01", "2026-12-31", False),
        ("2026-01-15", "2026-02-28", False),
        ("2026-05-01", "2026-06-30", True),
    ],
)
async def test_first_booked_statements_answer_as_before(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection, start: str, end: str, by_agent: bool
) -> None:
    f = await _fixture(app_pool, admin)
    args = (dt.date.fromisoformat(start), dt.date.fromisoformat(end) + dt.timedelta(days=1), TZ,
            f["agent"] if by_agent else None)  # fmt: skip
    async with tenant_tx(app_pool, f["who"], f["tenant"]) as ctx:
        for new_sql, ref_sql in (
            (q.CYCLE_SQL, REF_CYCLE_SQL),
            (q.MESSAGES_PER_BOOKED_SQL, REF_MESSAGES_PER_BOOKED_SQL),
        ):
            assert dict(await ctx.conn.fetchrow(new_sql, *args)) == dict(await ctx.conn.fetchrow(ref_sql, *args))


async def test_the_month_counts_the_first_booked_moves_only(app_pool: asyncpg.Pool, admin: asyncpg.Connection) -> None:
    """Not both zero: March counts plain, redo (day 6), old_undone (day 4) and the five spread trips; early, never,
    late, trashed and the other agency's trip are left out. The message median reads the counted trips only."""
    f = await _fixture(app_pool, admin)
    args = (dt.date(2026, 3, 1), dt.date(2026, 4, 1), TZ, None)
    async with tenant_tx(app_pool, f["who"], f["tenant"]) as ctx:
        cycle = await ctx.conn.fetchrow(q.CYCLE_SQL, *args)
        per_trip = await ctx.conn.fetchrow(q.MESSAGES_PER_BOOKED_SQL, *args)
        by_agent = await ctx.conn.fetchrow(q.CYCLE_SQL, *args[:3], f["agent"])
    assert cycle["n"] == 8 and per_trip["trips"] == 8
    assert per_trip["median"] == 0  # 3 (plain) and 1 (redo: the draft never counts) among six trips without messages
    assert by_agent["n"] == 4  # plain, redo and two of the spread trips
