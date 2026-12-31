"""AA-1336: the daily run moves old unmatched e-mail to the trash, on PostgreSQL 15 with the RDS role shape, as crm_app.

Only an e-mail conversation that belongs to nobody, that nobody touched for the days of the setting and that no legal
hold reaches; at most half of the growth floor per run; a restore starts a new period.
"""

from __future__ import annotations

import json
import uuid
from typing import Any

import asyncpg
import pytest

from app import platform_settings as ps
from app.jobs.queue import Job
from app.lifecycle import policy, trash
from app.lifecycle.job import build_handler as build_lifecycle
from app.tenancy import tenant_tx
from app.vault import Vault
from tests.integration.test_aa1336_unmatched_trash import _conversation, _left
from tests.integration.test_crm005_intake import _keys
from tests.integration.test_crm010_lifecycle import _events, _inquiry, _sql

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]


async def _age(
    admin: asyncpg.Connection, tenant: uuid.UUID, cid: uuid.UUID, mail_days: int, changed_days: int | None = None
) -> None:
    """Set the clock of a conversation back (the updated_at trigger would undo it, so it is off here)."""
    async with admin.transaction():
        await admin.execute("SET LOCAL ROLE crm_owner")
        await admin.execute("ALTER TABLE crm.conversation DISABLE TRIGGER conversation_set_updated_at")
        await admin.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant))
        await admin.execute(
            "UPDATE crm.conversation SET last_message_at = now() - make_interval(days => $2), "
            "updated_at = now() - make_interval(days => $3) WHERE conversation_id = $1",
            cid,
            mail_days,
            mail_days if changed_days is None else changed_days,
        )
        await admin.execute("ALTER TABLE crm.conversation ENABLE TRIGGER conversation_set_updated_at")


async def _run(pool: asyncpg.Pool, tenant_id: uuid.UUID, *, dry_run: bool) -> dict[str, Any]:
    """The counts of the row this run wrote (found by its id: a clock that steps back would mislead created_at)."""
    before = [r["run_id"] for r in await _sql(pool, tenant_id, "SELECT run_id FROM crm.lifecycle_run")]
    done = await build_lifecycle(dry_run=dry_run, keys=_keys())(pool, Job("j", "crm_lifecycle", {}, 1, 3))
    assert done["failed_count"] == 0
    [row] = await _sql(
        pool, tenant_id, "SELECT kind, counts FROM crm.lifecycle_run WHERE run_id <> ALL($1::uuid[])", before
    )
    assert row["kind"] == "crm_lifecycle"
    return json.loads(row["counts"])


async def _trashed(pool: asyncpg.Pool, tenant_id: uuid.UUID) -> dict[uuid.UUID, Any]:
    rows = await _sql(
        pool,
        tenant_id,
        "SELECT conversation_id, deleted_by, round(extract(epoch FROM purge_after - deleted_at) / 86400)::int AS days "
        "FROM crm.conversation WHERE deleted_at IS NOT NULL",
    )
    return {r["conversation_id"]: (r["deleted_by"], r["days"]) for r in rows}


async def test_only_old_mail_of_nobody_moves_and_a_dry_run_moves_nothing(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection
) -> None:
    a = await _inquiry(app_pool, _keys())
    b = await _inquiry(app_pool, _keys())
    old = await _conversation(app_pool, a["tenant"])
    young = await _conversation(app_pool, a["tenant"])
    touched = await _conversation(app_pool, a["tenant"])
    linked = await _conversation(app_pool, a["tenant"], traveler_id=a["lead"])
    on_trip = await _conversation(app_pool, a["tenant"], trip_id=a["trip"])
    text = await _conversation(app_pool, a["tenant"], channel="sms")
    other = await _conversation(app_pool, b["tenant"])
    for cid in (old, linked, on_trip, text):
        await _age(admin, a["tenant"], cid, 91)
    await _age(admin, a["tenant"], young, 89)
    await _age(admin, a["tenant"], touched, 200, 5)
    await _age(admin, b["tenant"], other, 91)
    async with tenant_tx(app_pool, b["owner"], b["tenant"]) as ctx:
        await policy.place_hold(ctx, "tenant", None, "litigation")

    counts = await _run(app_pool, a["tenant"], dry_run=True)
    assert (counts["unmatched_waiting"], counts["unmatched_trashed"]) == (1, 1)
    assert await _trashed(app_pool, a["tenant"]) == {}

    counts = await _run(app_pool, a["tenant"], dry_run=False)
    assert (counts["unmatched_waiting"], counts["unmatched_trashed"]) == (1, 1)
    assert await _trashed(app_pool, a["tenant"]) == {old: ("job:crm_lifecycle", 30)}
    assert await _left(app_pool, a["tenant"], old) == (1, 1), "moved, not deleted"
    assert await _trashed(app_pool, b["tenant"]) == {}, "a legal hold keeps it"
    assert [str(e["object_id"]) for e in await _events(admin, a["tenant"], "delete")] == [str(old)]


async def test_a_restore_starts_a_new_period(app_pool: asyncpg.Pool, admin: asyncpg.Connection) -> None:
    a = await _inquiry(app_pool, _keys())
    old = await _conversation(app_pool, a["tenant"])
    await _age(admin, a["tenant"], old, 91)
    await _run(app_pool, a["tenant"], dry_run=False)
    async with tenant_tx(app_pool, a["owner"], a["tenant"]) as ctx:
        assert (await trash.restore(ctx, "conversation", old, None))["restored"] is True
    counts = await _run(app_pool, a["tenant"], dry_run=False)
    assert (counts["unmatched_waiting"], counts["unmatched_trashed"]) == (0, 0)
    assert await _trashed(app_pool, a["tenant"]) == {}


async def test_a_backlog_leaves_in_parts_and_stops_nothing(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Growth floor 4: two per run, oldest first, although seven wait (more than the floor and any previous run)."""
    real = ps.get
    monkeypatch.setattr(
        ps, "get", lambda key, *a, **k: 4 if key == ps.RETENTION_LIFECYCLE_GROWTH_FLOOR else real(key, *a, **k)
    )
    a = await _inquiry(app_pool, _keys())
    cids = [await _conversation(app_pool, a["tenant"]) for _ in range(7)]
    for n, cid in enumerate(cids):
        await _age(admin, a["tenant"], cid, 200 - n)
    for run, waiting in enumerate((7, 5), start=1):
        counts = await _run(app_pool, a["tenant"], dry_run=False)
        assert (counts["unmatched_waiting"], counts["unmatched_trashed"]) == (waiting, 2)
        assert set(await _trashed(app_pool, a["tenant"])) == set(cids[: 2 * run])


async def test_a_conversation_someone_is_writing_to_waits_for_the_next_run(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection
) -> None:
    a = await _inquiry(app_pool, _keys())
    busy = await _conversation(app_pool, a["tenant"])
    await _age(admin, a["tenant"], busy, 91)
    async with tenant_tx(app_pool, a["owner"], a["tenant"], long=True) as ctx:
        await ctx.conn.execute(
            "SELECT 1 FROM crm.conversation WHERE conversation_id = $1 FOR NO KEY UPDATE", busy
        )  # what the mail ingest holds
        counts = await _run(app_pool, a["tenant"], dry_run=False)
    assert (counts["unmatched_waiting"], counts["unmatched_trashed"]) == (1, 0)
    assert await _trashed(app_pool, a["tenant"]) == {}


async def test_a_full_sweep_hides_nothing_in_the_trash(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    """More swept conversations than one page of the trash: the trip the owner deleted before still opens the list and
    comes back, and the pages together hold every item once."""
    monkeypatch.setattr(trash, "MAX_LIST", 3)
    a = await _inquiry(app_pool, _keys())
    async with tenant_tx(app_pool, a["owner"], a["tenant"]) as ctx:
        await trash.move_to_trash(ctx, "trip", a["trip"])
    cids = [await _conversation(app_pool, a["tenant"]) for _ in range(7)]
    for cid in cids:
        await _age(admin, a["tenant"], cid, 91)
    counts = await _run(app_pool, a["tenant"], dry_run=False)
    assert counts["unmatched_trashed"] == 7
    async with tenant_tx(app_pool, a["owner"], a["tenant"]) as ctx:
        pages = [await trash.list_trash(ctx, Vault(_keys(), ctx), offset) for offset in (0, 3, 6)]
        listed = [i["id"] for page in pages for i in page["items"]]
        assert listed[0] == str(a["trip"])
        assert len(listed) == 8 and set(listed) == {str(a["trip"]), *map(str, cids)}
        assert {page["total"] for page in pages} == {8}
        past = await trash.list_trash(ctx, Vault(_keys(), ctx), 9)
        assert (past["offset"], past["items"]) == (0, pages[0]["items"])
        assert (await trash.restore(ctx, "trip", a["trip"], None))["restored"] is True
        assert (await trash.restore(ctx, "conversation", uuid.UUID(listed[-1]), None))["restored"] is True
