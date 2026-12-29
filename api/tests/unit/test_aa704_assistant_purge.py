"""AA-704 slice 3: the purge of old assistant questions and the staff view of the assistant, without a database.

- The purge counts only while its switch or the Terraform floor is on, both on by default; the schedule queues one run a
  day, due now, with nothing in the payload that could ask for a live run.
- ``GET /crm/staff/v1/assistant/usage`` is a GET for ``crm-ops`` only: every other group, a partner token and a CIS
  admin token are refused by the API. Its query takes a month and a grouping, nothing else.
- The staff view's SQL selects no text, member, page or trip.
The Postgres proof is ``tests/integration/test_aa704_assistant_purge_db.py``.
"""

from __future__ import annotations

import datetime as dt
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app import platform_settings as ps
from app.assistant import purge, staff_view
from app.jobs import queue
from app.jobs.kinds import ASSISTANT_PURGE, DEPLOY_GATE_EXEMPT
from app.jobs.payload_guard import check_payload
from app.lifecycle import growth
from app.main import create_app
from tests.tokens import LocalPools

PATH = "/crm/staff/v1/assistant/usage"
COUNTED = {"retention_days": 90, "candidates_count": 9, "dry_run": True}


@pytest.fixture(scope="module")
def pools() -> LocalPools:
    return LocalPools()


@pytest.fixture
def client(pools: LocalPools) -> Iterator[TestClient]:
    settings = pools.settings()
    with TestClient(create_app(settings, verifier=pools.verifier(settings))) as c:
        yield c


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


# ── the switch and the schedule ────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize(("floor", "switch", "dry"), [(True, True, True), (True, False, True), (False, True, True),
                                                      (False, False, False)])  # fmt: skip
def test_both_keys_must_be_off_for_a_live_run(
    monkeypatch: pytest.MonkeyPatch, floor: bool, switch: bool, dry: bool
) -> None:
    monkeypatch.setattr(ps, "get", lambda key, tenant_id=None: switch)
    assert ps.flag(ps.dry_run(floor, ps.ASSISTANT_PURGE_DRY_RUN)) is dry


def test_the_switch_is_seeded_on_with_a_second_approver() -> None:
    d = ps.definition(ps.ASSISTANT_PURGE_DRY_RUN)
    assert (d.default_value, d.approval, d.scope_kind) == (True, "maker_checker", "platform")


class _Queue:
    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.rows: list[tuple[str, dict[str, Any], str]] = []
        monkeypatch.setattr(queue, "enqueue", self._enqueue)
        monkeypatch.setattr(queue, "prune", self._prune)

    async def _enqueue(self, _pool: Any, kind: str, payload: dict[str, Any], **kw: Any) -> str:
        self.rows.append((kind, payload, kw["idempotency_key"]))
        assert "run_after" not in kw  # due now, never ahead
        return "job"

    async def _prune(self, *_a: Any) -> None:
        return None


@pytest.mark.asyncio
async def test_one_run_a_day_from_the_retention_hour(monkeypatch: pytest.MonkeyPatch) -> None:
    rows = _Queue(monkeypatch).rows
    clock = [dt.datetime(2027, 3, 1, 17, 59, tzinfo=dt.UTC)]
    hook = purge.DailyAssistantPurge(18, lambda: clock[0])
    assert await hook(None) is None  # type: ignore[arg-type]
    for hour, day in ((18, 1), (23, 1), (3, 2), (18, 2)):
        clock[0] = dt.datetime(2027, 3, day, hour, tzinfo=dt.UTC)
        await hook(None)  # type: ignore[arg-type]
    assert rows == [
        (ASSISTANT_PURGE, {"purpose": "daily_schedule"}, f"{ASSISTANT_PURGE}:schedule:2027-03-01"),
        (ASSISTANT_PURGE, {"purpose": "daily_schedule"}, f"{ASSISTANT_PURGE}:schedule:2027-03-02"),
    ]
    assert ASSISTANT_PURGE not in DEPLOY_GATE_EXEMPT
    with pytest.raises(ValueError):
        purge.DailyAssistantPurge(24)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("last", "candidates", "reason"),
    [
        (None, 500, purge.NOT_COUNTED),
        (None, 501, growth.STOP_REASON),  # also when the baseline left the job history during a stop
        ({"retention_days": 30, "candidates_count": 9, "dry_run": True}, 1, purge.NOT_COUNTED),
        ({"retention_days": 30, "candidates_count": 900, "dry_run": True}, 501, growth.STOP_REASON),  # a new window
        # a run that failed in every agency counted nothing; one that read some agencies did
        ({**COUNTED, "candidates_count": 0, "failed_count": 2, "agency_count": 0}, 1, purge.NOT_COUNTED),
        ({**COUNTED, "candidates_count": 0, "failed_count": 2, "agency_count": 0}, 501, growth.STOP_REASON),
        ({**COUNTED, "failed_count": 1, "agency_count": 1}, 500, None),
        ({"retention_days": 90, "candidates_count": 9, "dry_run": True}, 500, None),
        ({"retention_days": 90, "candidates_count": 9, "dry_run": True}, 501, growth.STOP_REASON),
        ({"retention_days": 90, "candidates_count": 400, "dry_run": False}, 800, None),
        ({"retention_days": 90, "candidates_count": 400, "dry_run": False}, 801, growth.STOP_REASON),
    ],
)
async def test_what_lets_a_live_run_delete(
    monkeypatch: pytest.MonkeyPatch, last: dict[str, Any] | None, candidates: int, reason: str | None
) -> None:
    """A counted run of the same window first, then the growth stop (factor 2, floor 500)."""

    async def last_result(_pool: Any, kind: str, *, skip_reason_code: str) -> dict[str, Any] | None:
        assert (kind, skip_reason_code) == (ASSISTANT_PURGE, growth.STOP_REASON)
        return last

    monkeypatch.setattr(queue, "last_result", last_result)
    out = await purge._decide(None, 90, candidates)  # type: ignore[arg-type]
    assert out.get("reason_code") == reason
    check_payload(out)


@pytest.mark.asyncio
async def test_a_process_that_never_read_its_settings_does_not_run(monkeypatch: pytest.MonkeyPatch) -> None:
    """The compiled defaults say dry run: their count would pass for a person's approval of a surge."""

    class NoDatabase:
        def acquire(self, **_kw: Any) -> Any:
            raise OSError("down")

    async def count(*_a: Any) -> dict[Any, Any]:
        raise AssertionError("counted")

    monkeypatch.setattr(ps.READER, "_snapshot", None)
    monkeypatch.setattr(ps.READER, "_loaded_at", ps.READER._loaded_at)
    monkeypatch.setattr(ps.READER, "last_error", None)
    monkeypatch.setattr(purge, "_count", count)
    run = purge.build_handler(dry_run=True)
    with pytest.raises(purge.SettingsNotRead):
        await run(NoDatabase(), None)  # type: ignore[arg-type]
    monkeypatch.setattr(ps.READER, "_snapshot", {})  # a last good read is enough
    with pytest.raises(AssertionError, match="counted"):
        await run(NoDatabase(), None)  # type: ignore[arg-type]


# ── the staff route ────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("groups", [["crm-support"], ["cis-admin"], ["crm-platform-admin"], ["cis-support"], []])
def test_staff_without_crm_ops_is_403(client: TestClient, pools: LocalPools, groups: list[str]) -> None:
    assert client.get(PATH, headers=_bearer(pools.crm_staff(groups))).status_code == 403


def test_a_partner_or_cis_token_is_refused_and_no_token_is_401(client: TestClient, pools: LocalPools) -> None:
    assert client.get(PATH, headers=_bearer(pools.partner_web())).status_code == 403
    assert client.get(PATH, headers=_bearer(pools.cis_admin())).status_code == 403
    assert client.get(PATH).status_code == 401


def test_crm_ops_passes_and_the_route_only_reads(client: TestClient, pools: LocalPools) -> None:
    ops = _bearer(pools.crm_staff(["crm-ops"]))
    for query in ("", "?month=2026-12", "?month=2026-12&by=day"):
        res = client.get(PATH + query, headers=ops)
        assert (res.status_code, res.json()["detail"]) == (503, "database_not_configured")
    for query in ("?month=2026-13", "?month=0000-01", "?month=2026-12-01", "?by=member"):
        assert client.get(PATH + query, headers=ops).status_code == 422, query
    assert set(client.app.openapi()["paths"][PATH]) == {"get"}  # type: ignore[attr-defined]


def test_months() -> None:
    assert staff_view.month_of("2026-12") == dt.date(2026, 12, 1)
    assert staff_view.month_of(None, dt.datetime(2027, 1, 31, 23, tzinfo=dt.UTC)) == dt.date(2027, 1, 1)
    assert [staff_view.next_month(dt.date(2026, m, 1)) for m in (1, 12)] == [dt.date(2026, 2, 1), dt.date(2027, 1, 1)]


def test_the_view_selects_no_text_and_nobody() -> None:
    for word in ("_enc", "member", "trip", "page", "topic", "tools", "chunk", "*)  AS"):
        assert word not in staff_view.USAGE_SQL
