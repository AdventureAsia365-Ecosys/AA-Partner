"""AA-1396 (data standards DM-7.2) on PostgreSQL with the RDS role shape, as crm_app: a live ``crm_lifecycle`` run of
an agency whose candidates are above twice its previous run stops with nothing deleted, a ``crm_lifecycle_stopped``
row, a ``growth_stopped`` audit event and the stop in the job result; a DRY RUN of that count then becomes the
baseline and the next live run deletes. The ``crm_audit_retention`` baseline query reads the kind's own job results.

The floor is set to 0 for the test (the setting, through the reader's snapshot) so a few synthetic trashed tasks are
enough; the default floor is covered by the unit tests.
"""

from __future__ import annotations

import importlib.util
import json
import uuid
from pathlib import Path
from typing import Any

import asyncpg
import pytest

from app import platform_settings as ps
from app.audit_export import retention
from app.jobs.queue import Job
from app.lifecycle.job import build_handler as build_lifecycle
from app.platform_settings.reader import _Row
from tests.integration.test_crm005_intake import _agency, _owner_fetch

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

TRASHED_TASK_SQL = """
INSERT INTO crm.task (kind, status, priority, created_by, deleted_at, deleted_by, purge_after)
SELECT 'growth_drill', 'open', 'normal', 'seed:test', now() - interval '2 days', 'seed:test', now() - interval '1 day'
  FROM generate_series(1, $1)
"""


@pytest.fixture
def floor_zero() -> Any:
    ps.invalidate()
    ps.READER._snapshot = {(ps.RETENTION_LIFECYCLE_GROWTH_FLOOR, None): _Row(value=0, version=2)}
    yield
    ps.invalidate()
    ps.READER._snapshot = None


async def _sql(pool: asyncpg.Pool, tenant_id: uuid.UUID, sql: str, *args: Any) -> list[asyncpg.Record]:
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant_id))
        await conn.execute("SELECT set_config('app.actor', 'seed:test', true)")
        return await conn.fetch(sql, *args)


async def _tasks(pool: asyncpg.Pool, tenant_id: uuid.UUID) -> int:
    rows = await _sql(pool, tenant_id, "SELECT count(*) AS n FROM crm.task WHERE kind = 'growth_drill'")
    return int(rows[0]["n"])


async def _runs(pool: asyncpg.Pool, tenant_id: uuid.UUID) -> list[tuple[str, bool, dict[str, int]]]:
    # order-ok: each run of this test commits its own transaction in sequence, so created_at strictly increases
    sql = "SELECT kind, dry_run, counts FROM crm.lifecycle_run ORDER BY created_at"  # order-ok: see the line above
    rows = await _sql(pool, tenant_id, sql)
    return [
        (r["kind"], r["dry_run"], json.loads(r["counts"]) if isinstance(r["counts"], str) else dict(r["counts"]))
        for r in rows
    ]


async def test_a_live_run_above_twice_the_previous_run_stops_then_an_approved_dry_run_releases_it(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection, floor_zero: None
) -> None:
    tenant, _people = await _agency(app_pool, "owner")
    await _sql(app_pool, tenant, TRASHED_TASK_SQL, 3)

    # The DRY RUN the tech lead approves: 3 trashed tasks.
    await build_lifecycle(dry_run=True)(app_pool, Job("g1", "crm_lifecycle", {}, 1, 3))
    assert [(k, d, c["trash_task_purged"], c["due_trash_task"]) for k, d, c in await _runs(app_pool, tenant)] == [
        ("crm_lifecycle", True, 3, 3)
    ]

    # More marked for deletion than 2x the approved count (7 > 6): the live run of this agency stops, deletes nothing.
    await _sql(app_pool, tenant, TRASHED_TASK_SQL, 4)
    result = await build_lifecycle(dry_run=False)(app_pool, Job("g2", "crm_lifecycle", {}, 1, 3))
    assert result["reason_code"] == "growth_stopped" and str(tenant) in result["growth_stopped_tenant_ids"]
    assert await _tasks(app_pool, tenant) == 7
    runs = await _runs(app_pool, tenant)
    assert runs[-1][:2] == ("crm_lifecycle_stopped", True) and runs[-1][2]["due_trash_task"] == 7
    events = await _owner_fetch(
        admin, tenant, "SELECT reason FROM crm.audit_event WHERE action = 'lifecycle_run' ORDER BY at, event_id"
    )
    assert [e["reason"] for e in events] == ["dry_run", "growth_stopped"]

    # The next live run stops the same way (a stopped run is never the baseline).
    await build_lifecycle(dry_run=False)(app_pool, Job("g3", "crm_lifecycle", {}, 1, 3))
    assert await _tasks(app_pool, tenant) == 7
    assert [k for k, _d, _c in await _runs(app_pool, tenant)].count("crm_lifecycle_stopped") == 2

    # Release: one DRY RUN of the new count (approved), then the live run deletes.
    await build_lifecycle(dry_run=True)(app_pool, Job("g4", "crm_lifecycle", {}, 1, 3))
    result = await build_lifecycle(dry_run=False)(app_pool, Job("g5", "crm_lifecycle", {}, 1, 3))
    assert str(tenant) not in result.get("growth_stopped_tenant_ids", [])
    assert await _tasks(app_pool, tenant) == 0
    kind, dry, counts = (await _runs(app_pool, tenant))[-1]
    assert (kind, dry, counts["trash_task_purged"]) == ("crm_lifecycle", False, 7)


async def test_the_audit_retention_baseline_reads_its_own_job_results(app_pool: asyncpg.Pool) -> None:
    async with app_pool.acquire() as conn:
        await conn.execute("DELETE FROM crm.job WHERE kind = $1", retention.KIND)
        assert await retention.previous_run(app_pool) == retention.growth.Baseline.none()
        for result in (
            {"dry_run": True, "would_drop_count": 3, "dropped_count": 0},
            {"dry_run": False, "would_drop_count": 0, "dropped_count": 2},
            {"dry_run": False, "would_drop_count": 9, "dropped_count": 0, "reason_code": "growth_stopped"},
        ):
            await conn.execute(
                "INSERT INTO crm.job (kind, payload, status, result, finished_at) "
                "VALUES ($1, '{}'::jsonb, 'succeeded', $2::jsonb, now())",
                retention.KIND,
                json.dumps(result),
            )
    try:
        # The stopped run (newest) is skipped: the live run before it is the baseline.
        assert await retention.previous_run(app_pool) == retention.growth.Baseline(2, "live")
    finally:
        async with app_pool.acquire() as conn:
            await conn.execute("DELETE FROM crm.job WHERE kind = $1", retention.KIND)


def _drill_module() -> Any:
    path = Path(__file__).resolve().parents[2] / "scripts" / "aa1396_growth_stop_drill_crm.py"
    spec = importlib.util.spec_from_file_location("aa1396_growth_stop_drill_crm", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


async def test_the_dev_drill_proves_the_stop_and_leaves_nothing_behind(app_pool: asyncpg.Pool) -> None:
    """The Dev drill (scripts/aa1396_growth_stop_drill_crm.py) on Postgres: stop, then pass, both rolled back."""
    drill = _drill_module()
    tenant, _people = await _agency(app_pool, "owner")
    before = await _runs(app_pool, tenant)
    assert await drill.drill(app_pool, tenant, 2) is True
    stop_step = await drill.step(app_pool, tenant, previous=1, factor=2)
    assert stop_step["stopped"] and stop_step["candidates"] == drill.DRILL_ITEMS and stop_step["allowed"] == 2
    assert await _tasks(app_pool, tenant) == 0 and await _runs(app_pool, tenant) == before, "everything rolled back"
    with pytest.raises(ValueError):
        drill.agency_tenant("not-a-seed-agency")


async def test_the_candidates_are_every_item_due_not_one_batch(
    app_pool: asyncpg.Pool, monkeypatch: pytest.MonkeyPatch, floor_zero: None
) -> None:
    """Review AA-1396: a step deletes at most BATCH items per run, but the growth stop counts every item due. With a
    batch of 2, 5 trashed tasks after an approved DRY RUN of 2 due stop the live run (5 > 4), though the step would
    touch only 2; the recorded counts carry the uncapped number."""
    monkeypatch.setattr("app.lifecycle.job.BATCH", 2)
    tenant, _people = await _agency(app_pool, "owner")
    await _sql(app_pool, tenant, TRASHED_TASK_SQL, 2)
    await build_lifecycle(dry_run=True)(app_pool, Job("c1", "crm_lifecycle", {}, 1, 3))
    await _sql(app_pool, tenant, TRASHED_TASK_SQL, 3)
    result = await build_lifecycle(dry_run=False)(app_pool, Job("c2", "crm_lifecycle", {}, 1, 3))
    assert str(tenant) in result["growth_stopped_tenant_ids"] and await _tasks(app_pool, tenant) == 5
    kind, _dry, counts = (await _runs(app_pool, tenant))[-1]
    assert (kind, counts["due_trash_task"]) == ("crm_lifecycle_stopped", 5)
