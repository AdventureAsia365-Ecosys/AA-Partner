"""AA-1340: ``GET /crm/staff/v1/today`` without a database: who may ask, which rows each group gets, the row shape, the
link and band rules, what the one database read is asked for, how its rows add up, and what the log line holds. The
counts on real rows: tests/integration/test_aa1340_staff_today_db.py."""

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

from app import staff_counts, staff_today
from app.auth.route_guard import Caller
from app.errors import Forbidden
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
OTHER = uuid.UUID("00000000-0000-4000-8000-000000000002")
TODAY = dt.date(2026, 12, 29)
AT = dt.datetime(2026, 12, 28, 9, 0, tzinfo=dt.UTC)


@pytest.fixture(scope="module")
def pools() -> LocalPools:
    return LocalPools()


@pytest.fixture
def reads(monkeypatch: pytest.MonkeyPatch) -> list[Any]:
    """The database read replaced: which surfaces were asked for."""
    asked: list[Any] = []

    async def pool(_request: Any) -> object:
        return object()

    async def read(_pool: Any, _caller: Caller, *, ops: bool, grants: bool) -> list[Any]:
        asked.append((ops, grants))
        late = _row(missing=4711, missing_due=TODAY - dt.timedelta(days=1), support_sessions=1,
                    support_oldest=AT, support_due=LATER)  # fmt: skip
        return [late, _row(OTHER), _row(OTHER)]

    monkeypatch.setattr(router, "request_pool", pool)
    monkeypatch.setattr(staff_counts, "read", read)
    return asked


def _get(pools: LocalPools, token: str | None, url: str = URL) -> Any:
    settings = pools.settings()
    with TestClient(create_app(settings, verifier=pools.verifier(settings))) as client:
        return client.get(url, headers={"Authorization": f"Bearer {token}"} if token else {})


@pytest.mark.parametrize(
    ("groups", "ids", "asked"),
    [
        (["crm-ops"], [*OPS_ROWS, "sessions.mine"], (True, False)),
        (["crm-support"], ["support.waiting", "sessions.mine"], (False, True)),
        (
            ["crm-ops", "crm-support"],
            [*OPS_ROWS, "support.waiting", "sessions.mine"],
            (True, True),
        ),
    ],
)
def test_each_group_gets_only_its_rows(
    pools: LocalPools, reads: list[Any], groups: list[str], ids: list[str], asked: tuple[bool, bool]
) -> None:
    res = _get(pools, pools.crm_staff(groups))
    assert res.status_code == 200, res.text
    body = res.json()
    assert set(body) == {"contract", "generated_at", "rows"} and body["contract"] == "crm.staff_today.v1"
    assert [r["id"] for r in body["rows"]] == ids and reads == [asked]
    assert all(set(r) == KEYS for r in body["rows"])


def test_other_callers_are_refused_before_any_count(pools: LocalPools, reads: list[Any]) -> None:
    assert _get(pools, None).status_code == 401
    for token in (pools.partner_web(), pools.cis_admin(), pools.crm_staff([]), pools.crm_staff(["cis-admin"])):
        assert _get(pools, token).status_code == 403
    assert reads == []


def test_the_log_line_holds_no_count_and_no_link(
    pools: LocalPools, reads: list[Any], caplog: pytest.LogCaptureFixture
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


# ── The read and the adding up, on scripted rows ─────────────────────────────────────────────────

LATER = AT + dt.timedelta(hours=8)


def _row(agency: uuid.UUID = AGENCY, status: str = "active", **over: Any) -> dict[str, Any]:
    empty = {
        "agency_id": agency, "agency_status": status, "local_day": TODAY,
        "missing": 0, "missing_due": None, "withdrawn": 0, "withdrawn_oldest": None,
        "extra_nights": 0, "extra_nights_oldest": None,
        "waiting": 0, "waiting_oldest": None, "waiting_due": None,
        "support_sessions": 0, "support_oldest": None, "support_due": None,
        "breakglass_sessions": 0, "breakglass_oldest": None, "breakglass_due": None,
    }  # fmt: skip
    assert set(over) <= set(empty)
    return {**empty, **over}


class _Pool:
    """One connection that records the statements and the transactions it is asked for."""

    def __init__(self) -> None:
        self.calls: list[tuple[Any, ...]] = []

    @asynccontextmanager
    async def acquire(self) -> AsyncIterator[Any]:
        yield self

    @asynccontextmanager
    async def transaction(self, **kw: Any) -> AsyncIterator[None]:
        self.calls.append(("transaction", kw))
        yield

    async def fetch(self, sql: str, *args: Any) -> list[Any]:
        self.calls.append((sql, *args))
        return []


def _caller(sub: str = str(AGENCY), *, e2e: bool = False) -> Caller:
    return Caller("staff", "workforce", "crm-staff", "https://issuer.example.test", sub, ("crm-ops",),
                  e2e_synthetic_only=e2e)  # fmt: skip


@pytest.fixture
def registered(monkeypatch: pytest.MonkeyPatch) -> None:
    async def listed(_pool: Any) -> list[Any]:
        return [SimpleNamespace(tenant_id=i) for i in (OTHER, AGENCY)]

    monkeypatch.setattr(staff_counts.registry, "agencies", listed)


@pytest.mark.parametrize("e2e", [False, True])
@pytest.mark.parametrize("grants", [False, True])
@pytest.mark.parametrize("ops", [False, True])
@pytest.mark.asyncio
async def test_a_surface_the_caller_does_not_hold_gets_no_status(
    registered: None, ops: bool, grants: bool, e2e: bool
) -> None:
    pool = _Pool()
    assert await staff_counts.read(pool, _caller(e2e=e2e), ops=ops, grants=grants) == []
    [transaction, (sql, agencies, ops_in, sessions_in, grants_in, iss, sub, synthetic_only, due_days, _past, zone)] = (
        pool.calls
    )
    assert transaction == ("transaction", {"readonly": True}) and sql == staff_counts.COUNTS_SQL
    assert agencies == [OTHER, AGENCY]
    assert set(ops_in) == ({"active", "locked"} if ops else set())
    assert set(sessions_in) == {"active", "locked"}
    assert set(grants_in) == ({"active"} if grants else set())
    assert (iss, sub, synthetic_only) == ("https://issuer.example.test", str(AGENCY), e2e)
    assert (due_days, zone) == (21, "Asia/Ho_Chi_Minh")


@pytest.mark.asyncio
async def test_a_sub_that_is_no_staff_id_is_refused_before_any_read(registered: None) -> None:
    pool = _Pool()
    with pytest.raises(Forbidden, match="staff_identity_invalid"):
        await staff_counts.read(pool, _caller("not a sub"), ops=True, grants=True)
    assert pool.calls == []


def test_the_ops_counts_add_up_and_late_is_each_agencys_own_day() -> None:
    day = dt.timedelta(days=1)
    # Due on the 29th: today where it is the 29th, late where it is already the 30th.
    on_time = _row(missing=2, missing_due=TODAY, withdrawn=1, withdrawn_oldest=LATER)
    ahead = _row(OTHER, local_day=TODAY + day, missing=1, missing_due=TODAY, withdrawn=2, withdrawn_oldest=AT,
                 extra_nights=3, extra_nights_oldest=AT)  # fmt: skip
    assert ops_staff.today_counts([on_time]) == ops_staff.OpsCounts(
        missing=2, missing_late=False, missing_due=TODAY, withdrawn=1, withdrawn_oldest=LATER
    )
    assert ops_staff.today_counts([on_time, ahead, _row()]) == ops_staff.OpsCounts(
        missing=3, missing_late=True, missing_due=TODAY, extra_nights=3, extra_nights_oldest=AT, withdrawn=3,
        withdrawn_oldest=AT,
    )  # fmt: skip
    # A late agency's day is shown even when another agency's day is earlier but not late there.
    behind = _row(local_day=TODAY - 2 * day, missing=1, missing_due=TODAY - day)
    assert ops_staff.today_counts([behind, ahead]).missing_due == TODAY
    assert ops_staff.today_counts([]) == ops_staff.OpsCounts()


def test_the_support_counts_add_up_and_a_lock_leaves_break_glass_only() -> None:
    held = {
        "support_sessions": 1, "support_oldest": AT, "support_due": LATER,
        "breakglass_sessions": 1, "breakglass_oldest": LATER, "breakglass_due": LATER,
    }  # fmt: skip
    waits = _row(OTHER, waiting=1, waiting_oldest=AT, waiting_due=LATER)
    assert sessions.today_counts([_row(**held), waits]) == sessions.SupportCounts(
        waiting=1, waiting_oldest=AT, waiting_due=LATER, mine=2, mine_oldest=AT, mine_due=LATER, mine_agency=AGENCY
    )
    # Locked: the support session is not usable, the break-glass one is.
    assert sessions.today_counts([_row(status="locked", **held)]) == sessions.SupportCounts(
        mine=1, mine_oldest=LATER, mine_due=LATER, mine_agency=AGENCY
    )
    # Two agencies: no single one to link to.
    two = sessions.today_counts([_row(**held), _row(OTHER, **held)])
    assert (two.mine, two.mine_agency) == (4, None)
    assert sessions.today_counts([]) == sessions.SupportCounts()


def test_rows_with_nothing_waiting_have_no_time() -> None:
    rows = [
        *staff_today.ops_rows(ops_staff.OpsCounts()),
        *staff_today.support_rows(sessions.SupportCounts(), grants=True),
    ]
    assert {(r["count"], r["oldest_at"], r["due_at"]) for r in rows} == {(0, None, None)}
    assert [r["band"] for r in rows] == ["due_today", "do", "watch", "do", "do"]
