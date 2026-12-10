"""AA-1396 (data standards DM-7.2): the CRM retention runs stop at twice the previous run's count.

- the rule (:func:`app.lifecycle.growth.decide`) is the CIS / Booking / TripPlanner one: ``allowed = max(factor x
  previous, floor)``, stop when the candidates are above it; the multiplier and the floors are settings read at each
  run;
- ``crm_lifecycle``, per agency: every run counts its candidates uncapped (every item due per step, not only the
  batch one run deletes) and records them; a live run compares them with the agency's previous run (live or DRY RUN,
  never a stopped one) and stops (nothing deleted, a ``crm_lifecycle_stopped`` DRY RUN row, the stop in the job result,
  the ops alert) or runs; the first run of an agency with no recorded run has a previous count of 0;
- ``crm_audit_retention``: the same on the partitions it would drop, the previous run read from its own job results.

No DB (the Postgres proof is tests/integration/test_aa1396_retention_growth.py).
"""

from __future__ import annotations

import json
import uuid
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any

import pytest

from app import platform_settings as ps
from app.audit_export import registry, retention
from app.jobs.payload_guard import check_payload
from app.jobs.queue import Job
from app.lifecycle import growth
from app.lifecycle import job as lifecycle_job
from app.observability import ops_alerts
from app.platform_settings.reader import _Row
from app.tenancy import LifecycleContext
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import TENANT

OTHER = uuid.UUID("00000000-0000-4000-8000-0000000013a6")
TRIPS = [uuid.UUID(f"00000000-0000-4000-8000-00000000130{i}") for i in range(1, 4)]
START = datetime(2027, 1, 1, tzinfo=UTC)
PREVIOUS = "FROM crm.lifecycle_run WHERE tenant_id"
DUE = "AS due_submission"


@pytest.fixture(autouse=True)
def _clean() -> Any:
    ps.invalidate()
    ps.READER._snapshot = {}
    ops_alerts.PENDING.drain()
    yield
    ps.invalidate()
    ps.READER._snapshot = None
    ops_alerts.PENDING.drain()


def approved(key: str, value: Any) -> None:
    ps.READER._snapshot[(key, None)] = _Row(value=value, version=2)  # type: ignore[index]


# ── the rule ─────────────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("candidates", "previous", "factor", "floor", "stop", "allowed"),
    [
        (801, 400, 2, 500, True, 800),  # above 2x the previous run
        (800, 400, 2, 500, False, 800),  # exactly 2x passes
        (500, 0, 2, 500, False, 500),  # at the floor: passes whatever the previous run
        (501, 0, 2, 500, True, 500),  # first run above the floor
        (3, 1, 2, 0, True, 2),  # floor 0: every growth above 2x stops
        (5, 1, 5, 0, False, 5),  # the multiplier is a setting
    ],
)
def test_the_rule_is_the_cis_booking_tripplanner_rule(
    candidates: int, previous: int, factor: int, floor: int, stop: bool, allowed: int
) -> None:
    d = growth.decide(candidates, growth.Baseline(previous, "live"), growth.GrowthRule(factor, floor))
    assert (d.stop, d.allowed) == (stop, allowed)
    out = d.result()
    assert out["candidates_count"] == candidates and out["previous_count"] == previous
    assert out["mode"] == "baseline_live" and (out.get("reason_code") == "growth_stopped") is stop
    check_payload(out, what="result")


def test_the_multiplier_and_floors_are_settings_read_at_each_run() -> None:
    assert growth.GrowthRule.lifecycle() == growth.GrowthRule(2, 500)
    assert growth.GrowthRule.audit() == growth.GrowthRule(2, 1)
    approved(ps.RETENTION_GROWTH_FACTOR, 3)
    approved(ps.RETENTION_LIFECYCLE_GROWTH_FLOOR, 50)
    approved(ps.RETENTION_AUDIT_GROWTH_FLOOR, 0)
    assert growth.GrowthRule.lifecycle() == growth.GrowthRule(3, 50)
    assert growth.GrowthRule.audit() == growth.GrowthRule(3, 0)
    for key in (ps.RETENTION_GROWTH_FACTOR, ps.RETENTION_LIFECYCLE_GROWTH_FLOOR, ps.RETENTION_AUDIT_GROWTH_FLOOR):
        d = ps.definition(key)
        assert (d.approval, d.impact, d.scope_kind) == ("maker_checker", "high", "platform")


def test_deletions_count_only_what_is_deleted() -> None:
    counts = {
        "submission_redacted": 2,
        "submission_held": 7,
        "llm_call_purged": 3,
        "llm_call_held": 9,
        "placeholder_map_purged": 1,
        "membership_inbox_purged": 4,
        "trash_trip_purged": 5,
        "trash_kept_legal_hold": 8,
        "traveler_auto_archived": 6,
    }
    assert growth.deletions(counts) == 15
    assert growth.deletions({}) == 0
    # The due counts (the candidates) are never deletions, and the deletions never candidates.
    assert growth.deletions({**counts, "due_trash_trip": 99, "due_submission": 7}) == 15
    assert growth.candidates({**counts, "due_trash_trip": 99, "due_submission": 7}) == 106


def test_the_baseline_is_the_candidates_measure_with_a_fallback_for_older_rows() -> None:
    assert growth.baseline_count({"submission_redacted": 500, "due_submission": 40_000, "due_trash_task": 0}) == 40_000
    assert growth.baseline_count({"submission_redacted": 500, "trash_trip_purged": 2}) == 502, "a row before the fix"
    assert growth.baseline_count({}) == 0


# ── crm_lifecycle, one agency ────────────────────────────────────────────────────────────────────


def _agency_conn(previous: dict[str, Any] | None, due: dict[str, int] | None = None) -> ScriptedConn:
    conn = ScriptedConn().on("FROM crm.trip WHERE deleted_at", [{"id": t} for t in TRIPS])
    conn.on(DUE, due if due is not None else {"due_submission": 0, "due_trash_trip": len(TRIPS)})
    if previous is not None:
        conn.on(PREVIOUS, previous)
    return conn


def _ctx(conn: ScriptedConn, tenant: uuid.UUID = TENANT) -> LifecycleContext:
    return LifecycleContext(conn=conn, tenant_id=tenant, actor="job:crm_lifecycle", status="active")


@pytest.fixture
def erased(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, bool]]:
    calls: list[tuple[str, bool]] = []

    async def fake_erase(ctx: Any, kind: str, subject: uuid.UUID, *, dry_run: bool, **_: Any) -> dict[str, int]:
        calls.append((kind, dry_run))
        return {kind: 1}

    async def no_purge(ctx: Any, *, dry_run: bool) -> dict[str, int]:
        return {}

    monkeypatch.setattr(lifecycle_job.erase, "erase", fake_erase)
    monkeypatch.setattr(lifecycle_job.erase, "purge_expired", no_purge)
    return calls


@pytest.mark.asyncio
async def test_a_live_run_above_twice_the_previous_run_stops_and_deletes_nothing(
    erased: list[tuple[str, bool]],
) -> None:
    conn = _agency_conn({"dry_run": False, "counts": json.dumps({"trash_trip_purged": 1, "trash_kept_legal_hold": 9})})
    ctx = _ctx(conn)
    out = await lifecycle_job.run_agency(ctx, dry_run=False, keys=None, store=None, rule=growth.GrowthRule(2, 0))
    assert out == {
        "growth_stop": {
            "candidates_count": 3,
            "previous_count": 1,
            "allowed_count": 2,
            "floor_count": 0,
            "factor_count": 2,
            "mode": "baseline_live",
            "reason_code": "growth_stopped",
        }
    }
    assert erased == [], "only the count ran"
    assert not conn.sql("UPDATE crm.form_submission") and not conn.sql("auto_inactive")
    [(kind, dry, counts)] = conn.sql("INSERT INTO crm.lifecycle_run")
    assert (kind, dry) == ("crm_lifecycle_stopped", True) and json.loads(counts)["due_trash_trip"] == 3
    assert conn.sql(PREVIOUS) == [(TENANT, "crm_lifecycle")]
    assert [e.reason for e in ctx.audit_events] == ["growth_stopped"]


@pytest.mark.asyncio
async def test_a_live_run_within_twice_the_previous_run_deletes(erased: list[tuple[str, bool]]) -> None:
    conn = _agency_conn({"dry_run": False, "counts": {"trash_trip_purged": 2}})
    ctx = _ctx(conn)
    out = await lifecycle_job.run_agency(ctx, dry_run=False, keys=None, store=None, rule=growth.GrowthRule(2, 0))
    assert out["trash_trip_purged"] == 3 and "growth_stop" not in out
    assert erased == [("trip", False)] * 3
    [(kind, dry, counts)] = conn.sql("INSERT INTO crm.lifecycle_run")
    assert (kind, dry) == ("crm_lifecycle", False) and json.loads(counts)["due_trash_trip"] == 3, "the next baseline"
    assert [e.reason for e in ctx.audit_events] == ["applied"]


@pytest.mark.asyncio
async def test_the_first_live_run_compares_with_the_approved_dry_run(erased: list[tuple[str, bool]]) -> None:
    """Scope 4: the newest row of the agency is the DRY RUN the tech lead approved before turning the switch off."""
    approved_dry = {"dry_run": True, "counts": json.dumps({"trash_trip_purged": 3, "traveler_auto_archived": 40})}
    out = await lifecycle_job.run_agency(
        _ctx(_agency_conn(approved_dry)), dry_run=False, keys=None, store=None, rule=growth.GrowthRule(2, 0)
    )
    assert out["trash_trip_purged"] == 3
    # A DRY RUN of 1 approved, then 3 candidates: above 2x, stopped; the baseline names its source.
    small_dry = {"dry_run": True, "counts": json.dumps({"trash_trip_purged": 1})}
    out = await lifecycle_job.run_agency(
        _ctx(_agency_conn(small_dry)), dry_run=False, keys=None, store=None, rule=growth.GrowthRule(2, 0)
    )
    assert out["growth_stop"]["mode"] == "baseline_dry_run" and out["growth_stop"]["previous_count"] == 1


@pytest.mark.asyncio
async def test_an_agency_with_no_recorded_run_has_only_the_floor(erased: list[tuple[str, bool]]) -> None:
    stopped = await lifecycle_job.run_agency(
        _ctx(_agency_conn(None)), dry_run=False, keys=None, store=None, rule=growth.GrowthRule(2, 2)
    )
    assert stopped["growth_stop"]["mode"] == "baseline_none" and stopped["growth_stop"]["allowed_count"] == 2
    # The settings in force (no rule given): the default floor of 500 lets the 3 items through.
    ran = await lifecycle_job.run_agency(_ctx(_agency_conn(None)), dry_run=False, keys=None, store=None)
    assert ran["trash_trip_purged"] == 3


@pytest.mark.asyncio
async def test_a_dry_run_never_reads_the_previous_run(erased: list[tuple[str, bool]]) -> None:
    conn = _agency_conn({"dry_run": False, "counts": {}})
    out = await lifecycle_job.run_agency(_ctx(conn), dry_run=True, keys=None, store=None, rule=growth.GrowthRule(2, 0))
    assert out["trash_trip_purged"] == 3 and not conn.sql(PREVIOUS)
    assert erased == [("trip", True)] * 3
    [(_kind, dry, counts)] = conn.sql("INSERT INTO crm.lifecycle_run")
    assert dry is True and json.loads(counts)["due_trash_trip"] == 3, "a DRY RUN records the candidates it approves"


@pytest.mark.asyncio
async def test_a_surge_in_one_step_is_counted_whole_and_stops(erased: list[tuple[str, bool]]) -> None:
    """Review AA-1396: one step deletes at most BATCH per run, but its candidates are every item due. 100k form
    submissions due at once with a previous run of 0 stop at the default floor, though the step would only touch 500."""
    surge = {"due_submission": 100_000, "due_trash_trip": 0}
    batch = [{"submission_id": uuid.UUID(int=i), "held": False} for i in range(lifecycle_job.BATCH)]
    previous = {"dry_run": False, "counts": {"submission_redacted": 0, "due_submission": 0}}
    conn = _agency_conn(previous, surge).on("FROM crm.form_submission s", batch)
    out = await lifecycle_job.run_agency(_ctx(conn), dry_run=False, keys=None, store=None)
    stop = out["growth_stop"]
    assert (stop["candidates_count"], stop["previous_count"], stop["allowed_count"]) == (100_000, 0, 500)
    assert not conn.sql("UPDATE crm.form_submission") and not conn.sql("FROM crm.form_submission s")
    assert conn.sql(DUE) == [()], "the count takes no LIMIT"
    # A steady backlog in the same measure passes and deletes one batch: 60k due after a run that had 40k due.
    steady = {"dry_run": False, "counts": {"submission_redacted": 500, "due_submission": 40_000}}
    conn = _agency_conn(steady, {"due_submission": 60_000, "due_trash_trip": 0}).on("FROM crm.form_submission s", batch)
    out = await lifecycle_job.run_agency(_ctx(conn), dry_run=False, keys=None, store=None)
    assert out["submission_redacted"] == lifecycle_job.BATCH and out["due_submission"] == 60_000
    [(_ids,)] = conn.sql("UPDATE crm.form_submission")


@pytest.mark.asyncio
async def test_the_daily_run_stops_per_agency(monkeypatch: pytest.MonkeyPatch, erased: list[tuple[str, bool]]) -> None:
    """One agency above twice its previous run stops; the other one runs; the job result and the alert say so."""
    agencies = [type("A", (), {"tenant_id": t})() for t in (TENANT, OTHER)]
    conns = {
        TENANT: _agency_conn({"dry_run": False, "counts": {"trash_trip_purged": 1}}),
        OTHER: _agency_conn({"dry_run": False, "counts": {"trash_trip_purged": 2}}),
    }

    async def list_agencies(pool: Any) -> list[Any]:
        return agencies

    @asynccontextmanager
    async def tx(pool: Any, tenant_id: uuid.UUID, **_: Any):  # noqa: ANN202
        yield _ctx(conns[tenant_id], tenant_id)

    async def not_pilot(ctx: Any) -> bool:
        return False

    monkeypatch.setattr(lifecycle_job.registry, "agencies", list_agencies)
    monkeypatch.setattr(lifecycle_job, "lifecycle_tx", tx)
    monkeypatch.setattr(lifecycle_job, "is_pilot", not_pilot)
    approved(ps.RETENTION_LIFECYCLE_GROWTH_FLOOR, 0)
    result = await lifecycle_job.build_handler(dry_run=False)(object(), Job("j", "crm_lifecycle", {}, 1, 3))  # type: ignore[arg-type]
    assert result["growth_stopped_count"] == 1 and result["reason_code"] == "growth_stopped"
    assert result["growth_stopped_tenant_ids"] == [str(TENANT)]
    assert result["agency_count"] == 2 and result["trash_trip_purged_count"] == 3, "only OTHER's deletions count"
    check_payload(result, what="result")
    assert conns[TENANT].sql("INSERT INTO crm.lifecycle_run")[0][:2] == ("crm_lifecycle_stopped", True)
    assert conns[OTHER].sql("INSERT INTO crm.lifecycle_run")[0][:2] == ("crm_lifecycle", False)
    [alert] = ops_alerts.PENDING.drain()
    assert alert.check == "retention_growth_stopped" and alert.scope is not None
    assert alert.scope.startswith(f"crm_lifecycle:{TENANT}:")
    assert alert.details == {
        "kind": "crm_lifecycle",
        "tenant_id": str(TENANT),
        "candidates": "3",
        "previous": "1",
        "allowed": "2",
        "baseline": "baseline_live",
    }

    # A DRY RUN never stops (nothing is deleted) and reads no setting of the rule.
    result = await lifecycle_job.build_handler(dry_run=True)(object(), Job("j", "crm_lifecycle", {}, 1, 3))  # type: ignore[arg-type]
    assert result["growth_stopped_count"] == 0 and "reason_code" not in result
    assert ops_alerts.PENDING.drain() == []


# ── crm_audit_retention ──────────────────────────────────────────────────────────────────────────


def _actions(n: int, dry_run: bool) -> list[registry.PartitionAction]:
    return [
        registry.PartitionAction(f"audit_event_p2025{m:02d}", START, "would_drop" if dry_run else "dropped")
        for m in range(1, n + 1)
    ]


@pytest.fixture
def drops(monkeypatch: pytest.MonkeyPatch) -> list[bool]:
    calls: list[bool] = []

    async def drop(_pool: Any, *, dry_run: bool) -> list[registry.PartitionAction]:
        calls.append(dry_run)
        return _actions(2, dry_run)

    monkeypatch.setattr(registry, "drop_expired_partitions", drop)
    return calls


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("previous", "stop", "mode"),
    [
        (None, True, "baseline_none"),  # nothing recorded: the floor of 1 partition, 2 due
        ({"dry_run": False, "dropped_count": 0, "would_drop_count": 0}, True, "baseline_live"),
        ({"dry_run": False, "dropped_count": 1}, False, "baseline_live"),
        ({"dry_run": True, "would_drop_count": 2}, False, "baseline_dry_run"),  # the approved DRY RUN
    ],
)
async def test_the_audit_partition_drop_stops_above_twice_its_previous_run(
    drops: list[bool], previous: dict[str, Any] | None, stop: bool, mode: str
) -> None:
    pool = ScriptedConn()
    if previous is not None:
        pool.on("FROM crm.job", json.dumps(previous))
    actions, decision = await retention.drop_partitions(pool, dry=False)  # type: ignore[arg-type]
    assert decision is not None and decision.stop is stop and decision.result()["mode"] == mode
    assert drops == ([True] if stop else [True, False])
    assert {a.action for a in actions} == ({"would_drop"} if stop else {"dropped"})
    alerts = ops_alerts.PENDING.drain()
    assert [a.check for a in alerts] == (["retention_growth_stopped"] if stop else [])
    assert pool.sql("FROM crm.job") == [("crm_audit_retention", "growth_stopped")]


@pytest.mark.asyncio
async def test_a_stopped_audit_run_reports_the_stop_in_its_result(
    monkeypatch: pytest.MonkeyPatch, drops: list[bool]
) -> None:
    async def ensure(_pool: Any) -> int:
        return 0

    async def none(_pool: Any) -> list[registry.Agency]:
        return []

    monkeypatch.setattr(registry, "ensure_partitions", ensure)
    monkeypatch.setattr(registry, "agencies", none)
    pool = ScriptedConn().on("FROM crm.job", json.dumps({"dry_run": False, "dropped_count": 0}))
    result = await retention.build_handler(None, dry_run=False)(pool, Job("r", retention.KIND, {}, 1, 3))  # type: ignore[arg-type]
    assert result["dropped_count"] == 0 and result["would_drop_count"] == 2
    assert result["reason_code"] == "growth_stopped" and result["growth_stopped_count"] == 1
    assert (result["candidates_count"], result["previous_count"], result["allowed_count"]) == (2, 0, 1)
    check_payload(result, what="result")
    # The DRY RUN path never reads the previous run.
    dry_pool = ScriptedConn()
    result = await retention.build_handler(None, dry_run=True)(dry_pool, Job("r", retention.KIND, {}, 1, 3))  # type: ignore[arg-type]
    assert result["growth_stopped_count"] == 0 and "reason_code" not in result and not dry_pool.sql("FROM crm.job")
