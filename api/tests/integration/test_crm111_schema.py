"""crm-111 and crm-112 (AA-704, the agency assistant) on PostgreSQL with the RDS role shape.

- ``crm.assistant_turn``: only the member of the row writes it, its phase moves forward once (so an answer is claimed
  once, also by connections at the same time), a closed turn changes only its feedback and sharing, only a job
  deletes; another agency sees nothing; the clear columns take codes, never text
  (its cascades: test_crm010_schema CASCADE_ERASED).
- ``crm.assistant_usage_monthly``: a platform table without a tenant column that the app may not delete from.
- The stage ``crm_assistant`` runs on the live route of ``crm_draft_reply`` (connection included), deadline 20 s.
"""

from __future__ import annotations

import asyncio
import uuid
from typing import Any

import asyncpg
import pytest

from tests.integration.test_crm010_schema import _agency, _ctx

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

INSERT = (
    "INSERT INTO crm.assistant_turn (member_id, lang, area, page_key, trip_id) "
    "VALUES ($1, 'en', 'crm', 'tasks', $2) RETURNING assistant_turn_id"
)
CLOSE = "UPDATE crm.assistant_turn SET phase = 'closed', outcome = $2, closed_at = now() WHERE assistant_turn_id = $1"
MOVE = "UPDATE crm.assistant_turn SET phase = $2 WHERE assistant_turn_id = $1"


async def _run(pool: asyncpg.Pool, tenant: uuid.UUID, actor: str, sql: str, *args: Any) -> Any:
    async with pool.acquire() as conn, conn.transaction():
        await _ctx(conn, tenant, actor)
        return await conn.fetchval(sql, *args)


async def _state(pool: asyncpg.Pool, tenant: uuid.UUID, actor: str, sql: str, *args: Any) -> str | None:
    """The SQLSTATE the statement is refused with, None when it passes."""
    try:
        await _run(pool, tenant, actor, sql, *args)
    except asyncpg.PostgresError as exc:
        return exc.sqlstate
    return None


async def _turn(pool: asyncpg.Pool) -> tuple[dict[str, Any], str, uuid.UUID]:
    ids = await _agency(pool)
    actor = f"member:{ids['member']}"
    turn = await _run(pool, ids["tenant"], actor, INSERT, ids["member"], ids["trip"])
    return ids, actor, turn


async def test_registered_with_row_security(admin: asyncpg.Connection) -> None:
    found = await admin.fetch("SELECT version FROM shared.schema_versions WHERE version IN ('crm-111', 'crm-112')")
    assert len(found) == 2
    assert await admin.fetchval(
        "SELECT relrowsecurity AND relforcerowsecurity AS ok FROM pg_class WHERE oid = 'crm.assistant_turn'::regclass"
    )


async def test_only_the_member_writes_their_turn_and_it_moves_forward_once(app_pool: asyncpg.Pool) -> None:
    ids, actor, turn = await _turn(app_pool)
    tenant = ids["tenant"]
    other = f"member:{uuid.UUID(int=7)}"
    assert await _state(app_pool, tenant, other, INSERT, ids["member"], None) == "CRM59"
    assert await _state(app_pool, tenant, "job:any", INSERT, ids["member"], None) == "CRM59"
    assert await _state(app_pool, tenant, other, MOVE, turn, "planned") == "CRM59"
    assert await _state(app_pool, tenant, actor, MOVE, turn, "answering") == "CRM59"  # skips the plan
    assert await _state(app_pool, tenant, actor, MOVE, turn, "planned") is None
    assert await _state(app_pool, tenant, actor, MOVE, turn, "answering") is None
    assert await _state(app_pool, tenant, actor, MOVE, turn, "answering") == "CRM59"
    assert await _state(app_pool, tenant, actor, CLOSE, turn, "answered") is None
    assert await _state(app_pool, tenant, actor, CLOSE, turn, "answered") == "CRM59"
    cost = "UPDATE crm.assistant_turn SET cost_usd = 1 WHERE assistant_turn_id = $1"
    assert await _state(app_pool, tenant, actor, cost, turn) == "CRM59"
    feedback = "UPDATE crm.assistant_turn SET feedback = 'helpful', feedback_at = now() WHERE assistant_turn_id = $1"
    assert await _state(app_pool, tenant, actor, feedback, turn) is None


async def test_the_owner_of_the_turn_and_its_place_never_change(app_pool: asyncpg.Pool) -> None:
    ids, actor, turn = await _turn(app_pool)
    sql = "UPDATE crm.assistant_turn SET phase = 'planned', page_key = 'home' WHERE assistant_turn_id = $1"
    assert await _state(app_pool, ids["tenant"], actor, sql, turn) == "CRM59"


async def test_one_answer_is_claimed_under_concurrency(app_pool: asyncpg.Pool) -> None:
    ids, actor, turn = await _turn(app_pool)
    await _run(app_pool, ids["tenant"], actor, MOVE, turn, "planned")
    claim = (
        "UPDATE crm.assistant_turn SET phase = 'answering' WHERE assistant_turn_id = $1 AND phase = 'planned' "
        "RETURNING assistant_turn_id"
    )
    got = await asyncio.gather(*(_run(app_pool, ids["tenant"], actor, claim, turn) for _ in range(4)))
    assert [g for g in got if g is not None] == [turn]


async def test_a_job_deletes_a_member_does_not_and_another_agency_sees_nothing(app_pool: asyncpg.Pool) -> None:
    ids, actor, turn = await _turn(app_pool)
    delete = "DELETE FROM crm.assistant_turn WHERE assistant_turn_id = $1"
    count = "SELECT count(*) AS n FROM crm.assistant_turn WHERE assistant_turn_id = $1"
    assert await _state(app_pool, ids["tenant"], actor, delete, turn) == "CRM59"
    stranger = await _agency(app_pool)
    assert await _run(app_pool, stranger["tenant"], f"member:{stranger['member']}", count, turn) == 0
    assert await _state(app_pool, ids["tenant"], "job:crm_lifecycle", delete, turn) is None
    assert await _run(app_pool, ids["tenant"], actor, count, turn) == 0


async def test_clear_columns_hold_codes_not_text(app_pool: asyncpg.Pool) -> None:
    ids, actor, turn = await _turn(app_pool)
    for column in ("topic", "error_code"):
        sql = f"UPDATE crm.assistant_turn SET phase = 'closed', outcome = 'error', closed_at = now(), {column} = $2 WHERE assistant_turn_id = $1"  # noqa: E501, S608 — fixed column names
        assert await _state(app_pool, ids["tenant"], actor, sql, turn, "Why is it stuck?") == "23514"
    place = "INSERT INTO crm.assistant_turn (member_id, lang, area, page_key) VALUES ($1, 'en', 'crm', 'My page')"
    assert await _state(app_pool, ids["tenant"], actor, place, ids["member"]) == "23514"
    # a refusal names its code; an unfinished turn has no outcome
    assert await _state(app_pool, ids["tenant"], actor, CLOSE, turn, "refused") == "23514"


async def test_the_month_table_is_platform_data_the_app_cannot_delete(admin: asyncpg.Connection) -> None:
    columns = await admin.fetch(
        "SELECT column_name AS c FROM information_schema.columns "
        "WHERE table_schema = 'crm' AND table_name = 'assistant_usage_monthly'"
    )
    assert "tenant_id" not in {r["c"] for r in columns}
    rights = await admin.fetchrow(
        "SELECT has_table_privilege('crm_app', 'crm.assistant_usage_monthly', 'DELETE') AS d, "
        "has_table_privilege('crm_app', 'crm.assistant_usage_monthly', 'INSERT, UPDATE') AS w"
    )
    assert (rights["d"], rights["w"]) == (False, True)


async def test_the_stage_runs_on_the_live_draft_route(admin: asyncpg.Connection) -> None:
    sql = (
        "SELECT position, provider, model, family, price_in_per_mtok, price_out_per_mtok, connection_key, "
        "sends_temperature, is_enabled FROM crm.llm_stage_route WHERE stage = $1 ORDER BY position"
    )
    mine = [tuple(r) for r in await admin.fetch(sql, "crm_assistant")]
    assert mine and mine == [tuple(r) for r in await admin.fetch(sql, "crm_draft_reply")]
    sql = "SELECT role, route_deadline_s FROM crm.llm_stage_profile WHERE stage = 'crm_assistant'"
    profile = await admin.fetchrow(sql)
    assert tuple(profile) == ("writer", 20)
