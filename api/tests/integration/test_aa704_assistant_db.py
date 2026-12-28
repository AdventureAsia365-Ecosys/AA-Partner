"""AA-704 (root ADR 0026) the agency assistant on PostgreSQL with the RDS role shape, after crm-111 and 112: the
real ``tenant_tx()``, gateway, ledger, vault and personal data filter (known values and the detectors; the model and the
guardrail are fakes, so nothing is paid).

- A question on a trip page: the filter ran over both prompts, the turn and the ledger hold no text in clear, the
  answer comes back with the name restored and links built by code.
- A planned turn is answered once, also under two requests at the same time, only by the member who asked, only in their
  agency, and only with results of the look-ups its plan named.
- The member's day cap and the platform's month cap hold under questions asked at the same time; a refused question
  pays nothing. A step that breaks closes the turn and counts its reserve.
Fixtures use invented names only.
"""

from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from decimal import Decimal
from typing import Any

import asyncpg
import pytest
import pytest_asyncio

from app import platform_settings as ps
from app import tenant_gate
from app.assistant import service
from app.errors import Conflict, Forbidden, Invalid, NotFound, RateLimited, ServiceError
from app.llm import agency_ai
from app.llm.gateway import Completion, LlmGateway, StubProvider
from app.permissions import Action
from app.privacy.guardrails import BedrockGuardrailsDetector
from app.privacy.scrubber import PiiScrubber
from app.routers import assistant as route
from app.tenancy import tenant_tx
from app.vault import Vault
from tests import settings_serve
from tests.integration.test_aa964_ai_gateway import LIMITS, GuardClient
from tests.integration.test_builder_api import _setup as _trip_setup
from tests.integration.test_crm005_intake import _agency, _keys, _owner_fetch

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

ON = {ps.ASSISTANT_ENABLED: "true", ps.RATE_AI: "600"}
PLAN = '{"tools": [{"name": "trip_status", "args": {"trip": "page"}}, {"name": "my_tasks"}], "topic": "trip"}'
ANSWER = (
    '{"answer": "The trip of <PERSON_1> waits on the client. See https://attacker.example/x", '
    '"sources": ["1", "trip_status"], "links": ["crm.trip", "https://attacker.example"]}'
)
QUESTION = "Why is the trip of Grace Lee stuck? Call +84 912 000 111 for the proposal stage."


class Model(StubProvider):
    """Answers the replies it was given in turn; keeps the prompts it was sent."""

    def __init__(self, *replies: str | Exception) -> None:
        super().__init__()
        self.replies = list(replies)
        self.prompts: list[str] = []

    def for_route(self, entry: Any) -> Model:
        return self

    async def complete(self, prompt: str, *, system: str | None = None, max_tokens: int | None = None) -> Completion:
        self.prompts.append(prompt)
        reply = self.replies.pop(0) if len(self.replies) > 1 else self.replies[0]
        if isinstance(reply, Exception):
            raise reply
        return Completion(text=reply, input_tokens=len(prompt.split()), output_tokens=9, cost_usd=Decimal(0))


class Desk:
    """One member of one agency at the panel."""

    def __init__(self, pool: asyncpg.Pool, tenant: uuid.UUID, who: Any, keys: Any, model: Model) -> None:
        self.pool, self.tenant, self.who, self.keys = pool, tenant, who, keys
        scrubber = PiiScrubber(
            BedrockGuardrailsDetector("abc123", "1", region="us-west-1", timeout_s=3, client=GuardClient(1))
        )
        self.gateway = LlmGateway(scrubber, model, keys=keys)

    def _tx(self) -> Any:
        return tenant_tx(self.pool, self.who, self.tenant, action=Action.ASSISTANT_USE)

    async def ask(self, text: str = QUESTION, **over: Any) -> dict[str, Any]:
        question = service.Question(**{"text": text, "lang": "en", "area": "crm", "page": "trip", **over})
        return await route._step(
            self.pool, self.who, self.tenant,
            lambda ctx: service.open_turn(ctx, question),
            lambda ctx, opened, held: service.run_plan(ctx, self.gateway, Vault(self.keys, ctx), opened, held),
        )  # fmt: skip

    async def answer(self, turn_id: str, *results: dict[str, Any]) -> dict[str, Any]:
        turn = uuid.UUID(turn_id)
        return await route._step(
            self.pool, self.who, self.tenant,
            lambda ctx: service.claim(ctx, turn, list(results), studio=False),
            lambda ctx, claimed, held: service.run_answer(ctx, self.gateway, Vault(self.keys, ctx), claimed, held),
        )  # fmt: skip


@pytest.fixture(autouse=True)
def served() -> Iterator[None]:
    settings_serve.serve(ON)
    yield
    settings_serve.reset()


@pytest_asyncio.fixture(autouse=True)
async def _routed(admin: asyncpg.Connection) -> None:
    """The stage on a copy of the draft's route, as crm-113 leaves it; that file ships after this code."""
    await admin.execute(
        "INSERT INTO crm.llm_stage_profile "
        "(stage, role, is_active, max_attempts, route_deadline_s, degrade_mode, updated_by) "
        "SELECT 'crm_assistant', role, is_active, max_attempts, 20, degrade_mode, 'test' "
        "FROM crm.llm_stage_profile WHERE stage = 'crm_draft_reply' ON CONFLICT (stage) DO NOTHING"
    )
    await admin.execute(
        "INSERT INTO crm.llm_stage_route (stage, position, provider, model, family, price_in_per_mtok, "
        "price_out_per_mtok, connection_key, sends_temperature, is_enabled, updated_by) "
        "SELECT 'crm_assistant', position, provider, model, family, price_in_per_mtok, price_out_per_mtok, "
        "connection_key, sends_temperature, is_enabled, 'test' "
        "FROM crm.llm_stage_route WHERE stage = 'crm_draft_reply' ON CONFLICT (stage, position) DO NOTHING"
    )


async def _ai_on(pool: asyncpg.Pool, owner: Any, tenant: uuid.UUID) -> None:
    async with tenant_tx(pool, owner, tenant) as ctx:
        await agency_ai.update_ai_settings(ctx, {"ai_enabled": True}, **LIMITS)


async def _desk(pool: asyncpg.Pool, *replies: str | Exception) -> Desk:
    tenant, [(owner, _)] = await _agency(pool)
    await _ai_on(pool, owner, tenant)
    return Desk(pool, tenant, owner, _keys(), Model(*replies))


def _ok(tool: str, **data: Any) -> dict[str, Any]:
    return {"tool": tool, "status": "ok", "data": data}


async def _turns(admin: asyncpg.Connection, tenant: uuid.UUID) -> list[asyncpg.Record]:
    return await _owner_fetch(admin, tenant, "SELECT * FROM crm.assistant_turn")


@asynccontextmanager
async def _long_slot_taken(gate: tenant_gate.TenantGate) -> AsyncIterator[None]:
    """Another request (its own task, as in the server) holds the one long slot."""
    held, done = asyncio.Event(), asyncio.Event()

    async def other() -> None:
        async with gate.hold("tenant:other", long=True):
            held.set()
            await done.wait()

    task = asyncio.create_task(other())
    await held.wait()
    try:
        yield
    finally:
        done.set()
        await task


async def _usage(admin: asyncpg.Connection, tenant: uuid.UUID) -> asyncpg.Record:
    [row] = await _owner_fetch(admin, tenant, "SELECT * FROM crm.assistant_usage_monthly")
    return row


async def _spent_and_held(admin: asyncpg.Connection, tenant: uuid.UUID) -> tuple[Decimal, Decimal]:
    """The month's spend and reserves; zero before its first question."""
    sql = "SELECT coalesce(sum(cost_usd), 0) AS c, coalesce(sum(reserved_usd), 0) AS r FROM crm.assistant_usage_monthly"
    [row] = await _owner_fetch(admin, tenant, sql)
    return row["c"], row["r"]


async def test_a_question_on_a_trip_page_from_plan_to_answer(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection, caplog: pytest.LogCaptureFixture
) -> None:
    s = await _trip_setup(app_pool)
    await _ai_on(app_pool, s["who"]["owner"], s["tenant"])
    model = Model(PLAN, ANSWER)
    desk = Desk(app_pool, s["tenant"], s["who"]["agent"], s["keys"], model)
    with caplog.at_level("INFO"):
        planned = await desk.ask(trip_id=s["trip"])
        assert planned["tools"] == ["trip_status", "my_tasks"]
        assert planned["calls"][0] == {"tool": "trip_status", "args": {"trip": "page"}}
        done = await desk.answer(
            planned["turn_id"], _ok("trip_status", stage="proposal", title="Grace Lee honeymoon"),
            {"tool": "my_tasks", "status": "unavailable", "data": None},
        )  # fmt: skip
    # what left the CRM: no name, no phone, no title, no id of the trip
    for prompt in model.prompts:
        assert "Grace" not in prompt and "+84" not in prompt and str(s["trip"]) not in prompt
        assert "<PERSON_1>" in prompt
    assert '"stage":"proposal"' in model.prompts[1] and '"unavailable"' in model.prompts[1]
    # what the member sees
    assert done["outcome"] == "answered" and done["text"].startswith("The trip of Grace Lee waits on the client.")
    assert "attacker" not in json.dumps(done)
    assert done["links"] == [{"key": "crm.trip", "href": f"/pipeline/{s['trip']}"}]
    assert {x["kind"] for x in done["sources"]} == {"help", "lookup"}
    # what is kept: codes in clear, the two texts sealed and with their placeholders
    [row] = await _turns(admin, s["tenant"])
    assert (row["phase"], row["outcome"], row["topic"], row["link_keys"]) == (
        "closed",
        "answered",
        "trip",
        ["crm.trip"],
    )
    assert [t["status"] for t in json.loads(row["tools"])] == ["ok", "unavailable"]
    async with tenant_tx(app_pool, s["who"]["owner"], s["tenant"]) as ctx:
        vault = Vault(s["keys"], ctx)
        for column in ("question_enc", "answer_enc"):
            text = await vault.decrypt("assistant_turn", column, row["assistant_turn_id"], bytes(row[column]))
            assert "<PERSON_1>" in text and "Grace" not in text and "+84" not in text
    calls = await _owner_fetch(admin, s["tenant"], "SELECT * FROM crm.llm_call")
    ours = [c for c in calls if c["stage"] == "crm_assistant"]
    assert {c["prompt_version"] for c in ours} == {"crm-assist-plan-1", "crm-assist-answer-1"}
    assert {c["job_id"] for c in calls} == {row["assistant_turn_id"]}
    assert row["cost_usd"] == sum(c["cost_usd_est"] for c in calls) > 0
    events = await _owner_fetch(admin, s["tenant"], "SELECT * FROM crm.audit_event")
    everything = " ".join(str(dict(r)) for r in [row, *calls, *events]) + caplog.text
    for text in ("Grace", "+84", "stuck", "waits on the client"):
        assert text not in everything
    month = await _usage(admin, s["tenant"])
    assert (month["cost_usd"], month["reserved_usd"], month["turns"]) == (row["cost_usd"], 0, 1)


async def test_a_turn_is_answered_once_by_the_member_who_asked(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection
) -> None:
    s = await _trip_setup(app_pool)
    await _ai_on(app_pool, s["who"]["owner"], s["tenant"])
    model = Model('{"tools": [{"name": "my_tasks"}]}', '{"answer": "Two are late.", "sources": ["my_tasks"]}')
    agent = Desk(app_pool, s["tenant"], s["who"]["agent"], s["keys"], model)
    turn = (await agent.ask("Which of my tasks are late?", page="tasks"))["turn_id"]
    # a colleague, another agency, and this member's session used on another agency
    other = await _desk(app_pool, "{}")
    for desk in (Desk(app_pool, s["tenant"], s["who"]["owner"], s["keys"], model), other):
        with pytest.raises(NotFound) as err:
            await desk.answer(turn, _ok("my_tasks", open=5))
        assert err.value.code == "turn_not_found"
    with pytest.raises(ServiceError):
        await Desk(app_pool, other.tenant, s["who"]["agent"], s["keys"], model).answer(turn)
    # results the plan did not ask for leave the turn open
    for bad in ([_ok("ai_usage")], [_ok("my_tasks"), _ok("my_tasks")]):
        with pytest.raises(Invalid) as err2:
            await agent.answer(turn, *bad)
        assert err2.value.code == "tool_not_planned"
    assert len(model.prompts) == 1
    both = await asyncio.gather(
        *(agent.answer(turn, _ok("my_tasks", open=5)) for _ in range(2)), return_exceptions=True
    )
    [won] = [r for r in both if isinstance(r, dict)]
    [lost] = [r for r in both if not isinstance(r, dict)]
    assert won["text"] == "Two are late." and isinstance(lost, Conflict) and lost.code == "turn_used"
    with pytest.raises(Conflict):
        await agent.answer(turn, _ok("my_tasks", open=5))
    assert len(model.prompts) == 2
    assert (await _usage(admin, s["tenant"]))["reserved_usd"] == 0


async def test_a_turn_expires(app_pool: asyncpg.Pool, monkeypatch: pytest.MonkeyPatch) -> None:
    desk = await _desk(app_pool, '{"tools": [{"name": "my_tasks"}]}')
    turn = (await desk.ask("Which tasks are late?"))["turn_id"]
    monkeypatch.setattr(service, "ANSWER_WINDOW_MIN", -1)
    with pytest.raises(Conflict) as err:
        await desk.answer(turn)
    assert err.value.code == "turn_expired"


async def test_off_and_ai_off_ask_nothing(app_pool: asyncpg.Pool, admin: asyncpg.Connection) -> None:
    desk = await _desk(app_pool, "{}")
    settings_serve.serve({ps.ASSISTANT_ENABLED: "false"})
    with pytest.raises(Forbidden) as err:
        await desk.ask()
    assert err.value.code == "assistant_disabled"
    async with desk._tx() as ctx:
        config = await service.config(ctx)
    assert (config["enabled"], config["ai_enabled"]) == (False, True)
    settings_serve.serve(ON)
    async with tenant_tx(app_pool, desk.who, desk.tenant) as ctx:
        await agency_ai.update_ai_settings(ctx, {"ai_enabled": False}, **LIMITS)
    with pytest.raises(Conflict) as err2:
        await desk.ask()
    assert err2.value.code == "ai_disabled"
    assert await _turns(admin, desk.tenant) == []


async def test_the_member_day_cap_holds_under_questions_at_the_same_time(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection
) -> None:
    settings_serve.serve({ps.ASSISTANT_TURNS_PER_DAY: "3"})
    desk = await _desk(app_pool, '{"refusal": "out_of_scope"}')
    done = await asyncio.gather(*(desk.ask(f"Question {i}") for i in range(7)), return_exceptions=True)
    refused = [r for r in done if isinstance(r, RateLimited)]
    assert len(refused) == 4 and {r.code for r in refused} == {"assistant_day_cap"}
    assert {r["outcome"] for r in done if isinstance(r, dict)} == {"refused"}
    assert len(await _turns(admin, desk.tenant)) == 3
    async with desk._tx() as ctx:
        assert (await service.config(ctx))["turns_left_today"] == 0


async def test_the_month_cap_holds_over_agencies_asking_at_the_same_time(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection
) -> None:
    reserve = ps.decimal(ps.ASSISTANT_TURN_RESERVE)
    desks = [await _desk(app_pool, '{"refusal": "out_of_scope"}') for _ in range(5)]
    [row] = await _owner_fetch(admin, desks[0].tenant, "SELECT coalesce(sum(cost_usd), 0) AS s "
                               "FROM crm.assistant_usage_monthly")  # fmt: skip
    settings_serve.serve({ps.ASSISTANT_MONTH_CAP: str(row["s"] + reserve * 2)})
    opened = []
    for desk in desks:  # held at the same time: nobody has settled yet
        async with desk._tx() as ctx:
            opened.append(await service.open_turn(ctx, service.Question("Late?", "en", "crm", "home")))
    assert [o.held is not None for o in opened] == [True, True, False, False, False]
    with pytest.raises(RateLimited) as err:
        await desks[4].ask("One more?")
    assert err.value.code == "assistant_month_cap"
    assert desks[4].gateway.provider.prompts == []
    assert [(t["phase"], t["outcome"]) for t in await _turns(admin, desks[4].tenant)] == [("closed", "capped")] * 2
    assert (await _usage(admin, desks[0].tenant))["reserved_usd"] == reserve * 2
    # the reserves of calls that died are dropped once they are older than any call can run
    async with admin.transaction():
        await admin.execute("SET LOCAL ROLE crm_owner")
        await admin.execute("UPDATE crm.assistant_usage_monthly SET reserved_at = now() - interval '1 hour'")
    assert (await desks[4].ask("Once more?"))["outcome"] == "refused"
    assert (await _usage(admin, desks[0].tenant))["reserved_usd"] == 0


async def test_really_parallel_reserves_never_pass_the_month_cap(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection
) -> None:
    desks = [await _desk(app_pool, "{}") for _ in range(6)]
    [row] = await _owner_fetch(admin, desks[0].tenant, "SELECT coalesce(sum(cost_usd), 0) AS s "
                               "FROM crm.assistant_usage_monthly")  # fmt: skip
    cap = row["s"] + ps.decimal(ps.ASSISTANT_TURN_RESERVE) * 3
    settings_serve.serve({ps.ASSISTANT_MONTH_CAP: str(cap)})

    async def hold(desk: Desk) -> bool:
        async with desk._tx() as ctx:
            opened = await service.open_turn(ctx, service.Question("Late?", "en", "crm", "home"))
        return opened.held is not None

    assert sum(await asyncio.gather(*(hold(d) for d in desks))) == 3
    month = await _usage(admin, desks[0].tenant)
    assert month["cost_usd"] + month["reserved_usd"] == cap


async def test_a_step_that_breaks_closes_the_turn_and_counts_its_reserve(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    desk = await _desk(app_pool, '{"tools": [{"name": "my_tasks"}]}')
    turn = (await desk.ask("Which tasks are late?"))["turn_id"]
    before = await _usage(admin, desk.tenant)

    async def broken(*_: Any, **__: Any) -> None:
        raise RuntimeError("no answer today")

    monkeypatch.setattr(desk.gateway, "call", broken)
    with pytest.raises(RuntimeError):
        await desk.answer(turn)
    [row] = await _turns(admin, desk.tenant)
    assert (row["phase"], row["outcome"], row["error_code"]) == ("closed", "error", "internal_error")
    after = await _usage(admin, desk.tenant)
    assert after["reserved_usd"] == before["reserved_usd"]
    assert after["cost_usd"] - before["cost_usd"] == ps.decimal(ps.ASSISTANT_TURN_RESERVE)


async def test_a_busy_gate_stores_nothing_and_the_same_request_works_later(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    reply = '{"answer": "Two are late.", "sources": ["my_tasks"]}'
    desk = await _desk(app_pool, '{"tools": [{"name": "my_tasks"}]}', reply)
    gate = tenant_gate.TenantGate(2, 0.05)
    monkeypatch.setattr(tenant_gate, "GATE", gate)
    before = await _spent_and_held(admin, desk.tenant)
    async with _long_slot_taken(gate):
        with pytest.raises(RateLimited) as err:
            await desk.ask("Which tasks are late?")
    assert err.value.code == "tenant_busy"
    assert await _turns(admin, desk.tenant) == [] and await _spent_and_held(admin, desk.tenant) == before
    turn = (await desk.ask("Which tasks are late?"))["turn_id"]
    before = await _spent_and_held(admin, desk.tenant)
    async with _long_slot_taken(gate):
        with pytest.raises(RateLimited):
            await desk.answer(turn, _ok("my_tasks", overdue=2))
    [row] = await _turns(admin, desk.tenant)
    assert row["phase"] == "planned" and await _spent_and_held(admin, desk.tenant) == before
    assert (await desk.answer(turn, _ok("my_tasks", overdue=2)))["text"] == "Two are late."
    assert gate.in_use() == 0


async def test_a_step_that_never_started_costs_nothing(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    desk = await _desk(app_pool, '{"tools": [{"name": "my_tasks"}]}')
    before = await _spent_and_held(admin, desk.tenant)

    def no_connection(*args: Any, long: bool = False, **kw: Any) -> Any:
        if long:
            raise tenant_gate.public_busy()
        return tenant_tx(*args, **kw)

    monkeypatch.setattr(route, "tenant_tx", no_connection)
    with pytest.raises(ServiceError) as err:
        await desk.ask("Which tasks are late?")
    assert err.value.code == "db_busy" and desk.gateway.provider.prompts == []
    [row] = await _turns(admin, desk.tenant)
    assert (row["phase"], row["error_code"], row["cost_usd"]) == ("closed", "not_started", 0)
    assert await _spent_and_held(admin, desk.tenant) == before
