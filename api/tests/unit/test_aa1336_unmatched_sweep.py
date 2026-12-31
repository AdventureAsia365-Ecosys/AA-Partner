"""AA-1336: old unmatched e-mail moves to the trash by itself, after a setting of 30 to 90 days.

A move is no deletion: it never counts for the growth stop, and one run moves at most half of the growth floor, so the
batch that comes due after the trash window never stops the agency's whole run. The Postgres proof is
tests/integration/test_aa1336_unmatched_sweep.py.
"""

from __future__ import annotations

import uuid
from typing import Any

import pytest

from app import platform_settings as ps
from app.errors import ServiceError
from app.lifecycle import growth, job, rules, trash
from app.platform_settings import service as registry
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import FakeVault, tenant_ctx
from tests.unit.test_lifecycle import ID, LATER, NOW, lifecycle_ctx

pytestmark = pytest.mark.asyncio


async def test_the_setting_is_90_days_and_takes_30_to_90_with_a_second_person() -> None:
    d = ps.definition(ps.RETENTION_UNMATCHED_MESSAGE_DAYS)
    assert (d.default_value, d.min_value, d.max_value, d.unit) == (90, 30, 90, "days")
    assert (d.scope_kind, d.impact, d.approval) == ("platform", "high", "maker_checker")
    for value in (30, 90):
        registry.check_value(d, value)
    for value in (29, 91):
        with pytest.raises(ServiceError):
            registry.check_value(d, value)


async def test_the_page_names_the_days_in_force(monkeypatch: pytest.MonkeyPatch) -> None:
    def shown() -> dict[str, Any]:
        return next(r for r in rules.rules_view() if r["code"] == "unmatched_messages")

    assert (shown()["window"], shown()["amount"], shown()["mechanism"]) == ("days", 90, "moved_to_trash")
    monkeypatch.setattr(ps, "get", lambda key, tenant_id=None: {ps.RETENTION_UNMATCHED_MESSAGE_DAYS: 45}[key])
    assert shown()["amount"] == 45, "read when the page asks, not at import"


@pytest.mark.parametrize(("floor", "cap"), [(500, 250), (501, 250), (100_000, 500), (1, 0), (0, 0)])
async def test_one_run_moves_at_most_half_of_the_growth_floor(floor: int, cap: int) -> None:
    assert job.sweep_cap(floor) == cap
    batch_later = growth.decide(cap, growth.Baseline.none(), growth.GrowthRule(2, floor))
    assert not batch_later.stop, "the batch comes due together after the trash window"


async def test_a_live_run_trashes_with_the_agency_window_and_names_each_item() -> None:
    ids = [uuid.UUID(int=n) for n in (1, 2)]
    conn = (
        ScriptedConn()
        .on("SELECT count(*)", 7)
        .on("SKIP LOCKED", [{"conversation_id": i} for i in ids])
        .on("SELECT trash_days", 14)
    )
    ctx = lifecycle_ctx(conn)
    counts = await job._sweep_unmatched(ctx, dry_run=False, cap=2)
    assert counts == {"unmatched_waiting": 7, "unmatched_trashed": 2}
    [args] = conn.sql("UPDATE crm.conversation")
    assert args == (ids, "job:crm_lifecycle", 14)
    assert [(e.action, e.object_kind, e.object_id, e.reason) for e in ctx.audit_events] == [
        ("delete", "conversation", str(i), "to_trash") for i in ids
    ]


async def test_a_dry_run_only_counts() -> None:
    conn = ScriptedConn().on("SELECT count(*)", 7)
    ctx = lifecycle_ctx(conn)
    assert await job._sweep_unmatched(ctx, dry_run=True, cap=2) == {"unmatched_waiting": 7, "unmatched_trashed": 2}
    assert not conn.sql("SKIP LOCKED") and not conn.sql("UPDATE") and not ctx.audit_events


async def test_a_backlog_is_no_candidate_of_the_growth_stop() -> None:
    counts = {"unmatched_waiting": 40_000, "unmatched_trashed": 250}
    assert growth.candidates(counts) == growth.deletions(counts) == 0
    assert "conversation_id" not in job.DUE_SQL and "unmatched" not in job.DUE_SQL


async def test_the_trash_answers_a_page_and_the_total() -> None:
    row = {"kind": "conversation", "id": ID, "label": "email", "label_enc": None, "deleted_at": NOW}
    row |= {"deleted_by": job.ACTOR, "purge_after": LATER, "total": 612}
    conn = ScriptedConn().on("UNION ALL", [row])
    got = await trash.list_trash(tenant_ctx(conn), FakeVault(), 200)  # type: ignore[arg-type]
    assert conn.sql("UNION ALL") == [(None, trash.MAX_LIST, 200)]
    assert (len(got["items"]), got["total"], got["offset"], got["limit"]) == (1, 612, 200, trash.MAX_LIST)
    assert job.ACTOR.startswith("job:") and "LIKE 'job:%'" in trash.LIST_SQL  # what the job moved comes last


async def test_a_trash_page_past_the_end_answers_the_first_page() -> None:
    conn = ScriptedConn()
    got = await trash.list_trash(tenant_ctx(conn), FakeVault(), 400)  # type: ignore[arg-type]
    assert [args[2] for args in conn.sql("UNION ALL")] == [400, 0]
    assert (got["items"], got["total"], got["offset"]) == ([], 0, 0)
