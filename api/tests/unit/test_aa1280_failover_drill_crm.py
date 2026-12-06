"""AA-1280 (S306) — the offline half of the CRM failover drill (scripts/aa1280_failover_drill_crm.py): the hops and
steps of the draft route, the drill's own copy of the profile, the verdicts, the budget stop, the rate pacing and the
paid loop on a fake gateway that refuses on chosen connections. No database, no model, no AWS."""

from __future__ import annotations

import argparse
import importlib.util
import re
import shutil
import sys
import uuid
from contextlib import asynccontextmanager
from decimal import Decimal
from pathlib import Path

import pytest

from app.llm import agency_ai
from app.llm.gateway import GatewayResult
from app.llm.profiles import RouteEntry, StageProfile

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "aa1280_failover_drill_crm.py"
_spec = importlib.util.spec_from_file_location("aa1280_failover_drill_crm", SCRIPT)
fd = importlib.util.module_from_spec(_spec)
sys.modules["aa1280_failover_drill_crm"] = fd
_spec.loader.exec_module(fd)

# Invented route: a model on a named connection first, then another on the process's own connection.
FIRST = RouteEntry(0, "vendor.model-alpha", "vendor", Decimal("1"), Decimal("5"), connection_key="conn_north")
SECOND = RouteEntry(2, "vendor.model-beta", "vendor", Decimal("0.1"), Decimal("0.4"))
OWN = "own_conn"


def label(entry: RouteEntry) -> str:
    return entry.connection_key or OWN


def draft_profile(*route: RouteEntry, attempts: int = 2, active: bool = True) -> StageProfile:
    return StageProfile(fd.ROUTE_STAGE, "writer", active, attempts, 30, tuple(route))


class Source:
    def __init__(self, profile: StageProfile | None) -> None:
        self.profile = profile
        self.asked: list[str] = []

    async def load_route(self, ctx, stage):
        self.asked.append(stage)
        return self.profile if stage == fd.ROUTE_STAGE else None


# ── constants and planning ──────────────────────────────────────────────────────────────────────────────────────


def test_the_stage_fits_the_ledger_checks_and_borrows_the_draft_route() -> None:
    assert re.fullmatch(r"crm_[a-z0-9_]{1,40}", fd.STAGE)
    assert fd.ROUTE_STAGE == agency_ai.DRAFT_STAGE and fd.ROLE == agency_ai.DRAFT_ROLE
    assert re.fullmatch(r"[A-Za-z0-9._-]{1,40}", fd.PROMPT_VERSION)
    assert fd.ACTOR.startswith("job:")


def test_hops_follow_the_attempts_and_name_their_connection() -> None:
    profile = draft_profile(FIRST, SECOND)
    assert [h.label for h in fd.hops_of(profile, label)] == [
        "vendor.model-alpha@conn_north",
        "vendor.model-beta@own_conn",
    ]
    assert [h.label for h in fd.hops_of(draft_profile(FIRST, SECOND, attempts=1), label)] == [
        "vendor.model-alpha@conn_north"
    ]
    assert fd.hops_of(None, label) == []


def test_step_k_switches_off_the_connections_before_it() -> None:
    steps, notes = fd.plan_steps(fd.hops_of(draft_profile(FIRST, SECOND), label))
    assert [(s.index, s.hop.connection, s.switch_off) for s in steps] == [
        (0, "conn_north", ()),
        (1, OWN, ("conn_north",)),
    ]
    assert notes == []


def test_a_hop_on_an_earlier_connection_is_noted_not_drilled() -> None:
    third = RouteEntry(3, "vendor.model-gamma", connection_key="conn_north")
    steps, notes = fd.plan_steps(fd.hops_of(draft_profile(FIRST, SECOND, third, attempts=3), label))
    assert [s.index for s in steps] == [0, 1]
    assert notes == ["vendor.model-gamma@conn_north: shares its connection with an earlier hop"]


@pytest.mark.asyncio
async def test_the_drill_profile_is_the_draft_route_under_the_drill_stage_minus_the_step() -> None:
    source = Source(draft_profile(FIRST, SECOND))
    drill = fd.DrillProfile(source, label)
    whole = await drill.load_route(object(), fd.STAGE)
    assert source.asked == [fd.ROUTE_STAGE] and whole.stage == fd.STAGE and whole.route == (FIRST, SECOND)
    drill.switch_off = ("conn_north",)
    cut = await drill.load_route(object(), fd.STAGE)
    assert cut.route == (SECOND,) and cut.max_attempts == 2 and cut.is_active
    assert source.profile.route == (FIRST, SECOND)  # the live profile object is never changed


@pytest.mark.asyncio
async def test_no_draft_profile_stays_none() -> None:
    assert await fd.DrillProfile(Source(None), label).load_route(object(), fd.STAGE) is None


def test_the_drilled_route_keeps_only_what_one_draft_may_try() -> None:
    third = RouteEntry(3, "vendor.model-gamma", connection_key="conn_south")
    out = fd.drilled(draft_profile(FIRST, SECOND, third, attempts=2), ("conn_north",), label)
    assert out.route == (SECOND,)  # the third entry was never in the two attempts


# ── verdicts ────────────────────────────────────────────────────────────────────────────────────────────────────

STEP0 = fd.Step(0, fd.Hop(0, "vendor.model-alpha", "conn_north"), ())
STEP1 = fd.Step(1, fd.Hop(2, "vendor.model-beta", OWN), ("conn_north",))


def _row(conn: str, outcome: str, code: str | None = None) -> dict:
    return {"connection_key": conn, "outcome": outcome, "refusal_code": code}


def test_verdicts() -> None:
    assert fd.verdict(STEP0, [_row("conn_north", "ok")]) == ("pass", "conn_north")
    # the expected hop refused at account level and the next hop answered in the same probe: the failover worked
    assert fd.verdict(STEP0, [_row("conn_north", "refused", "access_denied"), _row(OWN, "ok")]) == ("refused", OWN)
    assert fd.verdict(STEP0, [_row("conn_north", "error", None), _row(OWN, "ok")]) == ("moved", OWN)
    assert fd.verdict(STEP0, [_row(OWN, "ok")]) == ("moved", OWN)
    assert fd.verdict(STEP0, [_row("conn_north", "refused", "access_denied")]) == ("refused", None)
    assert fd.verdict(STEP0, [_row("conn_north", "error", None)]) == ("fail", None)
    assert fd.verdict(STEP0, [_row("conn_north", "refused", "throttled")]) == ("fail", None)
    assert fd.verdict(STEP0, []) == ("fail", None)


def test_a_gateway_refusal_before_any_attempt_is_a_stop() -> None:
    assert (
        fd.gateway_stop(GatewayResult(outcome="refused", refusal_code="ai_disabled")) == "gateway_refused:ai_disabled"
    )
    assert fd.gateway_stop(GatewayResult(outcome="refused", refusal_code=None)) == "gateway_refused:unknown"
    assert fd.gateway_stop(GatewayResult(outcome="refused", refusal_code="access_denied")) is None
    assert fd.gateway_stop(GatewayResult(outcome="error", error_class="deadline")) is None
    assert fd.gateway_stop(GatewayResult(outcome="ok", text="ready")) is None


def test_overall_needs_the_last_step_to_answer() -> None:
    assert not fd.overall([])
    assert fd.overall([{"step": 0, "verdict": "refused"}, {"step": 1, "verdict": "pass"}])
    assert not fd.overall([{"step": 0, "verdict": "pass"}, {"step": 1, "verdict": "refused"}])
    assert not fd.overall([{"step": 0, "verdict": "moved"}, {"step": 1, "verdict": "pass"}])


def test_the_probe_bound_counts_every_remaining_entry_and_the_scrub() -> None:
    one = fd.probe_bound([("vendor.model-alpha", (Decimal("1"), Decimal("5")))], 100)
    two = fd.probe_bound([("vendor.model-alpha", (Decimal("1"), Decimal("5"))), ("vendor.model-beta", None)], 100)
    assert 0 < one < two
    assert one >= 100 * 5 / 1_000_000  # the output tokens alone


def test_blockers() -> None:
    ready = {
        "agency_ai_enabled": True,
        "app_ai_enabled": True,
        "draft_stage_active": True,
        "provider": "bedrock",
        "agency_month_spent_usd": 0.0,
        "agency_budget_usd": 5.0,
        "steps": [STEP0, STEP1],
    }
    assert fd.blockers(ready) == []
    assert fd.blockers({**ready, "steps": [STEP1]}) == []  # one reachable hop is drilled alone
    worst = {**ready, "agency_ai_enabled": False, "provider": "stub", "agency_month_spent_usd": 5.0, "steps": []}
    found = " | ".join(fd.blockers(worst))
    assert "AI switch is off" in found and "stub" in found and "budget is used up" in found
    assert "no reachable hop" in found


# ── the paid loop on fakes ──────────────────────────────────────────────────────────────────────────────────────


class FakeConn:
    def __init__(self) -> None:
        self.rows: dict[uuid.UUID, list[dict]] = {}

    async def fetch(self, sql: str, job_id):
        assert sql == fd.PROBE_ROWS_SQL
        return list(self.rows.get(job_id, []))

    async def fetchval(self, sql: str, job_ids):
        assert sql == fd.RUN_SPEND_SQL
        return sum(r["usd"] for j in job_ids for r in self.rows.get(j, []))


class FakeCtx:
    def __init__(self, conn: FakeConn) -> None:
        self.conn = conn


class FakeGateway:
    """Plays the drill's profile entry by entry like the real gateway: a connection in ``refusing`` refuses at account
    level (0 USD), any other answers; writes a guardrail row and one row per attempt."""

    def __init__(self, conn: FakeConn, refusing: set[str], usd: float = 0.0004, stop: str | None = None) -> None:
        self.conn = conn
        self.refusing = refusing
        self.usd = usd
        self.stop = stop
        self.profiles = fd.DrillProfile(Source(draft_profile(FIRST, SECOND)), label)
        self.calls: list[dict] = []

    async def call(self, ctx, *, stage, role, prompt, known, system, meta):
        self.calls.append({"stage": stage, "role": role, "switch_off": self.profiles.switch_off, "prompt": prompt})
        rows = [{"stage": "crm_scrub", "connection_key": "guard", "outcome": "ok", "usd": 0.0001}]
        self.conn.rows[meta.job_id] = rows
        if self.stop:
            rows.append({"stage": stage, "connection_key": "conn_north", "outcome": "refused",
                         "refusal_code": self.stop, "usd": 0.0, "model": "vendor.model-alpha"})  # fmt: skip
            return GatewayResult(outcome="refused", refusal_code=self.stop)
        profile = await self.profiles.load_route(ctx, stage)
        for entry in profile.attempts:
            conn = label(entry)
            if conn in self.refusing:
                rows.append({"stage": stage, "connection_key": conn, "outcome": "refused",
                             "refusal_code": "access_denied", "usd": 0.0, "model": entry.model})  # fmt: skip
                continue
            rows.append(
                {"stage": stage, "connection_key": conn, "outcome": "ok", "usd": self.usd, "model": entry.model}
            )
            return GatewayResult(outcome="ok", text="ready")
        return GatewayResult(outcome="refused", refusal_code="access_denied")


def _runtime(refusing: set[str] = frozenset(), **kw) -> tuple[object, FakeGateway]:
    conn = FakeConn()
    gateway = FakeGateway(conn, set(refusing), **kw)

    @asynccontextmanager
    async def open_ctx():
        yield FakeCtx(conn)

    return fd.Runtime(uuid.UUID(int=7), open_ctx, gateway), gateway


BOUNDS = {0: 0.001, 1: 0.001}


@pytest.mark.asyncio
async def test_every_step_answers_from_its_hop(capsys) -> None:
    runtime, gateway = _runtime()
    out = await fd.apply(runtime, [STEP0, STEP1], 1, 0.05, BOUNDS)
    assert [(r["step"], r["answered"], r["verdict"]) for r in out["results"]] == [
        (0, "conn_north", "pass"),
        (1, OWN, "pass"),
    ]
    assert out["ok"] and out["stopped"] is None and out["spent_usd"] == pytest.approx(2 * 0.0005)
    assert [c["switch_off"] for c in gateway.calls] == [(), ("conn_north",)]
    assert all(c["stage"] == fd.STAGE and c["prompt"] == fd.PROBE_USER for c in gateway.calls)
    assert gateway.profiles.switch_off == ()  # nothing left switched off after the run
    assert '"verdict": "pass"' in capsys.readouterr().out


@pytest.mark.asyncio
async def test_the_crm_answers_when_the_first_connection_refuses() -> None:
    runtime, _ = _runtime(refusing={"conn_north"})
    out = await fd.apply(runtime, [STEP0, STEP1], 1, 0.05, BOUNDS)
    # step 0: the first connection refuses at account level and the route answers from the next one in the same probe
    # (refused: the failover the route exists for); step 1 drills past it (pass). The CRM answered: ok.
    assert [r["verdict"] for r in out["results"]] == ["refused", "pass"]
    assert out["results"][0]["attempts"] == ["vendor.model-alpha@conn_north:refused", "vendor.model-beta@own_conn:ok"]
    assert out["ok"]


def test_a_first_hop_that_fails_another_way_is_a_move_and_a_finding() -> None:
    rows = [
        {"connection_key": "conn_north", "outcome": "error", "refusal_code": None},
        {"connection_key": OWN, "outcome": "ok"},
    ]
    assert fd.verdict(STEP0, rows) == ("moved", OWN)
    assert not fd.overall([{"step": 0, "verdict": "moved"}, {"step": 1, "verdict": "pass"}])


@pytest.mark.asyncio
async def test_a_gateway_refusal_stops_the_run() -> None:
    runtime, gateway = _runtime(stop="ai_disabled")
    out = await fd.apply(runtime, [STEP0, STEP1], 2, 0.05, BOUNDS)
    assert out["stopped"] == "gateway_refused:ai_disabled" and out["results"] == [] and not out["ok"]
    assert len(gateway.calls) == 1


@pytest.mark.asyncio
async def test_the_budget_stop_counts_the_ledger_before_each_probe() -> None:
    runtime, gateway = _runtime(usd=0.004)
    out = await fd.apply(runtime, [STEP0, STEP1], 1, 0.005, {0: 0.004, 1: 0.004})
    assert out["stopped"] == "budget" and len(gateway.calls) == 1
    assert out["spent_usd"] == pytest.approx(0.0041)


class FakeLimiter:
    window_s = 60.0

    def __init__(self, full: int) -> None:
        self.full = full
        self.looks = 0

    def exhausted(self, key: str) -> bool:
        self.looks += 1
        return self.looks <= self.full


@pytest.mark.asyncio
async def test_a_full_rate_window_is_a_wait_and_a_rate_refusal_is_sent_once_more() -> None:
    runtime, gateway = _runtime()
    gateway.limiter = FakeLimiter(full=2)
    slept: list[float] = []

    async def fake_sleep(s: float) -> None:
        slept.append(s)

    runtime.sleep = fake_sleep
    real = gateway.call
    first = {"done": False}

    async def limited_once(ctx, **kw):
        if not first["done"]:
            first["done"] = True
            gateway.calls.append({"switch_off": None})
            return GatewayResult(outcome="refused", refusal_code=fd.RATE_LIMITED)
        return await real(ctx, **kw)

    gateway.call = limited_once
    out = await fd.apply(runtime, [STEP0], 1, 0.05, BOUNDS)
    assert [r["verdict"] for r in out["results"]] == ["pass"]
    assert slept == [fd.PACE_STEP_S] * 2 and len(gateway.calls) == 2


@pytest.mark.asyncio
async def test_the_pacing_wait_never_passes_one_window() -> None:
    runtime, gateway = _runtime()
    gateway.limiter = FakeLimiter(full=10_000)

    async def fake_sleep(s: float) -> None:
        return None

    runtime.sleep = fake_sleep
    assert await fd.pace(runtime) == pytest.approx(FakeLimiter.window_s + fd.PACE_STEP_S)
    gateway.limiter = None
    assert await fd.pace(runtime) == 0.0


# ── readiness, the run and the report ───────────────────────────────────────────────────────────────────────────


class ReadyConn(FakeConn):
    async def fetchrow(self, sql: str):
        return {"ai_enabled": True}

    async def fetchval(self, sql: str, *args):
        return Decimal("0.25") if not args else await super().fetchval(sql, *args)


def _ready_runtime(monkeypatch, **kw) -> tuple[object, FakeGateway]:
    from app import platform_settings as ps
    from app.llm import app_profile, budget_limits

    async def budget(ctx, row):
        return Decimal("5")

    async def for_call(conn):
        return app_profile.AppProfile()

    monkeypatch.setattr(budget_limits, "agency_budget", budget)
    monkeypatch.setattr(app_profile, "for_call", for_call)
    monkeypatch.setattr(ps, "get", lambda key, tenant_id=None: {ps.AI_DRAFT_MAX_TOKENS: 100, ps.RATE_AI: 6}[key])
    runtime, gateway = _runtime(**kw)
    conn = ReadyConn()
    gateway.conn = conn

    @asynccontextmanager
    async def open_ctx():
        yield FakeCtx(conn)

    runtime.open_ctx = open_ctx
    gateway.provider = type("P", (), {"name": "bedrock"})()
    return runtime, gateway


@pytest.mark.asyncio
async def test_readiness_lists_the_hops_steps_and_bounds(monkeypatch) -> None:
    runtime, _ = _ready_runtime(monkeypatch)
    ready = await fd.readiness(runtime)
    assert ready["hops"] == ["vendor.model-alpha@conn_north", "vendor.model-beta@own_conn"]
    assert [s.index for s in ready["steps"]] == [0, 1] and fd.blockers(ready) == []
    assert ready["bounds"][0] > ready["bounds"][1] > 0  # step 0 may pay both entries, step 1 only the second
    plan = fd.plan_out(ready, 2)
    assert plan["bound_usd"] == pytest.approx(round((ready["bounds"][0] + ready["bounds"][1]) * 2, 6))
    assert plan["steps"][1] == {"step": 1, "switch_off": ["conn_north"], "expect": "vendor.model-beta@own_conn"}


def _args(**kw) -> argparse.Namespace:
    return argparse.Namespace(**{"apply": False, "stop_usd": None, "calls": 1, "agency": fd.DEFAULT_AGENCY, **kw})


@pytest.mark.asyncio
async def test_the_dry_run_calls_nothing(monkeypatch, capsys) -> None:
    runtime, gateway = _ready_runtime(monkeypatch)
    assert await fd.drill(runtime, _args()) == 0
    assert gateway.calls == [] and '"dry_run"' in capsys.readouterr().out


@pytest.mark.asyncio
async def test_a_paid_run_reports_and_refuses_over_its_budget(monkeypatch, capsys) -> None:
    runtime, gateway = _ready_runtime(monkeypatch, refusing={"conn_north"})
    assert await fd.drill(runtime, _args(apply=True, stop_usd=0.0000001)) == 2 and gateway.calls == []
    assert await fd.drill(runtime, _args(apply=True, stop_usd=0.05)) == 0  # refused, then pass: the CRM answered
    out = capsys.readouterr().out
    assert "=== REPORT BEGIN ===" in out and "| 1 | conn_north | vendor.model-beta@own_conn | own_conn | pass |" in out
    assert "NOT ok" not in out


@pytest.mark.asyncio
async def test_a_clean_paid_run_exits_0(monkeypatch) -> None:
    runtime, _ = _ready_runtime(monkeypatch)
    assert await fd.drill(runtime, _args(apply=True, stop_usd=0.05)) == 0


def test_the_report_notes_what_was_not_drilled() -> None:
    out = {"results": [], "ok": False, "stopped": "budget", "spent_usd": 0.0}
    plan = {"hops": ["a@x"], "not_drilled": ["b@x: shares its connection with an earlier hop"]}
    text = fd.report(out, plan, stop_usd=0.02, agency="harbour-lights", when="2026-12-06 10:00 UTC")
    assert "stopped: budget" in text and "Not drilled: b@x" in text and fd.STAGE in text


# ── entry point ─────────────────────────────────────────────────────────────────────────────────────────────────


def test_apply_needs_a_budget_and_calls_are_bounded(monkeypatch) -> None:
    for name in ("DRILL_APPLY", "DRILL_STOP_USD", "DRILL_CALLS", "DRILL_AGENCY"):
        monkeypatch.delenv(name, raising=False)
    with pytest.raises(SystemExit):
        fd.parse_args(["--apply"])
    with pytest.raises(SystemExit):
        fd.parse_args(["--calls", str(fd.MAX_CALLS_PER_HOP + 1)])
    args = fd.parse_args([])
    assert not args.apply and args.calls == fd.DEFAULT_CALLS and args.agency == fd.DEFAULT_AGENCY


def test_the_flags_read_the_ecsx_variables(monkeypatch) -> None:
    monkeypatch.setenv("DRILL_APPLY", "1")
    monkeypatch.setenv("DRILL_STOP_USD", "0.02")
    monkeypatch.setenv("DRILL_CALLS", "2")
    monkeypatch.setenv("DRILL_AGENCY", "southern-cross")
    args = fd.parse_args([])
    assert args.apply and args.stop_usd == pytest.approx(0.02) and args.calls == 2 and args.agency == "southern-cross"


def test_only_a_seed_agency_is_accepted() -> None:
    from app.seed.catalogue import agency_id

    assert fd.agency_tenant("harbour-lights") == agency_id("harbour-lights")
    with pytest.raises(ValueError, match="not a synthetic seed agency"):
        fd.agency_tenant("a-real-agency")


def test_the_connection_label_is_what_the_ledger_writes() -> None:
    class Who:
        def __init__(self, key, name="bedrock"):
            self.connection_key, self.name = key, name

    class Gw:
        def _entry_provider(self, entry):
            return Who(entry.connection_key)

    of = fd.connection_of(Gw())
    assert of(FIRST) == "conn_north" and of(SECOND) == "bedrock"


def test_the_script_loads_from_a_flat_tmp_path(tmp_path: Path) -> None:
    flat = tmp_path / "ecsx-run.py"
    shutil.copy(SCRIPT, flat)
    assert fd._app_root(flat) in (None, Path("/app"))
    assert fd._app_root(SCRIPT) == SCRIPT.parents[1]
