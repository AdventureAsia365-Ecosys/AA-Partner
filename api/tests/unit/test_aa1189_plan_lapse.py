"""AA-1189 D6: the CRM plan lapse (app.plan_lapse) and its enforcement in tenant_tx().

- The state: grace while ``now < crm_lapsed_at + crm.plan.lapse_grace_days``, ended after it (0 days: ended at once);
  the grace days and the renewal message are the agency's own setting values first, then the platform's.
- tenant_tx(): an ended lapse is refused 403 ``crm_not_entitled`` before the route's work and before the
  permission matrix, with a committed ``denied`` audit event; a ``lapsed_ok`` route passes and sees the lapse; a
  grace lapse and a live plan (no lapse row) pass on every route.
- Routes (TestClient): past grace a sample of agency routes answers 403 ``crm_not_entitled``; ``/me`` answers 200
  with ``plan_lapse`` (state ended) and the data export list stays reachable; in grace ``/me`` says grace and the
  routes work.
- The exempt routes in app.plan_lapse.EXEMPT_ROUTES are exactly the routes that pass ``lapsed_ok=True``.
- CIS down: the check never calls CIS (no CIS client is imported by the module; the enforcement runs with no CIS
  configured), so the last projection stands.
"""

from __future__ import annotations

import ast
import datetime as dt
import uuid
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app import plan_lapse
from app import platform_settings as ps
from app.cis import entitlement_feed as feed
from app.errors import Forbidden
from app.main import create_app
from app.permissions import Action
from app.platform_settings.reader import _Row
from app.tenancy import tenant_tx
from tests.tokens import LocalPools
from tests.unit.fakes import ScriptedConn
from tests.unit.test_entitlement_feed import pool as feed_pool
from tests.unit.test_tenancy import CALLER, MEMBER, TENANT, FakeDatabase

API = Path(__file__).resolve().parents[2]
LAPSE = "AND e.crm_lapsed_at IS NOT NULL"
NOW = dt.datetime(2026, 12, 10, 12, 0, tzinfo=dt.UTC)


@pytest.fixture(autouse=True)
def _settings() -> Any:
    ps.invalidate()
    ps.READER._snapshot = {}
    yield
    ps.invalidate()
    ps.READER._snapshot = None


def approved(key: str, value: Any) -> None:
    ps.READER._snapshot[(key, None)] = _Row(value=value, version=2)  # type: ignore[index]


def _conn(lapsed_days_ago: float | None, role: str = "owner") -> ScriptedConn:
    conn = ScriptedConn()
    conn.on("FROM crm.tenant WHERE", "active")
    conn.on("FROM crm.member", {"member_id": MEMBER, "role": role})
    conn.on("SELECT display_name, default_locale", {"display_name": "Sen Vàng Travel", "default_locale": "en"})
    if lapsed_days_ago is not None:
        conn.on(LAPSE, {"crm_lapsed_at": NOW - dt.timedelta(days=lapsed_days_ago), "db_now": NOW})
    return conn


# ── the state ───────────────────────────────────────────────────────────────────────────────────────────────────


def test_grace_then_ended_by_the_database_clock() -> None:
    ended_at = NOW - dt.timedelta(days=3)
    grace = plan_lapse.lapse_of(ended_at, NOW, 7, {"en": "x", "vi": "y"})
    assert (grace.state, grace.ended, grace.grace_ends_at) == ("grace", False, ended_at + dt.timedelta(days=7))
    assert plan_lapse.lapse_of(ended_at, NOW, 3, {}).state == "ended"  # exactly at the end: ended
    assert plan_lapse.lapse_of(NOW, NOW, 0, {}).state == "ended"  # 0 days: the CRM closes as soon as the plan ends
    assert grace.payload() == {
        "state": "grace",
        "lapsed_at": ended_at.isoformat(),
        "grace_ends_at": (ended_at + dt.timedelta(days=7)).isoformat(),
        "renew_message": {"en": "x", "vi": "y"},
    }


def test_the_renewal_message_falls_back_to_english() -> None:
    assert plan_lapse.renew_message_of({"en": "  Call   us. ", "vi": ""}) == {"en": "Call us.", "vi": "Call us."}
    assert plan_lapse.renew_message_of(None) == {"en": "", "vi": ""}
    assert plan_lapse.grace_days_of(7) == 7 and plan_lapse.grace_days_of(-1) == 0


@pytest.mark.asyncio
async def test_read_uses_the_settings_only_for_an_agency_whose_plan_ended() -> None:
    live = _conn(None)
    assert await plan_lapse.read(live, TENANT) is None
    assert live.sql("FROM crm.setting_value") == []  # no settings read for a live plan
    assert (await plan_lapse.read(_conn(5), TENANT)).state == "grace"  # the compiled default: 7 days
    approved(ps.PLAN_LAPSE_GRACE_DAYS, 3)
    approved(ps.PLAN_RENEW_MESSAGE, {"en": "Ask your account manager.", "vi": "Hỏi người phụ trách."})
    lapse = await plan_lapse.read(_conn(5), TENANT)
    assert lapse.state == "ended" and lapse.renew_message["vi"] == "Hỏi người phụ trách."


def test_the_compiled_defaults() -> None:
    assert ps.get(ps.PLAN_LAPSE_GRACE_DAYS) == 7
    message = ps.get(ps.PLAN_RENEW_MESSAGE)
    assert set(message) == {"en", "vi"} and "renew" in message["en"]
    assert ps.READER.definition(ps.PLAN_LAPSE_GRACE_DAYS).tenant_scoped  # one agency may get more days
    assert ps.READER.definition(ps.PLAN_RENEW_MESSAGE).tenant_scoped


# ── tenant_tx() ─────────────────────────────────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_past_grace_is_refused_before_the_work_and_on_record() -> None:
    conn = _conn(10)
    with pytest.raises(Forbidden) as info:
        async with tenant_tx(conn, CALLER, TENANT, action=Action.AA_TARIFF_VIEW):
            raise AssertionError("the route's work must not run")
    assert info.value.code == "crm_not_entitled" and info.value.status_code == 403
    [row] = conn.sql("INSERT INTO crm.audit_event")
    assert row[2:5] == ("aa_tariff_view", "denied", "plan") and row[7] == "crm_not_entitled"


@pytest.mark.asyncio
async def test_the_lapse_comes_before_the_permission_matrix() -> None:
    # An assistant on a route its role may not use: the agency's plan answer wins, so the web shows one locked page.
    with pytest.raises(Forbidden) as lapsed:
        async with tenant_tx(_conn(10, role="assistant"), CALLER, TENANT, action=Action.CLIENT_EXPORT):
            pass
    assert lapsed.value.code == "crm_not_entitled"
    # On an exempt route the permission matrix still decides.
    with pytest.raises(Forbidden) as role:
        async with tenant_tx(_conn(10, role="assistant"), CALLER, TENANT, action=Action.AGENCY_EXPORT, lapsed_ok=True):
            pass
    assert role.value.code == "role_forbidden"


@pytest.mark.asyncio
async def test_an_exempt_route_passes_and_sees_the_lapse() -> None:
    conn = _conn(10)
    async with tenant_tx(conn, CALLER, TENANT, action=Action.SESSION_VIEW, lapsed_ok=True) as ctx:
        lapse = await plan_lapse.read(ctx.conn, ctx.tenant_id)
        assert lapse is not None and lapse.state == "ended"
    assert conn.sql("INSERT INTO crm.audit_event") == []


@pytest.mark.parametrize("days", [None, 0.5, 6.9])
@pytest.mark.asyncio
async def test_a_live_plan_or_the_grace_period_passes_every_route(days: float | None) -> None:
    async with tenant_tx(_conn(days), CALLER, TENANT, action=Action.TRIP_EDIT) as ctx:
        lapse = await plan_lapse.read(ctx.conn, ctx.tenant_id)
        assert (lapse is None) == (days is None)
        if days is not None:
            assert lapse.state == "grace"


@pytest.mark.asyncio
async def test_an_agency_value_gives_one_agency_more_days() -> None:
    conn = _conn(10)
    conn.on("FROM crm.setting_value", [{"key": ps.PLAN_LAPSE_GRACE_DAYS, "value_text": "30", "version": 1}])
    async with tenant_tx(conn, CALLER, TENANT, action=Action.TRIP_EDIT) as ctx:
        lapse = await plan_lapse.read(ctx.conn, ctx.tenant_id)
        assert lapse.state == "grace"


# ── routes ──────────────────────────────────────────────────────────────────────────────────────────────────────


def _client(conn: ScriptedConn) -> tuple[TestClient, dict[str, str]]:
    pools = LocalPools()
    settings = pools.settings()
    app = create_app(settings, FakeDatabase(conn, settings), pools.verifier(settings))
    return TestClient(app), {"Authorization": f"Bearer {pools.partner_web()}", "X-AA-Tenant-Id": str(TENANT)}


SAMPLE = [("GET", "/crm/v1/bell"), ("GET", "/crm/v1/agreements"), ("GET", "/crm/v1/aa/catalog"),
          ("GET", "/crm/v1/trip-planner"), ("GET", "/crm/v1/reports/summary"), ("GET", "/crm/v1/workflows"),
          ("GET", "/crm/v1/settings/payment-methods"), ("GET", "/crm/v1/tags"),
          ("GET", "/crm/v1/recovery")]  # fmt: skip


def test_past_grace_the_agency_routes_answer_403_and_me_says_why() -> None:
    conn = _conn(10)
    client, headers = _client(conn)
    with client as c:
        for method, path in SAMPLE:
            r = c.request(method, path, headers=headers)
            assert (r.status_code, r.json()["detail"]) == (403, "crm_not_entitled"), path
        me = c.get("/crm/v1/me", headers=headers)
        exports = c.get("/crm/v1/data/exports", headers=headers)
    assert me.status_code == 200
    lapse = me.json()["plan_lapse"]
    assert lapse["state"] == "ended" and set(lapse["renew_message"]) == {"en", "vi"}
    assert exports.status_code == 200  # the agency still takes its data out


def test_past_grace_the_calendar_list_and_disconnect_stay_open_but_no_new_connection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.calendar import connections, oauth_sync
    from app.mail.state import MailRuntime
    from app.routers import calendar as router

    conn = _conn(10)
    pools = LocalPools()
    settings = pools.settings()
    runtime = MailRuntime(keys=object(), calendars={})  # type: ignore[arg-type]
    db = FakeDatabase(conn, settings)
    app = create_app(settings, db, pools.verifier(settings), keys=object(), mail_runtime=runtime)
    monkeypatch.setattr(router, "require_keys", lambda keys: keys)
    monkeypatch.setattr(router, "Vault", lambda keys, ctx: object())
    reached: list[str] = []

    def stub(name: str) -> Any:
        async def fn(*_: Any, **__: Any) -> Any:
            reached.append(name)
            return {"ok": name}

        return fn

    for module, name in ((connections, "view"), (connections, "disconnect"), (oauth_sync, "start"),
                         (oauth_sync, "complete")):  # fmt: skip
        monkeypatch.setattr(module, name, stub(name))
    headers = {"Authorization": f"Bearer {pools.partner_web()}", "X-AA-Tenant-Id": str(TENANT)}
    connection = "0b3c6a52-7f4e-4d7b-9a51-2c8e6f1d4a90"
    with TestClient(app) as c:
        listed = c.get("/crm/v1/calendar/connections", headers=headers)
        disconnect = c.post(f"/crm/v1/calendar/connections/{connection}/disconnect", headers=headers)
        start = c.post("/crm/v1/calendar/connections/oauth/start", json={"provider": "google", "scope": "mine"},
                       headers=headers)  # fmt: skip
        complete = c.post("/crm/v1/calendar/connections/oauth/complete", json={"code": "c", "state": "cal.s"},
                          headers=headers)  # fmt: skip
    assert (listed.status_code, listed.json()) == (200, {"ok": "view"})
    assert (disconnect.status_code, disconnect.json()) == (200, {"ok": "disconnect"})
    for r in (start, complete):
        assert (r.status_code, r.json()["detail"]) == (403, "crm_not_entitled"), r.text
    assert reached == ["view", "disconnect"]  # a new connection never reaches the OAuth helpers


def test_in_grace_me_says_grace_and_the_routes_work() -> None:
    conn = _conn(2)
    client, headers = _client(conn)
    with client as c:
        me = c.get("/crm/v1/me", headers=headers)
        team = c.get("/crm/v1/tags", headers=headers)
    assert me.json()["plan_lapse"]["state"] == "grace"
    assert team.status_code != 403


# ── the exemption list is the code ──────────────────────────────────────────────────────────────────────────────


METHODS = ("get", "post", "put", "patch", "delete")
APP = API / "app"


def _routes(fn: ast.AST) -> list[tuple[str, str]]:
    return [
        (d.func.attr.upper(), d.args[0].value)
        for d in getattr(fn, "decorator_list", [])
        if isinstance(d, ast.Call) and isinstance(d.func, ast.Attribute) and d.func.attr in METHODS and d.args
        and isinstance(d.args[0], ast.Constant)
    ]  # fmt: skip


def _is_tenant_tx(node: ast.AST) -> bool:
    return isinstance(node, ast.Call) and getattr(node.func, "id", getattr(node.func, "attr", None)) == "tenant_tx"


def _lapsed_ok_scan() -> tuple[set[tuple[str, str]], set[tuple[str, str]], list[str]]:
    """Every module of app/: (routes whose every tenant_tx() passes lapsed_ok=True, routes where any does, problems:
    a lapsed_ok that is not a literal True / False, or a lapsed_ok=True outside a route-decorated function)."""
    every: set[tuple[str, str]] = set()
    some: set[tuple[str, str]] = set()
    problems: list[str] = []
    for path in sorted(APP.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        rel = path.relative_to(API).as_posix()
        in_route: set[int] = set()
        for fn in ast.walk(tree):
            if not isinstance(fn, ast.AsyncFunctionDef | ast.FunctionDef):
                continue
            routes = _routes(fn)
            calls = [n for n in ast.walk(fn) if _is_tenant_tx(n)]
            if routes:
                in_route.update(id(c) for c in calls)
                flags = [any(k.arg == "lapsed_ok" and getattr(k.value, "value", None) is True for k in c.keywords)
                         for c in calls]  # fmt: skip
                if flags and all(flags):
                    every.update(routes)
                if any(flags):
                    some.update(routes)
        for call in (n for n in ast.walk(tree) if isinstance(n, ast.Call)):
            for k in call.keywords:
                if k.arg != "lapsed_ok":
                    continue
                if not (isinstance(k.value, ast.Constant) and isinstance(k.value.value, bool)):
                    problems.append(f"{rel}:{call.lineno} lapsed_ok is not a literal True / False")
                elif k.value.value is True and not (_is_tenant_tx(call) and id(call) in in_route):
                    problems.append(f"{rel}:{call.lineno} lapsed_ok=True outside a route's tenant_tx()")
    return every, some, problems


def test_the_exempt_routes_are_exactly_those_that_pass_lapsed_ok() -> None:
    every, some, problems = _lapsed_ok_scan()
    assert problems == []
    assert some == every, f"a route passes lapsed_ok on only some of its tenant_tx() calls: {sorted(some - every)}"
    assert every == set(plan_lapse.EXEMPT_ROUTES)


def test_the_guard_catches_a_computed_or_misplaced_lapsed_ok(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    (tmp_path / "app").mkdir()
    (tmp_path / "app" / "bad.py").write_text(
        "async def helper(pool, c, t, ok):\n"
        "    async with tenant_tx(pool, c, t, lapsed_ok=ok):\n        pass\n"
        "    async with tenant_tx(pool, c, t, lapsed_ok=True):\n        pass\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(__import__(__name__, fromlist=["APP"]), "APP", tmp_path / "app")
    monkeypatch.setattr(__import__(__name__, fromlist=["API"]), "API", tmp_path)
    _, _, problems = _lapsed_ok_scan()
    assert problems == [
        "app/bad.py:2 lapsed_ok is not a literal True / False",
        "app/bad.py:4 lapsed_ok=True outside a route's tenant_tx()",
    ]


def test_the_guard_catches_a_route_that_passes_lapsed_ok_on_only_one_of_its_tenant_tx(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / "app").mkdir()
    (tmp_path / "app" / "half.py").write_text(
        "@router.post('/half/{x}')\n"
        "async def half(pool, c, t):\n"
        "    async with tenant_tx(pool, c, t, lapsed_ok=True):\n        pass\n"
        "    async with tenant_tx(pool, c, t):\n        pass\n"
        "@router.get('/whole')\n"
        "async def whole(pool, c, t):\n"
        "    async with tenant_tx(pool, c, t, lapsed_ok=True):\n        pass\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(__import__(__name__, fromlist=["APP"]), "APP", tmp_path / "app")
    monkeypatch.setattr(__import__(__name__, fromlist=["API"]), "API", tmp_path)
    every, some, problems = _lapsed_ok_scan()
    assert problems == []  # both lapsed_ok=True sit in a route's tenant_tx(): legal, but the route is half open
    assert ("POST", "/half/{x}") in some and ("POST", "/half/{x}") not in every
    assert every == {("GET", "/whole")} and some - every == {("POST", "/half/{x}")}


def test_the_check_never_calls_cis() -> None:
    tree = ast.parse((API / "app" / "plan_lapse.py").read_text(encoding="utf-8"))
    imported = {n.module for n in ast.walk(tree) if isinstance(n, ast.ImportFrom)} | {
        a.name for n in ast.walk(tree) if isinstance(n, ast.Import) for a in n.names
    }
    assert not any(m and (m.startswith("app.cis") or "http" in m) for m in imported), imported


# ── the projection records the end ──────────────────────────────────────────────────────────────────────────────


def _projected(plan: str, lapsed_at: dt.datetime | None) -> dict[str, Any]:
    return {"plan": plan, "member_limit": 3, "allowed_features": [], "projected_at": NOW, "tp_crm_leads": False,
            "ai_budget_usd": None, "crm_lapsed_at": lapsed_at}  # fmt: skip


def test_the_upsert_stamps_only_a_live_plan_that_ended() -> None:
    flat = " ".join(feed.UPSERT_SQL.split())
    insert = flat.split("ON CONFLICT")[0]
    assert "crm_lapsed_at" not in insert  # a new row (its first projection) never lapses
    assert "WHEN EXCLUDED.plan <> 'free' THEN NULL" in flat  # live again: cleared
    assert "WHEN crm.tenant_entitlement.crm_lapsed_at IS NOT NULL THEN crm.tenant_entitlement.crm_lapsed_at" in flat
    live_ended = "crm.tenant_entitlement.plan <> 'free' AND crm.tenant_entitlement.projected_at IS NOT NULL THEN now()"
    assert live_ended in flat  # only a projected live plan that becomes free starts the clock
    assert "crm_lapsed_at" in feed.ENTITLEMENT_SQL


def test_the_audit_names_the_lapse_only_when_a_projected_live_plan_ends() -> None:
    assert "crm_lapsed_at" in feed._projected_fields(_projected("core", None), "free")
    never_projected = _projected("core", None) | {"projected_at": None}  # the L1 console's row: never a live plan
    assert "crm_lapsed_at" not in feed._projected_fields(never_projected, "free")
    assert "crm_lapsed_at" not in feed._projected_fields(None, "free")  # a row created on its first projection
    assert "crm_lapsed_at" not in feed._projected_fields(_projected("free", None), "free")


@pytest.mark.parametrize(
    ("row", "wanted", "outcome"),
    [
        (_projected("core", None), "free", "applied"),  # a live plan ended: written (the SQL stamps the lapse)
        (_projected("free", NOW), "free", "unchanged"),  # still free: the first end date stays
        (_projected("free", None), "free", "unchanged"),  # never live (seeded without a crm plan): never lapses
        (_projected("free", NOW), "core", "applied"),  # renewed: the lapse is cleared
        (_projected("core", None), "core", "unchanged"),
    ],
)
@pytest.mark.asyncio
async def test_the_projection_follows_the_plan_end(row: dict[str, Any], wanted: str, outcome: str) -> None:
    conn = feed_pool(statuses={TENANT: "active"}, entitlement=row)
    want = feed.Projection(wanted, 3, (), True)
    assert await feed.apply(conn, TENANT, want, feed.RunCounts()) == outcome  # type: ignore[arg-type]
    written = conn.sql("INSERT INTO crm.tenant_entitlement")
    assert (written != []) == (outcome == "applied")


# ── the pilot, the jobs and the ICS feed ────────────────────────────────────────────────────────────────────────


def test_the_pilot_never_lapses() -> None:
    flat = " ".join(plan_lapse.LAPSE_SQL.split())
    assert "JOIN crm.tenant t ON t.tenant_id = e.tenant_id" in flat and "AND NOT t.is_pilot" in flat


def _system(lapsed_days_ago: float | None) -> Any:
    from tests.unit.slice_fakes import system_ctx

    return system_ctx(_conn(lapsed_days_ago))


@pytest.mark.parametrize(("days", "blocked"), [(None, False), (2, False), (10, True)])
@pytest.mark.asyncio
async def test_guard_job_audits_and_raises_only_past_grace(days: float | None, blocked: bool) -> None:
    ctx = _system(days)
    if not blocked:
        await plan_lapse.guard_job(ctx, "crm_workflow_run")
        assert ctx.audit_events == []
        return
    with pytest.raises(plan_lapse.PlanEnded) as info:
        await plan_lapse.guard_job(ctx, "crm_workflow_run")
    assert isinstance(info.value, Forbidden) and info.value.code == "crm_not_entitled"
    [event] = ctx.audit_events
    assert (event.action, event.outcome, event.object_kind, event.object_id, event.reason) == (
        "job_skipped", "denied", "plan", "crm_workflow_run", "crm_not_entitled"
    )  # fmt: skip


@pytest.mark.asyncio
async def test_guard_job_audits_once_per_agency_kind_and_utc_day() -> None:
    ctx = _system(10)
    skipped_today = {"crm_workflow_tick"}  # a job_skipped row of this kind already written today
    ctx.conn.on("AND action = 'job_skipped'", lambda kind: kind in skipped_today)
    for kind in ("crm_workflow_tick", "crm_workflow_tick", "crm_task_digest"):
        with pytest.raises(plan_lapse.PlanEnded):  # the job is refused every time, recorded or not
            await plan_lapse.guard_job(ctx, kind)
    assert [e.object_id for e in ctx.audit_events] == ["crm_task_digest"]
    flat = " ".join(plan_lapse.SKIPPED_TODAY_SQL.split())
    assert "object_kind = 'plan' AND object_id = $1" in flat  # audit_event_object_idx (tenant_id by RLS)
    assert "at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'" in flat
    checked = ctx.conn.sql("AND action = 'job_skipped'")
    assert checked == [("crm_workflow_tick",), ("crm_workflow_tick",), ("crm_task_digest",)]


@pytest.mark.asyncio
async def test_a_workflow_run_of_a_lapsed_agency_does_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.jobs.queue import Job
    from app.workflows import runner
    from tests.unit.slice_fakes import fake_tx

    ctx = _system(10)
    advanced: list[Any] = []

    async def advance(*args: Any, **_: Any) -> Any:
        advanced.append(args)
        return {"status": "advanced"}

    monkeypatch.setattr(runner, "system_tx", fake_tx(ctx))
    monkeypatch.setattr(runner, "Vault", lambda keys, c: object())
    monkeypatch.setattr(runner.engine, "advance", advance)
    payload = {"tenant_id": str(TENANT), "workflow_run_id": str(uuid.uuid4())}
    out = await runner.build_handler(object())(object(), Job("j", "crm_workflow_run", payload, 1, 5))  # type: ignore[arg-type]
    assert out["status"] == "agency_skipped" and advanced == []  # ends as done: no retry storm
    assert [e.reason for e in ctx.audit_events] == ["crm_not_entitled"]


@pytest.mark.parametrize(("status", "outcome"), [("active", None), ("revoked", "removed")])
@pytest.mark.asyncio
async def test_the_calendar_push_of_a_lapsed_agency_still_removes_but_never_pushes(
    monkeypatch: pytest.MonkeyPatch, status: str, outcome: str | None
) -> None:
    from app.calendar import push
    from tests.unit.slice_fakes import fake_tx
    from tests.unit.test_aa1011_calendar_push import CONN, FakeCalendar, _row, _runtime

    conn = _conn(10)
    conn.on("JOIN crm.integration_credential ic", _row(status=status))
    conn.on("SELECT coalesce((SELECT timezone", "UTC")
    from tests.unit.mail_fakes import MailVault
    from tests.unit.slice_fakes import system_ctx

    monkeypatch.setattr(push, "system_tx", fake_tx(system_ctx(conn)))
    monkeypatch.setattr(push, "Vault", lambda keys, c: MailVault())
    client = FakeCalendar()
    if outcome is None:
        with pytest.raises(Forbidden) as info:
            await push.sync_connection(conn, _runtime(client), TENANT, CONN, now=NOW)  # type: ignore[arg-type]
        assert info.value.code == "crm_not_entitled" and client.calls == []
        # the job handler treats it like a locked agency: done, nothing retried
        handler = push.CalendarPush(_runtime(client), now=lambda: NOW)
        from app.jobs.queue import Job

        job = Job("j", "crm_calendar_push", {"tenant_id": str(TENANT), "calendar_connection_id": str(CONN)}, 1, 3)
        assert (await handler(conn, job))["outcome"] == "skipped_agency"  # type: ignore[arg-type]
    else:
        out = await push.sync_connection(conn, _runtime(client), TENANT, CONN, now=NOW)  # type: ignore[arg-type]
        assert out["outcome"] == outcome  # a disconnect still deletes the token


@pytest.mark.parametrize(("days", "found"), [(None, True), (2, True), (10, False)])
@pytest.mark.asyncio
async def test_the_ics_feed_of_a_lapsed_agency_is_not_found(days: float | None, found: bool) -> None:
    from app import tenancy
    from app.errors import NotFound

    conn = _conn(days)
    feed_id = uuid.uuid4()
    conn.on(" ".join(tenancy.CALENDAR_FEED_SQL.split())[:60], {"calendar_feed_id": feed_id, "tenant_id": TENANT})
    member = {
        "calendar_feed_id": feed_id,
        "member_id": MEMBER,
        "scope": "mine",
        "last_fetched_at": None,
        "role": "agent",
    }
    conn.on("SELECT f.calendar_feed_id, f.member_id", member)
    if found:
        async with tenancy.calendar_feed_tx(conn, "c" * 64) as (_, feed):  # type: ignore[arg-type]
            assert feed.calendar_feed_id == feed_id
        return
    with pytest.raises(NotFound) as info:
        async with tenancy.calendar_feed_tx(conn, "c" * 64):  # type: ignore[arg-type]
            raise AssertionError("the feed must not be served")
    assert info.value.code == "feed_not_found"
