"""One question to the agency assistant, from the panel to the stored answer (AA-704, root ADR 0026).

Four short transactions and two paid ones; no connection is held while the agency web runs the look-ups. Each request
takes its long slot first (``app/routers/assistant.py``), so one that finds the gate busy leaves nothing behind:

1. :func:`open_turn`: every check that costs nothing (switch, AI on, length, member day cap), then the month cap's
   reserve and the turn's row. Committed before anything is paid.
2. :func:`run_plan` (long slot): the help search and model call 1. The turn is ``planned`` (look-ups to run, or help
   passages to answer from) or closed (a refusal, nothing to answer from, a gateway refusal).
3. The agency web runs the named look-ups with the member's own session (not here).
4. :func:`claim`: the turn belongs to this member, is recent, was not answered yet, and every posted result is of a
   look-up its own plan named; the reserve of call 2. The claim is one UPDATE the database guard (crm-111) holds.
5. :func:`run_answer` (long slot): model call 2, the checks, the stored answer.
6. :func:`abandon`: when 2 or 5 broke, the turn is closed as an error and the reserve counts as spent; when it never
   started, the reserve is given back.

Never in a log line, an audit event or ``crm.llm_call``: a question, an answer, a result. The turn keeps codes in clear
and the two texts sealed, with their placeholders.
"""

from __future__ import annotations

import datetime as dt
import json
import logging
import re
import time
import uuid
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

from app import aa_prices, role_tabs
from app import platform_settings as ps
from app.assistant import answer, corpus, plan, prompts, tools, usage
from app.assistant.links import Allowed
from app.errors import Conflict, Forbidden, Invalid, NotFound, RateLimited
from app.llm.agency_ai import ai_mark
from app.llm.gateway import CallMeta, GatewayResult, LlmGateway
from app.llm.structured import ENABLED_SQL
from app.privacy.known import known_values_for_trip
from app.privacy.placeholder_store import restore_placeholders
from app.tenancy import AnyContext, TenantContext

log = logging.getLogger("app.assistant")

STAGE = "crm_assistant"  # crm.llm_stage_profile / llm_route (crm-112); its audit events name it
ROLE = "writer"
TABLE = "assistant_turn"
AREAS = ("crm", "studio")
LANGS = ("en", "vi")
OTHER_PAGE = "other"
PAGE_KEYS = {
    "crm": frozenset(role_tabs.TABS) | {"onboarding", "trip"},
    "studio": frozenset(
        "dashboard marketplace my-tours aa-prices brand facts create content publish billing activity settings members "
        "add-ons integrations trip-planner help".split()
    ),
}
ANSWER_WINDOW_MIN = 10  # technical-constant: look-ups take seconds; the plan's placeholder map lives 24 h
RETRY_MONTH_S = 3600  # technical-constant: the Retry-After of a cap that lifts at the end of the month
UNAVAILABLE = "unavailable"

DAY_LOCK_SQL = "SELECT pg_advisory_xact_lock(hashtextextended('crm_assistant_day:' || $1::text, 0))"
DAY_COUNT_SQL = """
SELECT count(*) FROM crm.assistant_turn
 WHERE member_id = $1 AND created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
"""
AGENCY_SQL = "SELECT display_name FROM crm.tenant WHERE tenant_id = $1"
TRIP_SQL = "SELECT 1 FROM crm.trip WHERE trip_id = $1 AND deleted_at IS NULL"
INSERT_SQL = """
INSERT INTO crm.assistant_turn (assistant_turn_id, member_id, lang, area, page_key, trip_id, piece_id)
VALUES ($1, $2, $3, $4, $5, $6, $7)
"""
CAPPED_SQL = """
INSERT INTO crm.assistant_turn (assistant_turn_id, member_id, lang, area, page_key, trip_id, piece_id, phase, outcome,
                                error_code, closed_at)
VALUES ($1, $2, $3, $4, $5, $6, $7, 'closed', 'capped', 'assistant_month_cap', now())
"""
PLANNED_SQL = """
UPDATE crm.assistant_turn
   SET phase = $2, topic = $3, tools = $4::jsonb, chunk_ids = $5, top_score = $6, question_enc = $7, plan_call_id = $8,
       link_keys = $9, outcome = $10, refusal_code = $11, error_code = $12, cost_usd = $13, latency_ms = $14,
       closed_at = CASE WHEN $2 = 'closed' THEN now() END
 WHERE assistant_turn_id = $1
"""
TURN_SQL = """
SELECT assistant_turn_id, lang, area, page_key, trip_id, piece_id, phase, topic, tools, chunk_ids, question_enc,
       plan_call_id, link_keys, cost_usd, created_at < now() - make_interval(mins => $3) AS expired
  FROM crm.assistant_turn WHERE assistant_turn_id = $1 AND member_id = $2 AND deleted_at IS NULL
"""
CLAIM_SQL = """
UPDATE crm.assistant_turn SET phase = 'answering'
 WHERE assistant_turn_id = $1 AND member_id = $2 AND phase = 'planned' RETURNING assistant_turn_id
"""
CLOSE_SQL = """
UPDATE crm.assistant_turn
   SET phase = 'closed', closed_at = now(), outcome = $2, refusal_code = $3, error_code = $4,
       cost_usd = greatest(cost_usd, $5), latency_ms = latency_ms + $6, tools = coalesce($7::jsonb, tools),
       link_keys = coalesce($8, link_keys), answer_enc = $9, answer_call_id = $10
 WHERE assistant_turn_id = $1 AND phase <> 'closed'
"""
MAP_SQL = "SELECT placeholder_map_id FROM crm.placeholder_map WHERE llm_call_id = $1"


@dataclass(frozen=True)
class Question:
    """What the panel sends: the text, the page it was asked on, whether a studio session of this agency exists."""

    text: str
    lang: str
    area: str
    page: str
    trip_id: uuid.UUID | None = None
    piece_id: uuid.UUID | None = None
    studio: bool = False


@dataclass(frozen=True)
class Opened:
    turn_id: uuid.UUID
    question: Question
    held: usage.Reservation | None  # None: the month cap refused it (the row says so)


@dataclass(frozen=True)
class Claimed:
    turn_id: uuid.UUID
    row: Any
    results: list[dict[str, Any]]  # [{"tool", "args", "status", "data"}] of planned look-ups, projected
    task_trips: list[uuid.UUID]
    studio: bool
    held: usage.Reservation | None


# ── what is checked before anything is paid ──────────────────────────────────────────────────────────
async def switched_on(ctx: TenantContext) -> bool:
    """The agency's switch, read fresh; a failed settings read means off."""
    return await ps.tenant_get_fail_closed(ctx.conn, ps.ASSISTANT_ENABLED, ctx.tenant_id, False) is True


async def _require_on(ctx: TenantContext) -> None:
    if not await switched_on(ctx):
        raise Forbidden("assistant_disabled", "the assistant is not switched on for this agency")
    if not await ctx.conn.fetchval(ENABLED_SQL):
        raise Conflict("ai_disabled", "AI features are off for this agency (Settings > AI)")


async def _day_limit(ctx: TenantContext) -> int:
    return int(await ps.tenant_get(ctx.conn, ps.ASSISTANT_TURNS_PER_DAY, ctx.tenant_id))


def _seconds_to_midnight(now: dt.datetime | None = None) -> int:
    now = now or dt.datetime.now(dt.UTC)
    midnight = (now + dt.timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
    return max(1, int((midnight - now).total_seconds()))


async def config(ctx: TenantContext) -> dict[str, Any]:
    """What the panel needs before the first question; answers while the assistant is off too."""
    enabled = await switched_on(ctx)
    limit = await _day_limit(ctx)
    used = int(await ctx.conn.fetchval(DAY_COUNT_SQL, ctx.member_id)) if enabled else 0
    return {
        "enabled": enabled,
        "ai_enabled": bool(await ctx.conn.fetchval(ENABLED_SQL)),
        "max_question_chars": int(ps.get(ps.ASSISTANT_QUESTION_MAX_CHARS)),
        "max_tools_per_turn": int(ps.get(ps.ASSISTANT_MAX_TOOLS)),
        "tool_timeout_ms": int(ps.get(ps.ASSISTANT_TOOL_TIMEOUT_MS)),
        "turns_per_day": limit,
        "turns_left_today": max(0, limit - used),
        "retention_days": int(ps.get(ps.ASSISTANT_RETENTION_DAYS)),
    }


async def open_turn(ctx: TenantContext, question: Question) -> Opened:
    await _require_on(ctx)
    limit = int(ps.get(ps.ASSISTANT_QUESTION_MAX_CHARS))
    if len(question.text) > limit:
        raise Invalid("question_too_long", f"at most {limit} characters", max_chars=limit)
    trip_id = question.trip_id
    if trip_id is not None and await ctx.conn.fetchval(TRIP_SQL, trip_id) is None:
        trip_id = None  # another agency's, a deleted one: the page has no trip as far as the assistant knows
    page = question.page if question.page in PAGE_KEYS[question.area] else OTHER_PAGE
    question = Question(question.text, question.lang, question.area, page, trip_id, question.piece_id, question.studio)
    # one member's questions are counted one at a time, so two at once cannot both take the last one
    await ctx.conn.execute(DAY_LOCK_SQL, str(ctx.member_id))
    if int(await ctx.conn.fetchval(DAY_COUNT_SQL, ctx.member_id)) >= await _day_limit(ctx):
        raise RateLimited("assistant_day_cap", _seconds_to_midnight(), "no questions left today")
    turn_id = uuid.uuid4()
    held = await usage.reserve(ctx, new_turn=True)
    await ctx.conn.execute(
        INSERT_SQL if held else CAPPED_SQL,
        turn_id,
        ctx.member_id,
        question.lang,
        question.area,
        question.page,
        question.trip_id,
        question.piece_id,
    )
    ctx.audit("create", "allowed" if held else "denied", TABLE, str(turn_id))
    if held is None:
        _log_line(turn_id, "capped", code="assistant_month_cap")
    return Opened(turn_id, question, held)


def month_cap_refusal() -> RateLimited:
    return RateLimited("assistant_month_cap", RETRY_MONTH_S, "the assistant has reached its limit for this month")


# ── call 1 ───────────────────────────────────────────────────────────────────────────────────────────
async def _allowed(ctx: TenantContext, *, studio: bool, trip_id: Any, piece_id: Any) -> Allowed:
    tabs = role_tabs.tabs_for(ctx.member_role, await role_tabs.read(ctx), await aa_prices.switch(ctx))
    return Allowed(tabs, studio, trip_id, piece_id)


async def _known(ctx: TenantContext, vault: Any, trip_id: uuid.UUID | None) -> Any:
    return None if trip_id is None else await known_values_for_trip(ctx, vault, trip_id)


async def agency_name(ctx: AnyContext) -> str:
    """The name of the agency the question is asked in, from the database. Both prompts hold it, so that a question
    about an agency with another name is refused."""
    return str(await ctx.conn.fetchval(AGENCY_SQL, ctx.tenant_id) or "")


def _error_code(result: GatewayResult) -> str:
    raw = (result.refusal_code or result.error_class or "").lower()
    return raw if re.fullmatch(r"[a-z][a-z0-9_]{0,60}", raw) else "gateway_error"


@dataclass(frozen=True)
class _Planned:
    phase: str
    plan: plan.Plan
    outcome: str | None = None
    error: str | None = None


def _decide(result: GatewayResult, found: plan.Plan | None, hits: list[corpus.Hit]) -> _Planned:
    """How the plan call left the turn."""
    if result.outcome != "ok":
        return _Planned("closed", plan.Plan(), "error", _error_code(result))
    if found is None:
        return _Planned("closed", plan.Plan(), "error", "plan_unreadable")
    if found.refusal:
        return _Planned("closed", found, "refused")
    if not found.calls and not hits:
        return _Planned("closed", found, "no_answer")
    return _Planned("planned", found)


@dataclass(frozen=True)
class PlanStep:
    """What call 1 decided, before anything is stored."""

    result: GatewayResult
    done: _Planned
    hits: list[corpus.Hit]


async def plan_step(
    ctx: AnyContext, gateway: LlmGateway, q: Question, allowed: Allowed, known: Any, turn_id: uuid.UUID
) -> PlanStep:
    """The help search, model call 1 and its checks. Writes nothing but the ledger's rows; the paid red-team
    (``scripts/aa704_redteam_assistant.py``) runs this same function."""
    offered = [t for t in tools.offered(trip=q.trip_id is not None, piece=q.piece_id is not None)
               if q.studio or not t.studio]  # fmt: skip
    hits = corpus.search(q.text, q.lang)
    result = await gateway.call(
        ctx,
        stage=STAGE,
        role=ROLE,
        prompt=prompts.plan_user(q.text, q.lang, q.area, q.page, await agency_name(ctx)),
        system=prompts.plan_system(offered, allowed.keys()),
        known=known,
        meta=CallMeta(prompt_version=prompts.PLAN_VERSION, job_id=turn_id),
    )
    return PlanStep(result, _decide(result, plan.check(result.text, offered, allowed.keys()), hits), hits)


async def run_plan(
    ctx: TenantContext, gateway: LlmGateway, vault: Any, opened: Opened, held: usage.Reservation
) -> dict[str, Any]:
    started = time.monotonic()
    q, turn_id = opened.question, opened.turn_id
    allowed = await _allowed(ctx, studio=q.studio, trip_id=q.trip_id, piece_id=q.piece_id)
    step = await plan_step(ctx, gateway, q, allowed, await _known(ctx, vault, q.trip_id), turn_id)
    result, done, hits = step.result, step.done, step.hits
    keys = [done.plan.link] if done.plan.link else []
    asked = prompts.between("question", result.scrubbed_prompt)
    cost = await usage.turn_cost(ctx, turn_id)
    await ctx.conn.execute(
        PLANNED_SQL,
        turn_id,
        done.phase,
        done.plan.topic,
        json.dumps(done.plan.calls),
        [h.chunk.id for h in hits],
        Decimal(str(round(hits[0].score, 3))) if hits else None,
        await vault.encrypt(TABLE, "question_enc", turn_id, asked) if asked else None,
        uuid.UUID(result.llm_call_id) if result.llm_call_id else None,
        keys,
        done.outcome,
        done.plan.refusal,
        done.error,
        cost,
        _ms(started),
    )
    await usage.settle(ctx, held, cost)
    if done.phase == "closed":
        _log_line(turn_id, done.outcome, code=done.plan.refusal or done.error, topic=done.plan.topic, cost=cost,
                  passages=len(hits), ms=_ms(started))  # fmt: skip
        return _closed(turn_id, done.outcome, refusal=done.plan.refusal, error=done.error, links=allowed.build(keys))
    return {
        "turn_id": str(turn_id),
        "status": "planned",
        "tools": [c["tool"] for c in done.plan.calls],
        "calls": done.plan.calls,
    }


# ── the claim ────────────────────────────────────────────────────────────────────────────────────────
def match_results(
    planned: list[dict[str, Any]], posted: list[dict[str, Any]]
) -> tuple[list[dict[str, Any]], list[uuid.UUID]]:
    """Each planned look-up with what was posted for it, projected. A result of a look-up the plan did not name, or one
    posted twice, refuses the request (the turn stays open)."""
    by_name = {p["tool"]: p for p in posted}
    if len(by_name) != len(posted) or set(by_name) - {c["tool"] for c in planned}:
        raise Invalid("tool_not_planned", "send one result for each look-up of this question's plan, nothing else")
    results, trips = [], []
    for call in planned:
        name = call["tool"]
        got = by_name.get(name, {})
        held = tools.project(name, got.get("data")) if got.get("status") == "ok" else {}
        results.append({**call, "status": "ok" if held else UNAVAILABLE, **({"data": held} if held else {})})
        if name == "my_tasks" and held:
            trips = tools.task_trip_ids(got.get("data"))
    return results, trips


async def claim(ctx: TenantContext, turn_id: uuid.UUID, posted: list[dict[str, Any]], *, studio: bool) -> Claimed:
    await _require_on(ctx)
    row = await ctx.conn.fetchrow(TURN_SQL, turn_id, ctx.member_id, ANSWER_WINDOW_MIN)
    if row is None:  # unknown, another member's, another agency's: one answer for all
        raise NotFound("turn_not_found", "no question with this id")
    if row["phase"] != "planned":
        raise Conflict("turn_used", "this question was already answered or is not ready for an answer")
    if row["expired"]:
        raise Conflict("turn_expired", "ask the question again")
    results, trips = match_results(json.loads(row["tools"]), posted)
    held = await usage.reserve(ctx, new_turn=False)
    if held is None:
        await _close(ctx, turn_id, "capped", error="assistant_month_cap")
        _log_line(turn_id, "capped", code="assistant_month_cap")
    elif await ctx.conn.fetchval(CLAIM_SQL, turn_id, ctx.member_id) is None:  # another request took it in between
        raise Conflict("turn_used", "this question was already answered")
    return Claimed(turn_id, row, results, trips, studio, held)


# ── call 2 ───────────────────────────────────────────────────────────────────────────────────────────
async def _question_of(ctx: TenantContext, vault: Any, row: Any) -> str:
    """The question as the member typed it: the sealed text with the plan call's placeholders put back. It goes through
    the filter again with call 2."""
    turn_id = row["assistant_turn_id"]
    text = await vault.decrypt(TABLE, "question_enc", turn_id, bytes(row["question_enc"]))
    map_id = await ctx.conn.fetchval(MAP_SQL, row["plan_call_id"])
    return text if map_id is None else await restore_placeholders(ctx, vault, map_id, text)


@dataclass(frozen=True)
class AnswerStep:
    """What call 2 answered, checked, before anything is stored."""

    result: GatewayResult
    found: answer.Answer | None
    outcome: str
    error: str | None
    ran: list[str]  # the look-ups whose data was given
    keys: list[str]  # the links to show


async def answer_step(
    ctx: AnyContext,
    gateway: LlmGateway,
    question: str,
    results: list[dict[str, Any]],
    chunks: list[corpus.Chunk],
    allowed: Allowed,
    *,
    lang: str,
    link_keys: list[str],
    known: Any,
    turn_id: uuid.UUID,
) -> AnswerStep:
    """Model call 2 and its checks. Writes nothing but the ledger's rows; the paid red-team runs this same function."""
    result = await gateway.call(
        ctx,
        stage=STAGE,
        role=ROLE,
        prompt=prompts.answer_user(question, results, await agency_name(ctx)),
        system=prompts.answer_system(chunks, allowed.keys(), lang),
        known=known,
        meta=CallMeta(prompt_version=prompts.ANSWER_VERSION, job_id=turn_id),
    )
    ran = [r["tool"] for r in results if r["status"] == "ok"]
    found = answer.check(result.text, [c.id for c in chunks], ran) if result.outcome == "ok" else None
    outcome, error = _answer_outcome(result, found)
    keys = [] if found is None else allowed.pick(found.links or link_keys, found.tools)
    return AnswerStep(result, found, outcome, error, ran, keys)


async def run_answer(
    ctx: TenantContext, gateway: LlmGateway, vault: Any, claimed: Claimed, held: usage.Reservation
) -> dict[str, Any]:
    started = time.monotonic()
    row, turn_id = claimed.row, claimed.turn_id
    allowed = await _allowed(ctx, studio=claimed.studio, trip_id=row["trip_id"], piece_id=row["piece_id"])
    chunks = corpus.by_ids(list(row["chunk_ids"]))
    question = await _question_of(ctx, vault, row)
    step = await answer_step(
        ctx,
        gateway,
        question,
        claimed.results,
        chunks,
        allowed,
        lang=row["lang"],
        link_keys=list(row["link_keys"]),
        known=await _known(ctx, vault, row["trip_id"]),
        turn_id=turn_id,
    )
    result, found, outcome, error, ran, keys = (
        step.result,
        step.found,
        step.outcome,
        step.error,
        step.ran,
        step.keys,
    )
    cost = await usage.turn_cost(ctx, turn_id)
    sealed = await vault.encrypt(TABLE, "answer_enc", turn_id, found.text) if found and found.text else None
    await _close(
        ctx,
        turn_id,
        outcome,
        refusal=found.refusal if found else None,
        error=error,
        cost=cost,
        ms=_ms(started),
        ran=[{k: r[k] for k in ("tool", "args", "status")} for r in claimed.results],
        keys=keys,
        answer_enc=sealed,
        call_id=result.llm_call_id,
    )
    await usage.settle(ctx, held, max(Decimal(0), cost - row["cost_usd"]))
    _log_line(turn_id, outcome, code=(found.refusal if found else None) or error, topic=row["topic"], cost=cost,
              passages=len(chunks), tools=ran, ms=_ms(started))  # fmt: skip
    links = allowed.build(keys, claimed.task_trips)
    if found is None or found.refusal:
        return _closed(turn_id, outcome, refusal=found.refusal if found else None, error=error, links=links)
    shown = found.text
    if result.placeholder_map_id:
        shown = await restore_placeholders(ctx, vault, uuid.UUID(result.placeholder_map_id), shown)
    titles = {c.id: c.title for c in chunks}
    return {
        **_closed(turn_id, outcome, links=links),
        "text": answer.after_restore(shown),
        "sources": [{"kind": "help", "id": c, "title": titles[c]} for c in found.chunk_ids]
        + [{"kind": "lookup", "id": t} for t in found.tools],
    }


def _answer_outcome(result: GatewayResult, found: answer.Answer | None) -> tuple[str, str | None]:
    if result.outcome != "ok":
        return "error", _error_code(result)
    if found is None:
        return "error", "answer_unreadable"
    if found.refusal:
        return "refused", None
    return ("no_answer" if found.no_answer else "answered"), None


# ── the end of a turn ────────────────────────────────────────────────────────────────────────────────
async def _close(
    ctx: TenantContext,
    turn_id: uuid.UUID,
    outcome: str,
    *,
    refusal: str | None = None,
    error: str | None = None,
    cost: Decimal = Decimal(0),
    ms: int = 0,
    ran: list[dict[str, Any]] | None = None,
    keys: list[str] | None = None,
    answer_enc: bytes | None = None,
    call_id: str | None = None,
) -> None:
    await ctx.conn.execute(
        CLOSE_SQL,
        turn_id,
        outcome,
        refusal,
        error,
        cost,
        ms,
        None if ran is None else json.dumps(ran),
        keys,
        answer_enc,
        uuid.UUID(call_id) if call_id else None,
    )


async def abandon(ctx: TenantContext, turn_id: uuid.UUID, held: usage.Reservation, *, started: bool) -> None:
    """The paid step ended without an answer: the turn ends as an error. ``started``: its transaction broke and rolled
    back, its ledger rows with it, so the reserve counts as spent and the month cap never counts too little. Not
    started: nothing was filtered or called, so the reserve is given back at no cost."""
    spent = held.amount if started else Decimal(0)
    code = "internal_error" if started else "not_started"
    cost = await usage.turn_cost(ctx, turn_id) + spent
    await _close(ctx, turn_id, "error", error=code, cost=cost)
    await usage.settle(ctx, held, spent)
    _log_line(turn_id, "error", code=code, cost=cost)


def _closed(
    turn_id: uuid.UUID,
    outcome: str | None,
    *,
    refusal: str | None = None,
    error: str | None = None,
    links: list[dict[str, str]] | None = None,
) -> dict[str, Any]:
    return {
        "turn_id": str(turn_id),
        "status": "closed",
        "tools": [],
        "calls": [],
        "outcome": outcome,
        "refusal_code": refusal,
        "error_code": error,
        "text": None,
        "sources": [],
        "links": links or [],
        "ai": ai_mark(dt.datetime.now(dt.UTC).isoformat()),
    }


def _ms(started: float) -> int:
    return max(0, int((time.monotonic() - started) * 1000))


def _log_line(
    turn_id: uuid.UUID,
    outcome: str | None,
    *,
    code: str | None = None,
    topic: str | None = None,
    cost: Decimal = Decimal(0),
    passages: int = 0,
    tools: list[str] | None = None,
    ms: int = 0,
) -> None:
    """One line per closed turn: ids, codes, counts, cost, time. Never a text.
    ``why``: the log filter masks ``code=``."""
    log.info(
        "crm_assistant_turn turn=%s outcome=%s why=%s topic=%s tools=%s passages=%d cost_usd=%s ms=%d",
        turn_id,
        outcome,
        code or "-",
        topic or "-",
        ",".join(tools or []) or "-",
        passages,
        cost,
        ms,
    )
