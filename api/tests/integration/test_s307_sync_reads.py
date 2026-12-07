"""S307 (AA-1209, C4.3 W50 finding 3) on PostgreSQL with the RDS role shape (crm_app, the tenant's RLS): the rewritten
Booking sync reads return the same rows, in the same order, as the statements they replaced.

- ``proposal_lines.DUE_SQL``: an accepted builder version without AA lines is due, the same version after the sync
  wrote its lines is not (the old correlated anti-join and the new ``lined`` CTE agree each time); the agency gate;
  one agency with a lined version and two unlined ones (copies of its row on two more trips), under LIMIT 1 and 10.
- ``holds.PARK_CLOSED_SQL``: the old ``IN (subquery ... FOR UPDATE SKIP LOCKED)`` and the new MATERIALIZED CTE park
  the same versions (Lost past the Undo window; not an open trip, not inside the window) and leave the same rows;
  under a LIMIT smaller than the closed versions the new one keeps it (the old one could run past it); the gate.

All names are invented."""

from __future__ import annotations

import os
import uuid
from types import SimpleNamespace
from typing import Any

import asyncpg
import pytest

from app.booking import proposal_lines
from app.proposals import holds
from tests.integration.test_aa1383_withdraw_release import COLUMNS, _lost
from tests.integration.test_builder_api import _pid
from tests.integration.test_crm010_schema import _agency, _ctx
from tests.integration.test_crm019_schema import _run
from tests.integration.test_crm021_schema import HOLD_SQL, _sent
from tests.integration.test_proposal_confirm_api import _accepted, _sync

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

# The statements as they were before S307 (AA-Partner main at 84f8bfed).
OLD_DUE_SQL = """
SELECT p.proposal_id, p.trip_id, p.version, p.currency, p.accepted_hold_id, p.starts_on, p.room_config,
       t.party_adults, t.party_child_ages
  FROM crm.proposal p JOIN crm.trip t ON t.trip_id = p.trip_id AND t.deleted_at IS NULL
 WHERE p.status = 'accepted' AND p.kind = 'builder' AND p.accepted_hold_id IS NOT NULL AND p.deleted_at IS NULL
   AND t.stage NOT IN ('lost', 'cancelled', 'completed')
   AND NOT EXISTS (SELECT 1 FROM crm.booking_line l JOIN crm.option o ON o.option_id = l.booking_line_id
                    WHERE o.proposal_id = p.proposal_id)
 ORDER BY p.accepted_at, p.proposal_id
 LIMIT $1
"""
OLD_PARK_CLOSED_SQL = """
UPDATE crm.proposal p SET hold_release_id = p.hold_id, hold_id = NULL, hold_quote_id = NULL, hold_expires_at = NULL,
       hold_selection_sha256 = NULL, hold_placed_at = NULL
 WHERE p.proposal_id IN (
        SELECT q.proposal_id FROM crm.proposal q JOIN crm.trip t ON t.trip_id = q.trip_id
         WHERE q.status = 'sent' AND q.hold_id IS NOT NULL AND q.deleted_at IS NULL
           AND ((t.stage IN ('lost', 'cancelled') AND t.stage_entered_at <= now() - make_interval(secs => $1))
                OR EXISTS (SELECT 1 FROM crm.trip_cancellation x WHERE x.trip_id = t.trip_id))
         ORDER BY q.proposal_id
         LIMIT $2
           FOR UPDATE OF q SKIP LOCKED)
RETURNING p.proposal_id
"""
# Another accepted version of the same agency, for the DUE_SQL set case: a copy of a version's row on another trip,
# accepted ``$4`` seconds later. It has no options, so it is never lined.
COPY_ACCEPTED_SQL = """
INSERT INTO crm.proposal
SELECT (jsonb_populate_record(p, jsonb_build_object(
           'proposal_id', $2::uuid, 'trip_id', $3::uuid, 'version', 1, 'link_id', NULL,
           'hold_set_ref', CASE WHEN p.hold_set_ref IS NULL THEN NULL ELSE 'crm-proposal:' || $2::text END,
           'accepted_at', p.accepted_at + make_interval(secs => $4)))).*
  FROM crm.proposal p WHERE p.proposal_id = $1
"""
ACTOR = "job:crm_booking_sync"
HOLD_COLUMNS = ("hold_id", "hold_quote_id", "hold_expires_at", "hold_selection_sha256", "hold_placed_at")
RESTORE_SQL = (
    "UPDATE crm.proposal SET hold_release_id = NULL, hold_id = $2, hold_quote_id = $3, hold_expires_at = $4, "
    "hold_selection_sha256 = $5, hold_placed_at = $6 WHERE proposal_id = $1"
)


async def _both(pool: asyncpg.Pool, tenant: Any, old: str, new: str, *args: Any) -> tuple[list[Any], list[Any]]:
    """Each statement in its own transaction that is rolled back: the rows each returns from the same state."""
    out = []
    for sql in (old, new):
        async with pool.acquire() as conn:
            tx = conn.transaction()
            await tx.start()
            try:
                await _ctx(conn, tenant, ACTOR)
                out.append([tuple(r) for r in await conn.fetch(sql, *args)])
            finally:
                await tx.rollback()
    return out[0], out[1]


async def _due_sets(pool: asyncpg.Pool, tenant: Any) -> list[dict[str, Any]]:
    async with pool.acquire() as conn, conn.transaction():
        await _ctx(conn, tenant, ACTOR)
        return await proposal_lines.due_sets(SimpleNamespace(conn=conn))  # type: ignore[arg-type]


async def test_due_sets_match_the_old_anti_join(app_pool: asyncpg.Pool) -> None:
    s = await _accepted(app_pool)
    old, new = await _both(app_pool, s["tenant"], OLD_DUE_SQL, proposal_lines.DUE_SQL, 10)
    assert len(new) == 1 and old == new  # accepted, held, no AA line yet: due
    assert [r["proposal_id"] for r in await _due_sets(app_pool, s["tenant"])] == [new[0][0]]
    await _sync(app_pool, s)  # the sync writes the AA lines of the set
    old, new = await _both(app_pool, s["tenant"], OLD_DUE_SQL, proposal_lines.DUE_SQL, 10)
    assert old == new == []
    assert await _due_sets(app_pool, s["tenant"]) == []
    # An agency with no accepted builder version holding anything never reaches DUE_SQL.
    ids = await _agency(app_pool)
    async with app_pool.acquire() as conn, conn.transaction():
        await _ctx(conn, ids["tenant"], ACTOR)
        assert await conn.fetchval(proposal_lines.SETS_GATE_SQL) is False
    assert await _due_sets(app_pool, ids["tenant"]) == []
    # One agency, three accepted versions: the first (earliest accepted) lined by the sync above, two more without
    # lines. The ``lined`` set must drop exactly the first, also when LIMIT 1 cuts the rest (rolled back: later tests'
    # full Booking sync runs must not see the copies).
    async with app_pool.acquire() as conn:
        tx = conn.transaction()
        await tx.start()
        try:
            await _ctx(conn, s["tenant"], ACTOR)
            copies = []
            for n in (1, 2):
                trip, copy = uuid.uuid4(), uuid.uuid4()
                await conn.execute("INSERT INTO crm.trip (trip_id, title) VALUES ($1, 'Laos 5 nights')", trip)
                await conn.execute(COPY_ACCEPTED_SQL, _pid(s["v"]), copy, trip, n)
                copies.append(copy)
            for limit, expected in ((1, copies[:1]), (10, copies)):
                old = [tuple(r) for r in await conn.fetch(OLD_DUE_SQL, limit)]
                new = [tuple(r) for r in await conn.fetch(proposal_lines.DUE_SQL, limit)]
                assert old == new and [r[0] for r in new] == expected, limit
        finally:
            await tx.rollback()


async def _trip(pool: asyncpg.Pool, ids: dict[str, Any]) -> dict[str, Any]:
    """Another trip of the same agency (the fixtures hold one builder version per trip)."""
    trip = uuid.uuid4()
    await _run(pool, ids["tenant"], "INSERT INTO crm.trip (trip_id, title) VALUES ($1, 'Nepal 8 nights')", trip)
    return {**ids, "trip": trip}


async def _held(pool: asyncpg.Pool, ids: dict[str, Any]) -> uuid.UUID:
    p = (await _sent(pool, ids))["proposal"]
    await _run(pool, ids["tenant"], HOLD_SQL, p, os.urandom(32))
    return p


async def _rows(pool: asyncpg.Pool, tenant: Any, proposals: list[uuid.UUID]) -> list[dict[str, Any]]:
    async with pool.acquire() as conn, conn.transaction():
        await _ctx(conn, tenant, ACTOR)
        return [dict(await conn.fetchrow(COLUMNS, p)) for p in proposals]


async def test_park_closed_matches_the_old_update(app_pool: asyncpg.Pool) -> None:
    ids = await _agency(app_pool)
    trips = [ids] + [await _trip(app_pool, ids) for _ in range(3)]
    versions = [await _held(app_pool, t) for t in trips]
    old, new = await _both(app_pool, ids["tenant"], OLD_PARK_CLOSED_SQL, holds.PARK_CLOSED_SQL, 15, 20)
    assert old == new == []  # every trip open
    await _lost(app_pool, trips[0], 60)  # Lost past the Undo window
    await _lost(app_pool, trips[1], 60)
    await _lost(app_pool, trips[2], 5)  # inside the window: kept
    closed = sorted(versions[:2])
    old, new = await _both(app_pool, ids["tenant"], OLD_PARK_CLOSED_SQL, holds.PARK_CLOSED_SQL, 15, 20)
    assert sorted(old) == sorted(new) == [(p,) for p in closed]
    # LIMIT 1: the new statement parks the first closed version only. The old one parked both: its locking subquery
    # ran again for each proposal row (the plan that cost ~68,600 buffers a call on Dev), and each run skipped the row
    # the UPDATE had already changed, so it went past its LIMIT. Parking more than $2 was harmless (the next run would
    # park it), but it is the re-execution this rewrite removes.
    old, new = await _both(app_pool, ids["tenant"], OLD_PARK_CLOSED_SQL, holds.PARK_CLOSED_SQL, 15, 1)
    assert new == [(closed[0],)]
    assert (closed[0],) in old
    # The row each leaves behind is the same (old run, rolled back, then the new one kept).
    before = await _rows(app_pool, ids["tenant"], versions)
    await _run(app_pool, ids["tenant"], OLD_PARK_CLOSED_SQL, 15, 20, actor=ACTOR)
    after_old = await _rows(app_pool, ids["tenant"], versions)
    for p, row in zip(versions[:2], before[:2], strict=True):
        await _run(app_pool, ids["tenant"], RESTORE_SQL, p, *(row[k] for k in HOLD_COLUMNS))
    assert await _rows(app_pool, ids["tenant"], versions) == before
    await _run(app_pool, ids["tenant"], holds.PARK_CLOSED_SQL, 15, 20, actor=ACTOR)
    assert await _rows(app_pool, ids["tenant"], versions) == after_old
    assert [r["hold_release_id"] for r in after_old] == ["h1", "h1", None, None]
    # Nothing to park any more, a withdrawn parked hold aside: the gate still lets the list run; an agency with no
    # version hold at all skips both statements.
    async with app_pool.acquire() as conn, conn.transaction():
        await _ctx(conn, ids["tenant"], ACTOR)
        assert await conn.fetchval(holds.PARKED_GATE_SQL) is True
    other = await _agency(app_pool)
    async with app_pool.acquire() as conn, conn.transaction():
        await _ctx(conn, other["tenant"], ACTOR)
        assert await conn.fetchval(holds.PARKED_GATE_SQL) is False
        assert await holds.parked_due(SimpleNamespace(conn=conn), 15, 20) == []  # type: ignore[arg-type]
    # Leave nothing for the Booking sync of later tests (a full run asks Booking for every agency).
    for p in versions[:2]:
        await _run(app_pool, ids["tenant"], holds.RELEASED_SQL, p, "h1")
    for p in versions[2:]:
        await _run(app_pool, ids["tenant"], holds.CLEAR_HOLD_SQL, p, "h1")
