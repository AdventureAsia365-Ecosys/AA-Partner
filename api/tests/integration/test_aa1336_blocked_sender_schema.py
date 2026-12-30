"""crm-NEXT_crm (AA-1336, an expand file) on PostgreSQL with the RDS role shape: the agency's blocked e-mail senders.

One row per agency and address (a 16-byte index and the sealed address); another agency sees nothing; no reader may
read it; it leaves with the agency's settings row (its cascade: test_crm010_schema CASCADE_ERASED).
"""

from __future__ import annotations

import uuid
from typing import Any

import asyncpg
import pytest

from tests.integration.conftest import READERS
from tests.integration.test_crm010_schema import _agency, _count, _ctx

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

INSERT = "INSERT INTO crm.blocked_sender (sender_bidx, sender_enc) VALUES ($1, $2) RETURNING blocked_sender_id"
SEALED = b"\x01" * 40  # an AES-GCM blob's minimum length is all the check looks at
BIDX = b"\x02" * 16


async def _run(pool: asyncpg.Pool, tenant: uuid.UUID, sql: str, *args: Any) -> Any:
    async with pool.acquire() as conn, conn.transaction():
        await _ctx(conn, tenant, "member:test")
        return await conn.fetchval(sql, *args)


async def _tenant(pool: asyncpg.Pool) -> uuid.UUID:
    tenant: uuid.UUID = (await _agency(pool))["tenant"]
    await _run(pool, tenant, "INSERT INTO crm.tenant_settings DEFAULT VALUES ON CONFLICT (tenant_id) DO NOTHING")
    return tenant


async def test_row_security_and_no_reader_grant(admin: asyncpg.Connection) -> None:
    assert await admin.fetchval(
        "SELECT relrowsecurity AND relforcerowsecurity AS ok FROM pg_class WHERE oid = 'crm.blocked_sender'::regclass"
    )
    for reader in READERS:
        assert not await admin.fetchval("SELECT has_table_privilege($1, 'crm.blocked_sender', 'SELECT')", reader)


async def test_one_row_per_agency_and_address(app_pool: asyncpg.Pool) -> None:
    a, b = await _tenant(app_pool), await _tenant(app_pool)
    row = await _run(app_pool, a, INSERT, BIDX, SEALED)
    with pytest.raises(asyncpg.UniqueViolationError):
        await _run(app_pool, a, INSERT, BIDX, SEALED)
    for bidx, sealed in ((b"\x02" * 8, SEALED), (b"\x03" * 16, b"short")):
        with pytest.raises(asyncpg.CheckViolationError):
            await _run(app_pool, a, INSERT, bidx, sealed)
    assert await _count(app_pool, b, "blocked_sender") == 0, "another agency sees nothing"
    await _run(app_pool, b, "DELETE FROM crm.blocked_sender WHERE blocked_sender_id = $1", row)
    await _run(app_pool, b, INSERT, BIDX, SEALED)  # the same address, blocked by each agency on its own
    assert await _count(app_pool, a, "blocked_sender") == 1
    await _run(app_pool, a, "DELETE FROM crm.blocked_sender WHERE blocked_sender_id = $1", row)  # the unblock
    assert await _count(app_pool, a, "blocked_sender") == 0


async def test_it_leaves_with_the_agency_settings_row(app_pool: asyncpg.Pool, admin: asyncpg.Connection) -> None:
    tenant = await _tenant(app_pool)
    await _run(app_pool, tenant, INSERT, BIDX, SEALED)
    async with admin.transaction():
        await admin.execute("SET LOCAL ROLE crm_owner")
        await admin.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant))
        await admin.execute("DELETE FROM crm.tenant_settings WHERE tenant_id = $1", tenant)
    assert await _count(app_pool, tenant, "blocked_sender") == 0
