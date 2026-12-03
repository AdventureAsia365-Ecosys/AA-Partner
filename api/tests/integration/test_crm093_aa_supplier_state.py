"""crm-093 (AA-1357, a contract file) on PostgreSQL with the RDS role shape, as crm_app: an AA line keeps what AA's
suppliers answered before the agency quotes (aa_supplier_state, aa_supplier_due_at).

- both columns exist, nullable, no default, writable by crm_app; crm-093 is registered;
- the Booking feed job writes a known state, a due time only while waiting, and clears them;
- an unknown state, a due time without waiting, or any value on an agency line is refused (23514);
- a member still cannot change them on an AA line (crm-014 / crm-065 CRM24).
"""

from __future__ import annotations

import uuid
from typing import Any

import asyncpg
import pytest

from tests.integration.test_crm005_intake import _agency

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

SET_STATE = "UPDATE crm.booking_line SET aa_supplier_state = $2, aa_supplier_due_at = $3 WHERE booking_line_id = $1"


async def _world(pool: asyncpg.Pool) -> dict[str, Any]:
    """An agency with one trip, one planning AA line (the feed job's) and one agency line."""
    tenant_id, people = await _agency(pool, "agent")
    trip = uuid.uuid4()
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant_id))
        await conn.execute("SELECT set_config('app.actor', 'job:test', true)")
        await conn.execute(
            "INSERT INTO crm.trip (trip_id, title, owner_member_id, start_date, end_date) "
            "VALUES ($1, 'Lantern coast 5 days', $2, current_date + 30, current_date + 34)",
            trip,
            people[0][1],
        )
        aa = await conn.fetchval(
            "INSERT INTO crm.booking_line (trip_id, supplier_kind, agency_supplier_id, title, service_from, service_to)"
            " VALUES ($1, 'aa', crm.ensure_aa_supplier(), 'Lantern coast tour', current_date + 30, current_date + 34)"
            " RETURNING booking_line_id",
            trip,
        )
        supplier = await conn.fetchval(
            "INSERT INTO crm.agency_supplier (kind, name) VALUES ('own', 'Riverside Lodge') "
            "RETURNING agency_supplier_id"
        )
        own = await conn.fetchval(
            "INSERT INTO crm.booking_line (trip_id, supplier_kind, agency_supplier_id, title) "
            "VALUES ($1, 'agency', $2, 'Riverside Lodge 2 nights') RETURNING booking_line_id",
            trip,
            supplier,
        )
    return {"tenant": tenant_id, "aa": aa, "own": own}


async def _as(pool: asyncpg.Pool, s: dict[str, Any], sql: str, *args: Any, actor: str = "job:test") -> str:
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(s["tenant"]))
        await conn.execute("SELECT set_config('app.actor', $1, true)", actor)
        return await conn.execute(sql, *args)


async def _state(pool: asyncpg.Pool, s: dict[str, Any]) -> tuple[Any, Any]:
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(s["tenant"]))
        row = await conn.fetchrow(
            "SELECT aa_supplier_state, aa_supplier_due_at FROM crm.booking_line WHERE booking_line_id = $1", s["aa"]
        )
    return row["aa_supplier_state"], row["aa_supplier_due_at"]


async def test_crm093_columns_and_registration(admin: asyncpg.Connection) -> None:
    assert await admin.fetchval("SELECT 1 FROM shared.schema_versions WHERE version = 'crm-093'") == 1
    cols = await admin.fetch(
        "SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns"
        " WHERE table_schema = 'crm' AND table_name = 'booking_line'"
        " AND column_name IN ('aa_supplier_state', 'aa_supplier_due_at') ORDER BY column_name"
    )
    assert [tuple(c) for c in cols] == [
        ("aa_supplier_due_at", "timestamp with time zone", "YES", None),
        ("aa_supplier_state", "text", "YES", None),
    ]
    for col in ("aa_supplier_state", "aa_supplier_due_at"):
        assert await admin.fetchval("SELECT has_column_privilege('crm_app', 'crm.booking_line', $1, 'UPDATE')", col)


async def test_the_feed_job_writes_and_clears_the_supplier_state(app_pool: asyncpg.Pool) -> None:
    s = await _world(app_pool)
    assert await _state(app_pool, s) == (None, None)
    async with app_pool.acquire() as conn:
        due = await conn.fetchval("SELECT now() + interval '24 hours'")
    assert await _as(app_pool, s, SET_STATE, s["aa"], "waiting", due) == "UPDATE 1"
    assert await _state(app_pool, s) == ("waiting", due)
    for state in ("confirmed", "price_changed", "declined", "not_requested"):
        assert await _as(app_pool, s, SET_STATE, s["aa"], state, None) == "UPDATE 1"
        assert await _state(app_pool, s) == (state, None)
    assert await _as(app_pool, s, SET_STATE, s["aa"], None, None) == "UPDATE 1"
    assert await _state(app_pool, s) == (None, None)


@pytest.mark.parametrize(
    ("target", "state", "with_due"),
    [("aa", "maybe", False), ("aa", "confirmed", True), ("aa", None, True), ("own", "waiting", False)],
)
async def test_bad_values_are_refused(app_pool: asyncpg.Pool, target: str, state: str | None, with_due: bool) -> None:
    s = await _world(app_pool)
    async with app_pool.acquire() as conn:
        due = await conn.fetchval("SELECT now() + interval '24 hours'") if with_due else None
    with pytest.raises(asyncpg.CheckViolationError) as err:
        await _as(app_pool, s, SET_STATE, s[target], state, due)
    assert err.value.constraint_name == "booking_line_aa_supplier_chk"


async def test_a_member_cannot_set_the_supplier_state(app_pool: asyncpg.Pool) -> None:
    s = await _world(app_pool)
    with pytest.raises(asyncpg.PostgresError) as err:
        await _as(app_pool, s, SET_STATE, s["aa"], "confirmed", None, actor="member:test")
    assert err.value.sqlstate == "CRM24"
    assert await _state(app_pool, s) == (None, None)
