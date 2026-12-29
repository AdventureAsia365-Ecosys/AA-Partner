"""AA-704 slice 3 on PostgreSQL with the RDS role shape, as crm_app: the purge of old assistant questions, the paths
that already erase them, and the staff view.

- A run counts only while its switch is on; a live run deletes what is past the retention days, in batches, and keeps
  what a legal hold on the agency, the trip or a client of the trip reaches. The first live run, and one after a changed
  number of days, only count.
- The growth stop, also after its baseline left the job history; the pilot agency, an offboarding agency.
- Erasing a client's trip (``crm.erase_subject``) and offboarding the agency still remove the turns, without the purge.
- The staff view: numbers per agency and per day, the month's total, the last run; no text, no member; one audit event.
Invented names only; the "texts" are random-looking bytes that must never appear anywhere.
"""

from __future__ import annotations

import datetime as dt
import json
import uuid
from collections.abc import AsyncIterator, Callable
from decimal import Decimal
from typing import Any

import asyncpg
import pytest
import pytest_asyncio

from app import platform_settings as ps
from app.assistant import purge, staff_view
from app.auth.route_guard import Caller
from app.documents.store import MemoryDocumentStore
from app.jobs import queue
from app.jobs.kinds import ASSISTANT_PURGE
from app.jobs.payload_guard import check_payload
from app.jobs.queue import Job
from app.lifecycle import erase, offboarding, policy
from app.tenancy import tenant_tx
from app.vault import Vault
from tests import settings_serve
from tests.integration.test_builder_api import _setup
from tests.integration.test_crm005_intake import _agency, _owner_fetch
from tests.integration.test_crm010_lifecycle import _jobs

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

SECRET = b"never-shown-sealed-text-of-a-question"
INSERT_SQL = """
INSERT INTO crm.assistant_turn (member_id, lang, area, page_key, trip_id, phase, outcome, refusal_code, error_code,
                                question_enc, cost_usd, created_at, closed_at, created_by)
VALUES ($1, 'en', 'crm', 'home', $2, CASE WHEN $3::text IS NULL THEN 'planned' ELSE 'closed' END, $3::text,
        CASE WHEN $3::text = 'refused' THEN 'out_of_scope' END,
        CASE WHEN $3::text IN ('error', 'capped') THEN 'assistant_month_cap' END,
        $4, $5, $6, CASE WHEN $3::text IS NULL THEN NULL ELSE $6::timestamptz END, 'seed:test')
RETURNING assistant_turn_id
"""


class Turns:
    """Writes turns of a chosen age, and clears its agencies afterwards (the job sees every agency of the database)."""

    def __init__(self, admin: asyncpg.Connection) -> None:
        self.admin = admin
        self.tenants: set[uuid.UUID] = set()

    async def add(
        self, tenant: uuid.UUID, member: uuid.UUID, *, days: float = 0, at: dt.datetime | None = None,
        trip: uuid.UUID | None = None, outcome: str | None = "answered", cost: str = "0.01", n: int = 1,
    ) -> list[uuid.UUID]:  # fmt: skip
        self.tenants.add(tenant)
        at = at or dt.datetime.now(dt.UTC) - dt.timedelta(days=days)
        ids = []
        for _ in range(n):
            [row] = await _owner_fetch(
                self.admin, tenant, INSERT_SQL, member, trip, outcome, SECRET, Decimal(cost), at
            )  # fmt: skip
            ids.append(row["assistant_turn_id"])
        return ids

    async def left(self, tenant: uuid.UUID) -> set[uuid.UUID]:
        rows = await _owner_fetch(self.admin, tenant, "SELECT assistant_turn_id AS id FROM crm.assistant_turn")
        return {r["id"] for r in rows}


@pytest_asyncio.fixture
async def turns(admin: asyncpg.Connection, app_pool: asyncpg.Pool) -> AsyncIterator[Turns]:
    await app_pool.execute("DELETE FROM crm.job WHERE kind = $1", ASSISTANT_PURGE)
    made = Turns(admin)
    before, ps.READER._snapshot = ps.READER._snapshot, {}  # read once: the values are served or the defaults
    yield made
    ps.READER._snapshot = before
    for tenant in made.tenants:
        await _owner_fetch(admin, tenant, "DELETE FROM crm.assistant_turn")
        # a pilot agency left behind would get a backup job from the other tests' scheduled runs
        await _owner_fetch(admin, tenant, "UPDATE crm.tenant SET is_pilot = false WHERE tenant_id = $1", tenant)
        await app_pool.execute("DELETE FROM crm.job WHERE payload ->> 'tenant_id' = $1", str(tenant))
    await app_pool.execute("DELETE FROM crm.job WHERE kind = $1", ASSISTANT_PURGE)
    settings_serve.reset()


async def _run(pool: asyncpg.Pool, *, dry: bool | Callable[[], bool]) -> dict[str, Any]:
    """One run and its row in crm.job, as the worker leaves it (the next run reads the row)."""
    result = await purge.build_handler(dry_run=dry)(pool, Job("p", ASSISTANT_PURGE, {"dry_run": False}, 1, 3))
    check_payload(result, what="result")
    await pool.execute(
        "INSERT INTO crm.job (kind, status, payload, result, created_by, started_at, finished_at) "
        "VALUES ($1, 'succeeded', '{}', $2::jsonb, 'seed:test', clock_timestamp(), clock_timestamp())",
        ASSISTANT_PURGE,
        json.dumps(result),
    )
    return result


async def _events(admin: asyncpg.Connection, tenant: uuid.UUID, action: str) -> list[asyncpg.Record]:
    sql = "SELECT * FROM crm.audit_event WHERE action = $1 ORDER BY at"
    return await _owner_fetch(admin, tenant, sql, action)


async def test_dry_run_counts_then_a_live_run_deletes_in_batches(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection, turns: Turns, monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:  # fmt: skip
    monkeypatch.setattr(purge, "BATCH", 2)
    tenant, [(_, member)] = await _agency(app_pool)
    other, [(_, stranger)] = await _agency(app_pool)
    await turns.add(tenant, member, days=90.01, n=5)
    fresh = await turns.add(tenant, member, days=89.9, n=2)
    young = await turns.add(other, stranger, days=1)
    with caplog.at_level("INFO"):
        for _ in range(2):  # the payload asks for a live run; the switch decides
            counted = await _run(app_pool, dry=True)
            assert (counted["dry_run"], counted["due_count"], counted["deleted_count"]) == (True, 5, 0)
        assert len(await turns.left(tenant)) == 7
        done = await _run(app_pool, dry=False)
    assert (done["dry_run"], done["candidates_count"], done["deleted_count"]) == (False, 5, 5)
    assert await turns.left(tenant) == set(fresh) and await turns.left(other) == set(young)
    assert [e["reason"] for e in await _events(admin, tenant, "lifecycle_run")] == ["dry_run", "dry_run", "applied"]
    assert await _events(admin, other, "lifecycle_run") == []
    assert "never-shown" not in caplog.text + json.dumps(done)


async def test_the_first_live_run_and_a_changed_window_only_count(app_pool: asyncpg.Pool, turns: Turns) -> None:
    tenant, [(_, member)] = await _agency(app_pool)
    await turns.add(tenant, member, days=100)
    await turns.add(tenant, member, days=40)
    first = await _run(app_pool, dry=False)
    assert (first["reason_code"], first["dry_run"], first["deleted_count"]) == ("window_not_counted", True, 0)
    settings_serve.serve({ps.ASSISTANT_RETENTION_DAYS: "30"})
    changed = await _run(app_pool, dry=False)
    assert (changed["reason_code"], changed["due_count"]) == ("window_not_counted", 2)
    assert len(await turns.left(tenant)) == 2
    assert (await _run(app_pool, dry=False))["deleted_count"] == 2


async def test_a_new_window_does_not_end_a_growth_stop(app_pool: asyncpg.Pool, turns: Turns) -> None:
    tenant, [(_, member)] = await _agency(app_pool)
    await turns.add(tenant, member, days=200)
    settings_serve.serve({ps.RETENTION_LIFECYCLE_GROWTH_FLOOR: "0"})
    await _run(app_pool, dry=True)
    await turns.add(tenant, member, days=200, n=2)
    assert (await _run(app_pool, dry=False))["reason_code"] == "growth_stopped"
    settings_serve.serve({ps.ASSISTANT_RETENTION_DAYS: "100"})
    for _ in range(2):
        stopped = await _run(app_pool, dry=False)
        assert (stopped["reason_code"], stopped["mode"]) == ("growth_stopped", "baseline_none")
    assert len(await turns.left(tenant)) == 3


async def test_the_switch_ends_a_run_that_is_deleting(
    app_pool: asyncpg.Pool, turns: Turns, monkeypatch: pytest.MonkeyPatch
) -> None:
    tenant, [(_, member)] = await _agency(app_pool)
    await turns.add(tenant, member, days=200, n=3)
    await _run(app_pool, dry=True)
    monkeypatch.setattr(purge, "BATCH", 1)
    reads = iter([False, False, True])  # the start of the run, the first batch, then a person turns the switch on
    stopped = await _run(app_pool, dry=lambda: next(reads))
    assert (stopped["reason_code"], stopped["dry_run"], stopped["deleted_count"]) == ("dry_run_switched_on", False, 1)
    assert len(await turns.left(tenant)) == 2


async def test_turns_released_after_the_count_wait_for_the_next_count(
    app_pool: asyncpg.Pool, turns: Turns, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A hold released between the count and the delete frees turns that no growth rule has seen."""
    s = await _setup(app_pool)
    owner, member = s["who"]["owner"], s["members"]["agent"]
    await turns.add(s["tenant"], member, days=200, trip=s["trip"], n=3)
    await turns.add(s["tenant"], member, days=200)
    async with tenant_tx(app_pool, owner, s["tenant"]) as ctx:
        hold = await policy.place_hold(ctx, "trip", s["trip"], "dispute")
    await _run(app_pool, dry=True)
    decide = purge._decide

    async def released_meanwhile(*args: Any) -> dict[str, Any]:
        async with tenant_tx(app_pool, owner, s["tenant"]) as ctx:
            await policy.release_hold(ctx, uuid.UUID(hold["hold_id"]))
        return await decide(*args)

    monkeypatch.setattr(purge, "_decide", released_meanwhile)
    done = await _run(app_pool, dry=False)
    assert (done["candidates_count"], done["deleted_count"]) == (1, 1)
    assert len(await turns.left(s["tenant"])) == 3


async def test_a_legal_hold_keeps_its_turns_and_they_are_counted(app_pool: asyncpg.Pool, turns: Turns) -> None:
    s = await _setup(app_pool)
    owner, member = s["who"]["owner"], s["members"]["agent"]
    on_trip = await turns.add(s["tenant"], member, days=200, trip=s["trip"])
    await turns.add(s["tenant"], member, days=200)
    held, [(boss, person)] = await _agency(app_pool)
    all_held = await turns.add(held, person, days=200, n=2)
    async with tenant_tx(app_pool, boss, held) as ctx:
        await policy.place_hold(ctx, "tenant", None, "litigation")
    async with tenant_tx(app_pool, owner, s["tenant"]) as ctx:
        lead = await ctx.conn.fetchval("SELECT traveler_id FROM crm.trip_traveler WHERE trip_id = $1", s["trip"])
        hold = await policy.place_hold(ctx, "traveler", lead, "dispute")  # reaches the trip the client is on
    counted = await _run(app_pool, dry=True)
    assert (counted["due_count"], counted["held_count"], counted["candidates_count"]) == (4, 3, 1)
    done = await _run(app_pool, dry=False)
    assert (done["held_count"], done["deleted_count"]) == (3, 1)
    assert await turns.left(s["tenant"]) == set(on_trip) and await turns.left(held) == set(all_held)
    async with tenant_tx(app_pool, owner, s["tenant"]) as ctx:
        await policy.release_hold(ctx, uuid.UUID(hold["hold_id"]))
    assert (await _run(app_pool, dry=False))["deleted_count"] == 1
    assert await turns.left(s["tenant"]) == set()


async def test_a_hold_being_placed_is_waited_for(app_pool: asyncpg.Pool, turns: Turns) -> None:
    """Hold rule 4g: the batch waits for the open hold transaction, then sees the hold."""
    import asyncio

    tenant, [(owner, member)] = await _agency(app_pool)
    kept = await turns.add(tenant, member, days=200)
    async with tenant_tx(app_pool, owner, tenant) as ctx:
        await policy.place_hold(ctx, "tenant", None, "dispute")
        totals = purge.Totals()
        delete = asyncio.create_task(purge._delete(app_pool, tenant, 90, 1, totals))
        await asyncio.wait({delete}, timeout=0.5)
        assert not delete.done()
    await delete
    assert totals.deleted == 0 and await turns.left(tenant) == set(kept)


async def test_the_growth_stop_and_who_is_left_alone(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection, turns: Turns
) -> None:
    tenant, [(_, member)] = await _agency(app_pool)
    pilot, [(_, tester)] = await _agency(app_pool)
    leaving, [(_, last)] = await _agency(app_pool)
    for who, person in ((tenant, member), (pilot, tester), (leaving, last)):
        await turns.add(who, person, days=200)
    await _owner_fetch(admin, pilot, "UPDATE crm.tenant SET is_pilot = true WHERE tenant_id = $1", pilot)
    await _owner_fetch(admin, leaving, "UPDATE crm.tenant SET status = 'offboarding' WHERE tenant_id = $1", leaving)
    settings_serve.serve({ps.RETENTION_LIFECYCLE_GROWTH_FLOOR: "0"})
    counted = await _run(app_pool, dry=True)
    assert counted["due_count"] == 1 and counted["pilot_skipped_count"] >= 1 and counted["skipped_count"] >= 1
    await turns.add(tenant, member, days=200, n=2)
    stopped = await _run(app_pool, dry=False)
    assert (stopped["reason_code"], stopped["candidates_count"], stopped["allowed_count"]) == ("growth_stopped", 3, 2)
    assert stopped["deleted_count"] == 0 and len(await turns.left(tenant)) == 3
    assert (await _run(app_pool, dry=False))["reason_code"] == "growth_stopped"  # a stopped run is no baseline
    await _run(app_pool, dry=True)
    assert (await _run(app_pool, dry=False))["deleted_count"] == 3
    assert len(await turns.left(pilot)) == 1 and len(await turns.left(leaving)) == 1


async def test_the_growth_stop_outlives_its_baseline(app_pool: asyncpg.Pool, turns: Turns) -> None:
    """The daily hook prunes the last counted run after HISTORY_DAYS; the stop holds until a person approves."""
    tenant, [(_, member)] = await _agency(app_pool)
    await turns.add(tenant, member, days=200)
    settings_serve.serve({ps.RETENTION_LIFECYCLE_GROWTH_FLOOR: "0"})
    await _run(app_pool, dry=True)
    await app_pool.execute(
        "UPDATE crm.job SET created_at = created_at - make_interval(days => $2), "
        "started_at = started_at - make_interval(days => $2), finished_at = finished_at - make_interval(days => $2) "
        "WHERE kind = $1",
        ASSISTANT_PURGE,
        purge.HISTORY_DAYS + 1,
    )
    await turns.add(tenant, member, days=200, n=2)
    assert (await _run(app_pool, dry=False))["mode"] == "baseline_dry_run"
    assert await queue.prune(app_pool, ASSISTANT_PURGE, purge.HISTORY_DAYS) == 1
    for _ in range(3):
        stopped = await _run(app_pool, dry=False)
        assert (stopped["reason_code"], stopped["mode"]) == ("growth_stopped", "baseline_none")
        assert stopped["deleted_count"] == 0 and len(await turns.left(tenant)) == 3
    await _run(app_pool, dry=True)  # the approval
    assert (await _run(app_pool, dry=False))["deleted_count"] == 3


async def test_erasing_the_trip_or_the_agency_still_removes_the_turns(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection, turns: Turns
) -> None:
    s = await _setup(app_pool)
    tenant, owner, member = s["tenant"], s["who"]["owner"], s["members"]["agent"]
    await turns.add(tenant, member, trip=s["trip"], n=2)
    [loose] = await turns.add(tenant, member)
    store = MemoryDocumentStore()
    async with tenant_tx(app_pool, owner, tenant) as ctx:
        await erase.erase(ctx, "trip", s["trip"], dry_run=False, vault=Vault(s["keys"], ctx), store=store)
    assert await turns.left(tenant) == {loose}

    async with tenant_tx(app_pool, owner, tenant) as ctx:
        req = await offboarding.request(ctx, export_waived=True)
        await offboarding.confirm_erase(ctx, uuid.UUID(req["request_id"]), confirm_tenant_id=tenant, dry_run=False)
    handler = offboarding.build_handler(keys=s["keys"], store=store, dry_run=False, dek_cache_ttl_s=300)
    for job in await _jobs(app_pool, "crm_offboard", tenant):
        result = await handler(app_pool, job)
    assert result["status"] == "erased"
    assert await turns.left(tenant) == set()


# ── the staff view ─────────────────────────────────────────────────────────────────────────────────
def _staff(*groups: str) -> Caller:
    from app.auth.identity_config import WORKFORCE

    return Caller("staff", "workforce", "crm-staff", WORKFORCE, str(uuid.uuid4()), frozenset(groups or ("crm-ops",)))


async def test_the_staff_view_counts_and_shows_nobody(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection, turns: Turns
) -> None:
    tenant, [(_, member)] = await _agency(app_pool)
    quiet, _people = await _agency(app_pool)
    first, last = dt.datetime(2031, 5, 1, 0, 0, tzinfo=dt.UTC), dt.datetime(2031, 5, 31, 23, 59, tzinfo=dt.UTC)
    for outcome in ("answered", "answered", "refused", "capped", "no_answer", "error", None):
        await turns.add(tenant, member, at=first, outcome=outcome, cost="0.002")
    await turns.add(tenant, member, at=last, cost="0.5")
    for outside in (first - dt.timedelta(seconds=1), last + dt.timedelta(minutes=1)):
        await turns.add(tenant, member, at=outside, cost="9")
    await _run(app_pool, dry=True)

    month = dt.date(2031, 5, 1)
    seen = await staff_view.usage(app_pool, _staff(), month=month, by="month")
    [row] = seen["items"]
    assert row == {
        "tenant_id": str(tenant), "agency_name": "Sen Vàng Travel", "day": None, "questions": 8, "answered": 3,
        "refused": 1, "capped": 1, "not_found": 1, "failed": 1, "unfinished": 1, "cost_usd": "0.514000",
    }  # fmt: skip
    assert seen["total"] == {"questions": 0, "cost_usd": "0.000000", "reserved_usd": "0.000000", "cap_usd": None}
    assert seen["retention_days"] == 90
    assert (seen["purge"]["status"], seen["purge"]["dry_run"], seen["purge"]["deleted_count"]) == ("succeeded", True, 0)

    days = (await staff_view.usage(app_pool, _staff(), month=month, by="day"))["items"]
    assert [(d["day"], d["questions"], d["cost_usd"]) for d in days] == [
        ("2031-05-01", 7, "0.014000"),
        ("2031-05-31", 1, "0.500000"),
    ]
    text = json.dumps([seen, days])
    assert "never-shown" not in text and str(member) not in text and "member" not in text
    # the owner sees that AA looked, in the agency listed only
    events = await _events(admin, tenant, "assistant_usage_list")
    assert [(e["actor_kind"], e["object_kind"], e["outcome"]) for e in events] == [
        ("aa_ops", "assistant_turn", "allowed")
    ] * 2
    assert await _events(admin, quiet, "assistant_usage_list") == []

    current = await staff_view.usage(app_pool, _staff(), month=staff_view.month_of(None), by="month")
    assert current["total"]["cap_usd"] == "10"
