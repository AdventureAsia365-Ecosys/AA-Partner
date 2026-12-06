#!/usr/bin/env python3
"""AA-1280 (S306) — the LLM failover drill of the CRM draft reply. PAID with --apply: a few tiny probe requests;
nothing else. CI never runs it (the offline half is tests/unit/test_aa1280_failover_drill_crm.py). The CIS drill (root
tools/llm/aa1194_failover_drill.py) switches connections in the CIS registry and cannot see the CRM's own gateway; the
root driver tools/llm/aa1280_failover_drill.py runs this script next to the CIS and TripPlanner drills, so one report
covers the three apps.

What it proves: the CRM still answers a draft when the connection in front of its route refuses (crm-078: Claude Haiku
on the acc1 connection first, then Amazon Nova Lite on the CRM's own connection). The hops are the draft stage's live
route entries in the order the gateway tries them (``StageProfile.attempts``), each named by the connection its
provider runs on. Step k treats the connections of hops 0..k-1 as switched off FOR THIS RUN ONLY (:class:`DrillProfile`
serves the draft's profile under the drill stage with those entries left out) and expects hop k to answer. Nothing
shared is switched: no route row, no profile, no connection cap, nothing to restore, so the drill can never leave the
CRM degraded. Every other gateway step runs as for a real draft (rate cap, app profile, connection caps, agency
budget, PII scrub, ledger), in one synthetic Dev agency (seed catalogue key, default ``harbour-lights``); a real or
pilot agency is refused.

Each probe is :data:`PROBE_SYSTEM` / :data:`PROBE_USER` (invented, no personal data) on the stage
``crm_adhoc_aa1280_drill`` (role writer, prompt version ``aa1280-drill-1``, a fresh ``job_id`` per probe), so every
attempt and every guardrail call is a ``crm.llm_call`` row under the agency's budget.

  python3 scripts/aa1280_failover_drill_crm.py                           # dry run: readiness, hops, steps, bound
  python3 scripts/aa1280_failover_drill_crm.py --apply --stop-usd 0.02   # paid: every step, CALLS probes each

Each flag also reads an environment variable, for tools/ecs/ecsx.sh on aa-crm-dev-api (VAR=value pairs, no spaces):
DRILL_APPLY=1, DRILL_STOP_USD=0.02, DRILL_CALLS=1, DRILL_AGENCY=<seed key>. ``--stop-usd`` has no default: before each
probe the run stops when the ledger sum of the run's rows plus the probe's worst case would pass it.

Verdict per probe: ``pass`` the expected hop answered; ``refused`` every attempt on the expected hop was an
account-level refusal, even when a later hop then answered in the same probe (the failover the route exists for; the
next step drills past that hop); ``moved`` another hop answered after the expected hop failed some other way or was
never tried; ``fail`` nothing answered for another reason. One reachable hop is drilled alone (the others stay in
``not_drilled``); no reachable hop refuses the run. A gateway refusal
before any model attempt (AI off, budget, kill switch, a capped connection, the scrub) stops the run. Output: one JSON
line per probe, a summary line, then the markdown report between ``=== REPORT BEGIN ===`` and ``=== REPORT END ===``.
Exit codes: 0 every step as planned, 1 a probe failed or moved or the run stopped, 2 refused before any call.
"""

from __future__ import annotations

import argparse
import asyncio
import dataclasses
import json
import math
import os
import sys
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any


def _app_root(script: Path) -> Path | None:
    """The API root to put on sys.path: the checkout this script sits in (one level above scripts/), else /app (the
    image). Through tools/ecs/ecsx.sh the script runs as a flat /tmp file, whose parents hold no ``app`` package."""
    parents = script.resolve().parents
    if len(parents) > 1 and (parents[1] / "app").is_dir():
        return parents[1]
    image = Path("/app")
    return image if (image / "app").is_dir() else None


ROOT = _app_root(Path(__file__))
if ROOT is not None and str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

ISSUE = "AA-1280"
STAGE = "crm_adhoc_aa1280_drill"  # crm.llm_call / llm_usage_daily CHECK: ^crm_[a-z0-9_]{1,40}$
ROUTE_STAGE = "crm_draft_reply"  # the stage whose live profile the drill borrows (app.llm.agency_ai.DRAFT_STAGE)
ROLE = "writer"  # the draft's role (app.llm.agency_ai.DRAFT_ROLE)
PROMPT_VERSION = "aa1280-drill-1"
ACTOR = "job:adhoc_aa1280_drill"  # app.tenancy.system_tx actors start with job: or seed:
DEFAULT_AGENCY = "harbour-lights"  # a synthetic Dev agency of app.seed.catalogue
PROBE_SYSTEM = "You are a connectivity probe. Answer with one short word."  # invented, no catalog text
PROBE_USER = "Reply with the word ready."
DEFAULT_CALLS = 1
# The issue's probe size ("at most 5 calls per hop", the CIS drill's argument bound): an argument bound of this
# operator-only script, not a platform threshold. The platform limits are the gateway's caps and the stated stop_usd.
MAX_CALLS_PER_HOP = 5  # technical-constant
CHARS_PER_TOKEN = 3  # technical-constant: estimate only (pessimistic for English; the ledger has the truth)
GUARD_CALLS_BOUND = 2  # technical-constant: the scrub may call the guardrail more than once per probe
RATE_LIMITED = "rate_limited"  # app.llm.gateway: the per-agency calls-per-minute refusal (crm.rate.ai_per_minute)
PACE_STEP_S = 5.0  # technical-constant: how often the run looks again at a full rate window while it waits (seconds)
PASS, MOVED, REFUSED, FAIL = "pass", "moved", "refused", "fail"
# The classes of a model attempt's refusal (app.aa_llm.errors); any other refusal code is the gateway's own stop.
MODEL_REFUSALS = frozenset({"access_denied", "quota_exhausted", "throttled", "credential", "other"})
ACCOUNT_LEVEL = frozenset({"access_denied", "quota_exhausted"})

# ── planning (pure) ───────────────────────────────────────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class Hop:
    position: int
    model: str
    connection: str  # the connection the entry's provider runs on (crm.llm_call.connection_key)

    @property
    def label(self) -> str:
        return f"{self.model}@{self.connection}"


@dataclass(frozen=True)
class Step:
    index: int
    hop: Hop
    switch_off: tuple[str, ...]  # connections left out of the route during this step


def hops_of(profile: Any, connection_of: Any) -> list[Hop]:
    """The route entries one draft may try, in order, each with the connection its provider runs on."""
    if profile is None:
        return []
    return [Hop(e.position, e.model, str(connection_of(e))) for e in profile.attempts]


def plan_steps(hops: list[Hop]) -> tuple[list[Step], list[str]]:
    """(steps, notes): one step per hop; step k switches off the connections of hops 0..k-1. A hop whose connection
    an earlier hop already uses cannot be reached alone (switching its connection off would drop it too): noted."""
    steps, notes = [], []
    for k, hop in enumerate(hops):
        before = tuple(dict.fromkeys(h.connection for h in hops[:k]))
        if hop.connection in before:
            notes.append(f"{hop.label}: shares its connection with an earlier hop")
            continue
        steps.append(Step(k, hop, before))
    return steps, notes


def drilled(profile: Any, switch_off: tuple[str, ...], connection_of: Any) -> Any:
    """The profile of one step: the entries one draft may try, minus those on a switched-off connection."""
    kept = tuple(e for e in profile.attempts if str(connection_of(e)) not in switch_off)
    return dataclasses.replace(profile, route=kept)


class DrillProfile:
    """The draft reply's live stage profile served under the drill stage, with the current step's connections left
    out (:attr:`switch_off`, set by the run before each probe). Nothing shared changes."""

    def __init__(self, source: Any, connection_of: Any, lender: str = ROUTE_STAGE) -> None:
        self.source = source
        self.connection_of = connection_of
        self.lender = lender
        self.switch_off: tuple[str, ...] = ()

    async def load_route(self, ctx: Any, stage: str) -> Any:
        profile = await self.source.load_route(ctx, self.lender)
        if profile is None:
            return None
        profile = dataclasses.replace(profile, stage=stage)
        return drilled(profile, self.switch_off, self.connection_of) if self.switch_off else profile


def verdict(step: Step, rows: list[dict[str, Any]]) -> tuple[str, str | None]:
    """(verdict, the connection that answered) from the probe's ledger rows of the drill stage."""
    answered = next((r.get("connection_key") for r in rows if r.get("outcome") == "ok"), None)
    if answered == step.hop.connection:
        return PASS, answered
    mine = [r for r in rows if r.get("connection_key") == step.hop.connection]
    if mine and all(r.get("outcome") == "refused" and r.get("refusal_code") in ACCOUNT_LEVEL for r in mine):
        return REFUSED, answered
    return (FAIL, None) if answered is None else (MOVED, answered)


def gateway_stop(result: Any) -> str | None:
    """The gateway's own refusal before any model attempt (the run stops), else None."""
    if result.outcome == "refused" and result.refusal_code not in MODEL_REFUSALS:
        return f"gateway_refused:{result.refusal_code or 'unknown'}"
    return None


def overall(rows: list[dict[str, Any]]) -> bool:
    """ok: no probe failed or moved, and the last step answered."""
    if not rows:
        return False
    last = max(r["step"] for r in rows)
    return all(r["verdict"] in (PASS, REFUSED) for r in rows) and any(
        r["verdict"] == PASS for r in rows if r["step"] == last
    )


def probe_bound(entries: list[tuple[str, Any]], max_out: int) -> float:
    """The worst case of one probe: every remaining entry tried and billed (``entries`` = (model id, catalog prices or
    None)), priced by the shared core (catalog, else its code table, else its high estimate; never 0), plus the
    guardrail units of the scrub."""
    from app.aa_llm import pricing
    from app.privacy.guardrails import USD_PER_TEXT_UNIT, estimated_units

    usage = pricing.Usage(
        input_tokens=math.ceil((len(PROBE_SYSTEM) + len(PROBE_USER)) / CHARS_PER_TOKEN), output_tokens=max_out
    )
    calls = sum(
        pricing.quote(model, usage, catalog=pricing.catalog_rates(*map(float, prices)) if prices else None).cost_usd
        for model, prices in entries
    )
    guard = float(USD_PER_TEXT_UNIT) * estimated_units(PROBE_USER) * GUARD_CALLS_BOUND
    return round(calls + guard, 6)


def blockers(ready: dict[str, Any]) -> list[str]:
    """Why a paid run would be refused (the dry run says so before anything is paid)."""
    out = []
    checks = (
        ("agency_ai_enabled", "the agency's AI switch is off (Settings > AI; the gateway refuses ai_disabled)"),
        ("app_ai_enabled", "AI is off for the whole CRM (CIS admin, CRM app profile)"),
        ("draft_stage_active", "the draft stage has no active profile (kill switch off or no route)"),
    )
    out += [why for key, why in checks if not ready.get(key)]
    if ready.get("provider") == "stub":
        out.append("the provider is the stub (CRM_LLM_PROVIDER is not bedrock): a drill would test nothing")
    if ready.get("agency_month_spent_usd", 0) >= ready.get("agency_budget_usd", 0):
        out.append("the agency's monthly AI budget is used up (budget_exhausted)")
    if not ready.get("steps"):
        out.append("no reachable hop on the draft route: nothing to drill")
    return out


# ── the live parts (database, gateway) ───────────────────────────────────────────────────────────────────────────

RUN_SPEND_SQL = "SELECT coalesce(sum(cost_usd_est), 0)::float AS usd FROM crm.llm_call WHERE job_id = ANY($1::uuid[])"
PROBE_ROWS_SQL = """
SELECT stage, model, connection_key, outcome, refusal_code, error_class, attempt_no, cost_usd_est::float AS usd
  FROM crm.llm_call WHERE job_id = $1 ORDER BY at, attempt_no
"""


@dataclass
class Runtime:
    """What the run needs from the process: the agency, a context factory (``system_tx`` of that agency) and the
    gateway (its ``profiles`` a :class:`DrillProfile`). Tests pass fakes."""

    tenant_id: uuid.UUID
    open_ctx: Any  # () -> async context manager yielding a context with .conn
    gateway: Any
    sleep: Any = asyncio.sleep  # tests pass a fake: the rate pacing never really waits there
    notes: dict[str, Any] = field(default_factory=dict)


def connection_of(gateway: Any) -> Any:
    """Entry -> the connection key its provider writes to the ledger (the gateway's own entry provider)."""

    def label(entry: Any) -> str:
        who = gateway._entry_provider(entry)
        return getattr(who, "connection_key", None) or who.name

    return label


async def readiness(rt: Runtime) -> dict[str, Any]:
    """The dry run's reads, in one read-only pass: the agency's AI switch and month, the CRM app profile, the draft
    route (hops, steps) and the worst case of a probe of each step."""
    from app import platform_settings as ps
    from app.llm import agency_ai, app_profile, budget_limits
    from app.llm.gateway import MONTH_SPEND_SQL

    drill = rt.gateway.profiles
    drill.switch_off = ()
    async with rt.open_ctx() as ctx:
        settings_row = await ctx.conn.fetchrow(agency_ai.SETTINGS_SQL)
        budget = await budget_limits.agency_budget(ctx, settings_row)
        spent = await ctx.conn.fetchval(MONTH_SPEND_SQL)
        app = await app_profile.for_call(ctx.conn)
        profile = await drill.load_route(ctx, STAGE)
    hops = hops_of(profile, drill.connection_of)
    steps, notes = plan_steps(hops)
    max_out = int(ps.get(ps.AI_DRAFT_MAX_TOKENS))
    bounds = {}
    for s in steps:
        entries = drilled(profile, s.switch_off, drill.connection_of).attempts
        bounds[s.index] = probe_bound([(e.model, e.catalog_prices) for e in entries], max_out)
    return {
        "agency_ai_enabled": bool(settings_row and settings_row["ai_enabled"]),
        "agency_budget_usd": float(budget),
        "agency_month_spent_usd": float(spent or 0),
        "app_ai_enabled": app.ai_enabled,
        "draft_stage_active": bool(profile and profile.is_active),
        "provider": rt.gateway.provider.name,
        "hops": [h.label for h in hops],
        "steps": steps,
        "not_drilled": notes,
        "bounds": bounds,
        "rate_ai_per_minute": int(ps.get(ps.RATE_AI)),
    }


def plan_out(ready: dict[str, Any], calls: int) -> dict[str, Any]:
    steps = ready["steps"]
    return {
        "hops": ready["hops"],
        "steps": [{"step": s.index, "switch_off": list(s.switch_off), "expect": s.hop.label} for s in steps],
        "not_drilled": ready["not_drilled"],
        "bound_usd": round(sum(ready["bounds"][s.index] for s in steps) * calls, 6),
    }


async def pace(rt: Runtime) -> float:
    """Wait while the gateway's per-agency rate window is full (without taking a slot); the seconds waited. Never
    longer than one window and a step: a limiter that stays full is the gateway's to refuse."""
    limiter = getattr(rt.gateway, "limiter", None)
    if limiter is None:
        return 0.0
    key = str(rt.tenant_id)
    ceiling = float(getattr(limiter, "window_s", 60.0)) + PACE_STEP_S
    waited = 0.0
    while waited < ceiling and limiter.exhausted(key):
        await rt.sleep(PACE_STEP_S)
        waited += PACE_STEP_S
    return waited


async def send(rt: Runtime, step: Step, job_id: uuid.UUID) -> tuple[Any, list[dict[str, Any]]]:
    """One probe of the step in its own agency transaction (its rows commit with it): the result and its rows."""
    from app.llm.gateway import CallMeta

    rt.gateway.profiles.switch_off = step.switch_off
    async with rt.open_ctx() as ctx:
        result = await rt.gateway.call(
            ctx,
            stage=STAGE,
            role=ROLE,
            prompt=PROBE_USER,
            known=None,
            system=PROBE_SYSTEM,
            meta=CallMeta(prompt_version=PROMPT_VERSION, job_id=job_id),
        )
        rows = [dict(r) for r in await ctx.conn.fetch(PROBE_ROWS_SQL, job_id)]
    return result, rows


async def run_spend(rt: Runtime, job_ids: list[uuid.UUID]) -> float:
    if not job_ids:
        return 0.0
    async with rt.open_ctx() as ctx:
        return float(await ctx.conn.fetchval(RUN_SPEND_SQL, job_ids) or 0.0)


def _emit(obj: dict[str, Any]) -> None:
    print(json.dumps(obj, default=str), flush=True)


async def apply(rt: Runtime, steps: list[Step], calls: int, stop_usd: float, bounds: dict[int, float]) -> dict:
    """Every step, ``calls`` probes each, while the budget allows; stops at the first gateway refusal. The rate cap is
    a wait, not a stop: :func:`pace` before each probe and one retry of a probe refused ``rate_limited``."""
    rows: list[dict[str, Any]] = []
    job_ids: list[uuid.UUID] = []
    stopped = None
    try:
        for step in steps:
            for n in range(1, calls + 1):
                spent = await run_spend(rt, job_ids)
                if spent + bounds[step.index] > stop_usd:
                    stopped = "budget"
                    _emit({"stopped": "budget", "spent_usd": round(spent, 6), "next_step": step.index})
                    break
                waited = await pace(rt)
                if waited:
                    _emit({"paced_s": waited, "next_step": step.index})
                job_ids.append(uuid.uuid4())
                result, ledger = await send(rt, step, job_ids[-1])
                if result.outcome == "refused" and result.refusal_code == RATE_LIMITED:
                    _emit({"rate_limited": step.index, "paced_s": await pace(rt)})
                    job_ids.append(uuid.uuid4())
                    result, ledger = await send(rt, step, job_ids[-1])
                stopped = gateway_stop(result)
                if stopped:
                    _emit({"stopped": stopped, "step": step.index})
                    break
                mine = [r for r in ledger if r.get("stage") == STAGE]
                v, answered = verdict(step, mine)
                row = {
                    "step": step.index,
                    "n": n,
                    "expected": step.hop.label,
                    "switch_off": list(step.switch_off),
                    "answered": answered,
                    "verdict": v,
                    "attempts": [f"{r.get('model')}@{r.get('connection_key')}:{r.get('outcome')}" for r in mine],
                    "cost_usd": round(sum(float(r.get("usd") or 0) for r in ledger), 6),
                }
                rows.append(row)
                _emit(row)
            if stopped:
                break
    finally:
        rt.gateway.profiles.switch_off = ()
    spent = round(await run_spend(rt, job_ids), 6)
    return {"results": rows, "ok": overall(rows) and stopped is None, "stopped": stopped, "spent_usd": spent}


# ── report ────────────────────────────────────────────────────────────────────────────────────────────────────────


def _cell(text: Any) -> str:
    return str(text).replace("|", "\\|").replace("\n", " ")


def report(out: dict[str, Any], plan: dict[str, Any], *, stop_usd: float, agency: str, when: str) -> str:
    lines = [
        f"# {ISSUE} LLM failover drill, CRM draft reply ({when})",
        "",
        f"- Build: `{os.environ.get('GIT_SHA', 'unknown')}`. Stage `{STAGE}` (role {ROLE}) on the live route of "
        f"`{ROUTE_STAGE}`, the switched-off connections left out for the drill only; synthetic agency `{agency}`.",
        f"- Hops in order: {' > '.join(plan['hops']) or '-'}.",
        f"- Spend: **{out['spent_usd']:.6f} USD** of the {stop_usd:.2f} USD budget (the ledger sum of the run's rows, "
        "the guardrail scrub included).",
        f"- Result: {'ok' if out['ok'] else 'NOT ok'}" + (f" (stopped: {out['stopped']})" if out["stopped"] else ""),
        "",
        "| Step | Switched off | Expected | Answered | Verdict | Attempts | USD |",
        "|---|---|---|---|---|---|---|",
    ]
    for r in out["results"]:
        lines.append(
            f"| {r['step']} | {_cell(', '.join(r['switch_off']) or '-')} | {_cell(r['expected'])} | "
            f"{_cell(r['answered'] or '-')} | {r['verdict']} | {_cell(', '.join(r['attempts']) or '-')} | "
            f"{float(r['cost_usd']):.6f} |"
        )
    if plan["not_drilled"]:
        lines += ["", "Not drilled: " + "; ".join(plan["not_drilled"])]
    return "\n".join(lines) + "\n"


# ── entry point ───────────────────────────────────────────────────────────────────────────────────────────────────


def _env(name: str, default: Any = None) -> Any:
    v = os.environ.get(name)
    return v if v not in (None, "") else default


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    ap.add_argument("--apply", action="store_true", default=_env("DRILL_APPLY") == "1", help="make the paid calls")
    ap.add_argument("--stop-usd", type=float, default=_env("DRILL_STOP_USD"), help="the run's budget (USD)")
    ap.add_argument("--calls", type=int, default=_env("DRILL_CALLS", DEFAULT_CALLS), help="probes per step")
    ap.add_argument("--agency", default=_env("DRILL_AGENCY", DEFAULT_AGENCY), help="synthetic agency seed key")
    args = ap.parse_args(argv)
    args.calls = int(args.calls)
    if not 1 <= args.calls <= MAX_CALLS_PER_HOP:
        ap.error(f"--calls must be 1..{MAX_CALLS_PER_HOP}")
    args.stop_usd = float(args.stop_usd) if args.stop_usd not in (None, "") else None
    if args.apply and (args.stop_usd is None or args.stop_usd <= 0):
        ap.error("--apply needs --stop-usd > 0 (the budget of this run)")
    return args


def agency_tenant(key: str) -> uuid.UUID:
    """The tenant id of a synthetic seed agency (app.seed.catalogue); any other key raises."""
    from app.seed.catalogue import AGENCIES

    for agency in AGENCIES:
        if agency.key == key:
            return agency.tenant_id
    raise ValueError(f"not a synthetic seed agency: {key!r}")


async def _build_runtime(agency: str) -> tuple[Runtime, Any]:
    """The process's gateway (app.llm.gateway.build_gateway, the draft's profile served by :class:`DrillProfile`) in
    the agency's system context, after the platform settings snapshot is loaded (lesson S285)."""
    from app import platform_settings as ps
    from app.db import Database
    from app.llm.gateway import build_gateway
    from app.settings import load_settings
    from app.tenancy import synthetic_agency, system_tx
    from app.vault import build_key_provider

    settings = load_settings()
    tenant_id = agency_tenant(agency)
    pool = await Database(settings).pool()
    ps.install(pool)
    await ps.READER.refresh(force=True)
    if not await synthetic_agency(pool, tenant_id):
        raise SystemExit(f"refused: {agency!r} is not an untrashed synthetic, non-pilot agency here")
    gateway = build_gateway(settings, build_key_provider(settings))
    gateway.profiles = DrillProfile(gateway.profiles, connection_of(gateway))
    return Runtime(tenant_id, lambda: system_tx(pool, tenant_id, actor=ACTOR), gateway), pool


async def drill(rt: Runtime, args: argparse.Namespace) -> int:
    """The run on a built runtime (tests call it with fakes)."""
    ready = await readiness(rt)
    plan = plan_out(ready, args.calls)
    head = {
        "app": "crm",
        "stage": STAGE,
        "calls_per_step": args.calls,
        **plan,
        "blockers": blockers(ready),
        "readiness": {k: ready[k] for k in ("agency_ai_enabled", "app_ai_enabled", "draft_stage_active", "provider")},
    }
    if not args.apply:
        _emit({"dry_run": head})
        return 0
    if head["blockers"] or plan["bound_usd"] > args.stop_usd:
        _emit({"refused": head["blockers"] or [f"the bound {plan['bound_usd']} USD is above --stop-usd"], **head})
        return 2
    out = await apply(rt, ready["steps"], args.calls, args.stop_usd, ready["bounds"])
    _emit({"summary": {k: out[k] for k in ("ok", "stopped")}, "spent_usd": out["spent_usd"], "issue": ISSUE})
    when = datetime.now(UTC).strftime("%Y-%m-%d %H:%M UTC")
    text = report(out, plan, stop_usd=args.stop_usd, agency=args.agency, when=when)
    print("=== REPORT BEGIN ===\n" + text + "=== REPORT END ===", flush=True)
    return 0 if out["ok"] else 1


async def _main(args: argparse.Namespace) -> int:
    rt, pool = await _build_runtime(args.agency)
    try:
        return await drill(rt, args)
    finally:
        await pool.close()


def main(argv: list[str] | None = None) -> int:
    return asyncio.run(_main(parse_args(argv)))


if __name__ == "__main__":
    sys.exit(main())
