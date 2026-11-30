"""crm-091 (AA-1189 D6, a contract file) on PostgreSQL with the RDS role shape: crm.tenant_entitlement.crm_lapsed_at
exists (timestamptz, NULL by default, crm_app may write it from a platform context), the trigger clears it on any
plan but free (insert and update), its function is not PUBLIC, a re-run backfills nothing (an agency already on free
starts no clock, a recorded lapse stays), and crm-091 is registered. Invented agencies only."""

from __future__ import annotations

import datetime as dt
import uuid
from pathlib import Path

import asyncpg
import pytest

from tests.integration.conftest import OWNER
from tests.integration.test_crm010_schema import _ctx

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

CRM091 = Path(__file__).resolve().parents[2] / "migrations" / "091_crm_plan_lapse.sql"
INSERT = (
    "INSERT INTO crm.tenant_entitlement (plan, member_limit, allowed_features, projected_at, crm_lapsed_at)"
    " VALUES ($1, 3, '{}', $2, $3)"
)


async def _agency(pool: asyncpg.Pool, plan: str, projected: bool, lapsed_at: dt.datetime | None = None) -> uuid.UUID:
    tenant = uuid.uuid4()
    async with pool.acquire() as conn, conn.transaction():
        await _ctx(conn, tenant, "seed:test")
        await conn.execute("INSERT INTO crm.tenant (tenant_id) VALUES ($1)", tenant)
        await _ctx(conn, tenant, "platform:feed-tenant-account")
        await conn.execute(INSERT, plan, dt.datetime.now(dt.UTC) if projected else None, lapsed_at)
    return tenant


async def _lapsed_at(pool: asyncpg.Pool, tenant: uuid.UUID) -> dt.datetime | None:
    async with pool.acquire() as conn, conn.transaction():
        await _ctx(conn, tenant, "seed:test")
        return await conn.fetchval("SELECT crm_lapsed_at FROM crm.tenant_entitlement")


async def test_the_lapse_column_and_its_trigger(admin: asyncpg.Connection, app_pool: asyncpg.Pool) -> None:
    col = await admin.fetchrow(
        "SELECT data_type, is_nullable, column_default FROM information_schema.columns"
        " WHERE table_schema = 'crm' AND table_name = 'tenant_entitlement' AND column_name = 'crm_lapsed_at'"
    )
    assert (col["data_type"], col["is_nullable"], col["column_default"]) == ("timestamp with time zone", "YES", None)
    assert await admin.fetchval(
        "SELECT has_column_privilege('crm_app', 'crm.tenant_entitlement', 'crm_lapsed_at', 'UPDATE') AS ok"
    )
    assert not await admin.fetchval(
        "SELECT has_function_privilege('public', 'crm.tenant_entitlement_clear_lapse()', 'EXECUTE') AS public_fn"
    )
    # A plan that is not free never keeps a lapse, on insert and on update, whoever writes it.
    now = dt.datetime.now(dt.UTC)
    core = await _agency(app_pool, "core", True, now)
    assert await _lapsed_at(app_pool, core) is None
    free = await _agency(app_pool, "free", True, now)
    assert await _lapsed_at(app_pool, free) is not None
    async with app_pool.acquire() as conn, conn.transaction():
        await _ctx(conn, free, "platform:feed-tenant-account")
        await conn.execute("UPDATE crm.tenant_entitlement SET plan = 'pro'")
    assert await _lapsed_at(app_pool, free) is None
    assert await admin.fetchval("SELECT 1 AS ok FROM shared.schema_versions WHERE version = 'crm-091'") == 1


async def test_a_rerun_starts_no_clock(admin: asyncpg.Connection, app_pool: asyncpg.Pool) -> None:
    """No backfill: an agency already on free (it may never have had a live plan) starts no grace period."""
    earlier = dt.datetime(2026, 11, 1, tzinfo=dt.UTC)
    free = await _agency(app_pool, "free", True)
    recorded = await _agency(app_pool, "free", True, earlier)
    await admin.execute(f"SET ROLE {OWNER}")
    try:
        await admin.execute(CRM091.read_text(encoding="utf-8"))
    finally:
        await admin.execute("RESET ROLE")
    assert await _lapsed_at(app_pool, free) is None
    assert await _lapsed_at(app_pool, recorded) == earlier
