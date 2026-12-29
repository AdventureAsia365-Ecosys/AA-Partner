"""AA-1340: ``GET /crm/staff/v1/today`` without a database: who may ask, which rows each group gets, the row shape, the
link and band rules, and what the log line holds. The counts on real rows:
tests/integration/test_aa1340_staff_today_db.py."""

from __future__ import annotations

import datetime as dt
import logging
import re
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app import staff_today
from app.auth.route_guard import Caller
from app.booking import extra_nights
from app.errors import Conflict, Forbidden, NotFound
from app.main import create_app
from app.ops_release import staff as ops_staff
from app.routers import staff_ops as staff_ops_router
from app.routers import staff_today as router
from app.support import sessions
from tests.tokens import LocalPools

URL = "/crm/staff/v1/today"
OPS_ROWS = ["releases.missing", "extra_nights", "releases.withdrawn"]
KEYS = {"id", "kind", "band", "count", "href", "oldest_at", "due_at"}
AGENCY = uuid.UUID("00000000-0000-4000-8000-000000000001")
SKIPPED = uuid.UUID("00000000-0000-4000-8000-000000000002")
TODAY = dt.date(2026, 12, 29)
AT = dt.datetime(2026, 12, 28, 9, 0, tzinfo=dt.UTC)


@pytest.fixture(scope="module")
def pools() -> LocalPools:
    return LocalPools()


@pytest.fixture
def walks(monkeypatch: pytest.MonkeyPatch) -> list[Any]:
    """The two counters replaced: which were asked, with which arguments."""
    asked: list[Any] = []

    async def pool(_request: Any) -> object:
        return object()

    async def ops_counts(_pool: Any, _caller: Caller) -> ops_staff.OpsCounts:
        asked.append("ops")
        return ops_staff.OpsCounts(missing=4711, missing_late=True, missing_due=TODAY, agencies=2)

    async def support_counts(_pool: Any, _caller: Caller, *, grants: bool) -> sessions.SupportCounts:
        asked.append(("support", grants))
        return sessions.SupportCounts(mine=1, mine_agency=AGENCY, agencies=3)

    monkeypatch.setattr(router, "request_pool", pool)
    monkeypatch.setattr(ops_staff, "today_counts", ops_counts)
    monkeypatch.setattr(sessions, "today_counts", support_counts)
    return asked


def _get(pools: LocalPools, token: str | None, url: str = URL) -> Any:
    settings = pools.settings()
    with TestClient(create_app(settings, verifier=pools.verifier(settings))) as client:
        return client.get(url, headers={"Authorization": f"Bearer {token}"} if token else {})


@pytest.mark.parametrize(
    ("groups", "ids", "asked"),
    [
        (["crm-ops"], [*OPS_ROWS, "sessions.mine"], ["ops", ("support", False)]),
        (["crm-support"], ["support.waiting", "sessions.mine"], [("support", True)]),
        (
            ["crm-ops", "crm-support"],
            [*OPS_ROWS, "support.waiting", "sessions.mine"],
            ["ops", ("support", True)],
        ),
    ],
)
def test_each_group_gets_only_its_rows(
    pools: LocalPools, walks: list[Any], groups: list[str], ids: list[str], asked: list[Any]
) -> None:
    res = _get(pools, pools.crm_staff(groups))
    assert res.status_code == 200, res.text
    body = res.json()
    assert set(body) == {"contract", "generated_at", "rows"} and body["contract"] == "crm.staff_today.v1"
    assert [r["id"] for r in body["rows"]] == ids and walks == asked
    assert all(set(r) == KEYS for r in body["rows"])


def test_other_callers_are_refused_before_any_count(pools: LocalPools, walks: list[Any]) -> None:
    assert _get(pools, None).status_code == 401
    for token in (pools.partner_web(), pools.cis_admin(), pools.crm_staff([]), pools.crm_staff(["cis-admin"])):
        assert _get(pools, token).status_code == 403
    assert walks == []


def test_the_log_line_holds_no_count_and_no_link(
    pools: LocalPools, walks: list[Any], caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.INFO, logger="app.staff_today"):
        assert _get(pools, pools.crm_staff(["crm-ops"])).status_code == 200
    [line] = [r.getMessage() for r in caplog.records if r.name == "app.staff_today"]
    assert line.startswith("crm_staff_today ms=") and line.endswith("agencies=3 rows=4")
    assert not re.search(r"\b4711\b", line) and str(AGENCY) not in line


def test_the_board_view_is_one_of_two_and_replaces_the_window(
    pools: LocalPools, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen: list[dict[str, Any]] = []

    async def pool(_request: Any) -> object:
        return object()

    async def board(_pool: Any, _caller: Caller, **kw: Any) -> dict[str, Any]:
        seen.append({k: kw[k] for k in ("horizon_days", "view")})
        return {}

    monkeypatch.setattr(staff_ops_router, "request_pool", pool)
    monkeypatch.setattr(ops_staff, "board", board)
    url, token = "/crm/staff/v1/ops-releases", pools.crm_staff(["crm-ops"])
    for query in ("", "?days=30", "?days=30&view=missing", "?view=withdrawn"):
        assert _get(pools, token, url + query).status_code == 200
    assert _get(pools, token, f"{url}?view=everything").status_code == 422
    assert _get(pools, pools.crm_staff(["crm-support"]), f"{url}?view=missing").status_code == 403
    assert seen == [
        {"horizon_days": None, "view": None},
        {"horizon_days": 30, "view": None},
        {"horizon_days": None, "view": "missing"},
        {"horizon_days": None, "view": "withdrawn"},
    ]


# ── The walks, on scripted agencies ──────────────────────────────────────────────────────────────


def _caller() -> Caller:
    return Caller("staff", "workforce", "crm-staff", "https://issuer.example.test", str(AGENCY), ("crm-ops",))


def _agencies(monkeypatch: pytest.MonkeyPatch, module: Any, *ids: uuid.UUID) -> None:
    async def listed(_pool: Any) -> list[Any]:
        return [SimpleNamespace(tenant_id=i) for i in ids]

    monkeypatch.setattr(module.registry, "agencies", listed)


@pytest.mark.parametrize("refusal", [NotFound("release_not_found"), Forbidden("e2e_synthetic_only")])
@pytest.mark.asyncio
async def test_a_skipped_agency_does_not_fail_the_ops_counts(
    monkeypatch: pytest.MonkeyPatch, refusal: Exception
) -> None:
    class Conn:
        async def fetchrow(self, sql: str, *args: Any) -> dict[str, Any]:
            if sql == ops_staff.MISSING_COUNT_SQL:
                assert args[:2] == (TODAY, TODAY + dt.timedelta(days=21))
                return {"n": 2, "due": TODAY - dt.timedelta(days=1)}
            return {"n": 1, "oldest": AT}

    @asynccontextmanager
    async def tx(_pool: Any, _caller: Caller, tenant_id: uuid.UUID) -> AsyncIterator[Any]:
        if tenant_id == SKIPPED:
            raise refusal
        yield SimpleNamespace(conn=Conn())

    async def today(_ctx: Any) -> dt.date:
        return TODAY

    async def nights(_ctx: Any) -> tuple[int, None]:
        return 0, None

    _agencies(monkeypatch, ops_staff, SKIPPED, AGENCY)
    monkeypatch.setattr(ops_staff, "ops_tx", tx)
    monkeypatch.setattr(ops_staff.service, "today", today)
    monkeypatch.setattr(extra_nights, "open_count", nights)
    got = await ops_staff.today_counts(object(), _caller())
    assert got == ops_staff.OpsCounts(
        missing=2, missing_late=True, missing_due=TODAY - dt.timedelta(days=1), withdrawn=1, withdrawn_oldest=AT,
        agencies=1,
    )  # fmt: skip


@pytest.mark.parametrize("refusal", [NotFound("x"), Conflict("tenant_status", "x"), Forbidden("e2e_synthetic_only")])
@pytest.mark.asyncio
async def test_a_skipped_agency_does_not_fail_the_support_counts(
    monkeypatch: pytest.MonkeyPatch, refusal: Exception
) -> None:
    later = AT + dt.timedelta(hours=8)

    class Conn:
        async def fetchrow(self, _sql: str, *_args: Any) -> dict[str, Any]:
            raise AssertionError("a grant was read for a caller without crm-support")

        async def fetch(self, _sql: str, *_args: Any) -> list[dict[str, Any]]:
            return [{"kind": k, "started_at": AT, "expires_at": later} for k in ("support", "breakglass")]

    @asynccontextmanager
    async def tx(_pool: Any, tenant_id: uuid.UUID, **_kw: Any) -> AsyncIterator[Any]:
        if tenant_id == SKIPPED:
            raise refusal
        yield SimpleNamespace(conn=Conn(), status="locked")

    _agencies(monkeypatch, sessions, SKIPPED, AGENCY)
    monkeypatch.setattr(sessions, "staff_tx", tx)
    got = await sessions.today_counts(object(), _caller(), grants=False)
    # Locked: the support session is not usable, the break-glass one is.
    assert got == sessions.SupportCounts(mine=1, mine_oldest=AT, mine_due=later, mine_agency=AGENCY, agencies=1)


def test_rows_with_nothing_waiting_have_no_time() -> None:
    rows = [
        *staff_today.ops_rows(ops_staff.OpsCounts()),
        *staff_today.support_rows(sessions.SupportCounts(), grants=True),
    ]
    assert {(r["count"], r["oldest_at"], r["due_at"]) for r in rows} == {(0, None, None)}
    assert [r["band"] for r in rows] == ["due_today", "do", "watch", "do", "do"]
