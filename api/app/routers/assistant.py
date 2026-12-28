"""``/crm/v1/assistant`` the agency Q&A assistant (route class AGENCY; AA-704, root ADR 0026).

=====================================  =========================================================  ==========
Route                                  What                                                       Who
=====================================  =========================================================  ==========
``GET  /assistant/config``             on or off, the limits, questions left today (answers       every role
                                       while the assistant is off)
``POST /assistant/turns``              ask one question: the look-ups to run, or a refusal        every role
``POST /assistant/turns/{id}/answer``  the results of those look-ups; the answer. Once per turn   the member
                                                                                                  who asked
=====================================  =========================================================  ==========

Both writes are called by the agency web's server only (they are not on the browser's allow-list): the server runs the
named look-ups between the two with the member's own session.

Refusals before anything is paid: 403 ``assistant_disabled``, 409 ``ai_disabled``, 422 ``question_too_long`` /
``invalid_question`` / ``invalid_results`` / ``tool_not_planned``, 429 ``assistant_day_cap`` / ``assistant_month_cap``,
404 ``turn_not_found``, 409 ``turn_used`` / ``turn_expired``; 429 ``tenant_busy`` (nothing is stored: send it again). A
refusal by the model, or a call that did not work, is a 200 with ``outcome`` and a code.

The bodies are parsed here, not by FastAPI (as in ``app/routers/search.py``): FastAPI's 422 echoes the submitted value,
which would put the question or a result in the answer and in whatever records it.
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import Awaitable, Callable
from typing import Annotated, Any, Literal

import asyncpg
from fastapi import Depends, Request
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app import tenant_gate
from app.assistant import service, usage
from app.auth.identity_config import AGENCY
from app.auth.route_guard import Caller, class_router, current_caller
from app.db import request_pool
from app.errors import Invalid, PayloadTooLarge, ServiceError
from app.permissions import Action
from app.routers.agency import tenant_header
from app.tenancy import TenantContext, tenant_tx
from app.vault import Vault
from app.vault.provider import require_keys

log = logging.getLogger(__name__)

router = class_router(AGENCY, tags=["assistant"])

CallerDep = Annotated[Caller, Depends(current_caller)]
TenantDep = Annotated[uuid.UUID, Depends(tenant_header)]

# Bounds of the request, not policy (the policy is crm.assistant.max_question_chars, checked in the service).
QUESTION_BOUND = 4000  # technical-constant: twice the setting's max_value
BODY_BOUND = 64_000  # technical-constant: ten projected results are a few kB
RESULTS_BOUND = 10  # technical-constant: the number of look-ups there are
PAGE_PATTERN = r"^[a-z][a-z0-9-]{0,40}$"


class _Body(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PageIn(_Body):
    area: Literal["crm", "studio"]
    key: str = Field(default=service.OTHER_PAGE, pattern=PAGE_PATTERN)
    trip_id: uuid.UUID | None = None
    piece_id: uuid.UUID | None = None


class TurnIn(_Body):
    question: str = Field(min_length=1, max_length=QUESTION_BOUND)
    lang: Literal["en", "vi"] = "en"
    page: PageIn
    studio: bool = False  # the web holds a Content studio session of this same agency


class ResultIn(_Body):
    tool: str = Field(pattern=r"^[a-z_]{1,40}$")
    status: Literal["ok", "unavailable"]
    data: dict[str, Any] | None = None


class AnswerIn(_Body):
    results: list[ResultIn] = Field(default_factory=list, max_length=RESULTS_BOUND)
    studio: bool = False


async def _parsed[T: BaseModel](request: Request, model: type[T], code: str, hint: str) -> T:
    """The body, refused with a code and no value."""
    raw = await request.body()
    if len(raw) > BODY_BOUND:
        raise PayloadTooLarge("body_too_large", "the request is too large")
    try:
        return model.model_validate_json(raw)
    except ValidationError as exc:
        kinds = {(e["type"], tuple(e["loc"])) for e in exc.errors(include_input=False, include_url=False)}
        if ("string_too_long", ("question",)) in kinds:
            raise Invalid("question_too_long", "the question is too long") from None
        raise Invalid(code, hint) from None


def _documented(model: type[BaseModel]) -> dict[str, Any]:
    return {"requestBody": {"required": True, "content": {"application/json": {"schema": model.model_json_schema()}}}}


async def _step[T: (service.Opened, service.Claimed)](
    pool: asyncpg.Pool,
    caller: Caller,
    tenant_id: uuid.UUID,
    check: Callable[[TenantContext], Awaitable[T]],
    run: Callable[[TenantContext, T, usage.Reservation], Awaitable[dict[str, Any]]],
) -> dict[str, Any]:
    """One paid step: the free checks with the reserve (``check``) in a transaction of their own, then ``run`` in
    another.

    The long slot is taken before both, and the transactions inside use it (:mod:`app.tenant_gate`: one request, one
    slot). So a request that gets no slot is refused 429 ``tenant_busy`` with nothing stored, reserved or claimed, and
    the client can send it again.

    When ``run`` breaks, the turn is closed and its reserve counts as spent. When its transaction never opened (no free
    connection, a session ended meanwhile), nothing was paid: the turn is closed and the reserve given back."""
    async with tenant_gate.GATE.slot(caller.iss, caller.sub, tenant_id, long=True):
        async with tenant_tx(pool, caller, tenant_id, action=Action.ASSISTANT_USE) as ctx:
            turn = await check(ctx)
        held = turn.held
        if held is None:  # refused at the month cap; the turn's row that says so is committed
            raise service.month_cap_refusal()
        started = False
        try:
            async with tenant_tx(pool, caller, tenant_id, action=Action.ASSISTANT_USE, long=True) as ctx:
                started = True
                return await run(ctx, turn, held)
        except Exception as exc:
            log.warning(
                "crm_assistant_step_failed turn=%s started=%s error=%s", turn.turn_id, started, type(exc).__name__
            )
            try:
                async with tenant_tx(pool, caller, tenant_id, action=Action.ASSISTANT_USE) as ctx:
                    await service.abandon(ctx, turn.turn_id, held, started=started)
            except (ServiceError, asyncpg.PostgresError) as again:  # the reserve goes stale and is dropped (usage)
                log.warning("crm_assistant_abandon_failed turn=%s error=%s", turn.turn_id, type(again).__name__)
            raise


@router.get("/assistant/config")
async def get_assistant_config(request: Request, caller: CallerDep, tenant_id: TenantDep) -> dict[str, Any]:
    pool = await request_pool(request)
    async with tenant_tx(pool, caller, tenant_id, action=Action.ASSISTANT_USE) as ctx:
        return await service.config(ctx)


@router.post("/assistant/turns", openapi_extra=_documented(TurnIn))
async def post_assistant_turn(request: Request, caller: CallerDep, tenant_id: TenantDep) -> dict[str, Any]:
    body = await _parsed(request, TurnIn, "invalid_question", "send {question, lang, page, studio}")
    if not body.question.strip():
        raise Invalid("invalid_question", "write a question")
    keys = require_keys(request.app.state.keys)
    pool = await request_pool(request)
    page = body.page
    question = service.Question(
        body.question.strip(), body.lang, page.area, page.key, page.trip_id, page.piece_id, body.studio
    )
    return await _step(
        pool,
        caller,
        tenant_id,
        lambda ctx: service.open_turn(ctx, question),
        lambda ctx, opened, held: service.run_plan(ctx, request.app.state.llm_gateway, Vault(keys, ctx), opened, held),
    )


@router.post("/assistant/turns/{turn_id}/answer", openapi_extra=_documented(AnswerIn))
async def post_assistant_answer(
    request: Request, caller: CallerDep, tenant_id: TenantDep, turn_id: uuid.UUID
) -> dict[str, Any]:
    body = await _parsed(request, AnswerIn, "invalid_results", "send {results: [{tool, status, data}], studio}")
    keys = require_keys(request.app.state.keys)
    pool = await request_pool(request)
    posted = [r.model_dump() for r in body.results]
    return await _step(
        pool,
        caller,
        tenant_id,
        lambda ctx: service.claim(ctx, turn_id, posted, studio=body.studio),
        lambda ctx, claimed, held: service.run_answer(
            ctx, request.app.state.llm_gateway, Vault(keys, ctx), claimed, held
        ),
    )
