"""crm-094 (AA-1359, a contract file) on PostgreSQL with the RDS role shape, as crm_app: AA's final price of an AA
hold on the CRM side.

- crm.booking_line.aa_final and crm.proposal.hold_final_status exist, nullable, writable by crm_app; crm-094 is
  registered; the aa_request kinds stay crm-035's (no accept / decline ask: the business owner's decision D4b = C
  applies every final price at once);
- the Booking feed job writes the final status (applied) on an AA line and clears it; another status, a non-object or
  any value on an agency line is refused (23514); a builder version takes applied only;
- a member still cannot change aa_final on an AA line (crm-014 / crm-065 CRM24).
"""

from __future__ import annotations

import json
import uuid
from pathlib import Path
from typing import Any

import asyncpg
import pytest

from tests.integration.test_crm005_intake import _agency

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

MIGRATION = Path(__file__).resolve().parents[2] / "migrations" / "094_crm_aa_final_quote.sql"
SET_FINAL = "UPDATE crm.booking_line SET aa_final = $2::jsonb WHERE booking_line_id = $1"


async def _world(pool: asyncpg.Pool) -> dict[str, Any]:
    """An agency with one trip, one planning AA line (the feed job's) and one agency line."""
    tenant_id, people = await _agency(pool, "agent")
    trip = uuid.uuid4()
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant_id))
        await conn.execute("SELECT set_config('app.actor', 'job:test', true)")
        await conn.execute(
            "INSERT INTO crm.trip (trip_id, title, owner_member_id, start_date, end_date) "
            "VALUES ($1, 'Invented ridge 4 days', $2, current_date + 30, current_date + 33)",
            trip,
            people[0][1],
        )
        aa = await conn.fetchval(
            "INSERT INTO crm.booking_line (trip_id, supplier_kind, agency_supplier_id, title, service_from, service_to)"
            " VALUES ($1, 'aa', crm.ensure_aa_supplier(), 'Invented ridge tour', current_date + 30, current_date + 33)"
            " RETURNING booking_line_id",
            trip,
        )
        supplier = await conn.fetchval(
            "INSERT INTO crm.agency_supplier (kind, name) VALUES ('own', 'Invented Lodge') RETURNING agency_supplier_id"
        )
        own = await conn.fetchval(
            "INSERT INTO crm.booking_line (trip_id, supplier_kind, agency_supplier_id, title) "
            "VALUES ($1, 'agency', $2, 'Invented Lodge 2 nights') RETURNING booking_line_id",
            trip,
            supplier,
        )
    return {"tenant": tenant_id, "aa": aa, "own": own}


async def _as(pool: asyncpg.Pool, s: dict[str, Any], sql: str, *args: Any, actor: str = "job:test") -> str:
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(s["tenant"]))
        await conn.execute("SELECT set_config('app.actor', $1, true)", actor)
        return await conn.execute(sql, *args)


async def test_crm094_columns_kinds_and_registration(admin: asyncpg.Connection) -> None:
    assert await admin.fetchval("SELECT 1 FROM shared.schema_versions WHERE version = 'crm-094'") == 1
    # Runs again as a no-op.
    await admin.execute("SET ROLE crm_owner")
    try:
        await admin.execute(MIGRATION.read_text(encoding="utf-8"))
    finally:
        await admin.execute("RESET ROLE")
    assert await admin.fetchval("SELECT count(*) FROM shared.schema_versions WHERE version = 'crm-094'") == 1
    assert not MIGRATION.read_text(encoding="utf-8").startswith("-- migrate: expand")  # contract: MIG-4 order
    cols = await admin.fetch(
        "SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns"
        " WHERE table_schema = 'crm' AND ((table_name = 'booking_line' AND column_name = 'aa_final')"
        " OR (table_name = 'proposal' AND column_name = 'hold_final_status')) ORDER BY table_name"
    )
    assert [tuple(c) for c in cols] == [
        ("booking_line", "aa_final", "jsonb", "YES"),
        ("proposal", "hold_final_status", "text", "YES"),
    ]
    assert await admin.fetchval("SELECT has_column_privilege('crm_app', 'crm.booking_line', 'aa_final', 'UPDATE')")
    assert await admin.fetchval("SELECT has_column_privilege('crm_app', 'crm.proposal', 'hold_final_status', 'UPDATE')")
    definition = await admin.fetchval(
        "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'aa_request_kind_chk'"
    )
    assert "refresh" in definition and "accept_final" not in definition and "decline_final" not in definition
    proposal = await admin.fetchval(
        "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'proposal_hold_final_chk'"
    )
    assert "applied" in proposal and "awaiting_acceptance" not in proposal


async def test_the_feed_job_writes_and_clears_the_final_status(app_pool: asyncpg.Pool) -> None:
    s = await _world(app_pool)
    final = {"status": "applied", "quote_id": "q_invented", "direction": "higher", "b2b_price": "550.00",
             "b2b_provisional_price": "500.00", "currency": "USD"}  # fmt: skip
    assert await _as(app_pool, s, SET_FINAL, s["aa"], json.dumps(final)) == "UPDATE 1"
    assert await _as(app_pool, s, SET_FINAL, s["aa"], None) == "UPDATE 1"


@pytest.mark.parametrize(
    ("target", "value"),
    [("aa", '{"status": "maybe"}'), ("aa", '{"status": "awaiting_acceptance"}'), ("aa", '["applied"]'),
     ("aa", '{"b2b_price": "1.00"}'), ("own", '{"status": "applied"}')],
)  # fmt: skip
async def test_bad_values_are_refused(app_pool: asyncpg.Pool, target: str, value: str) -> None:
    s = await _world(app_pool)
    with pytest.raises(asyncpg.CheckViolationError) as err:
        await _as(app_pool, s, SET_FINAL, s[target], value)
    assert err.value.constraint_name == "booking_line_aa_final_chk"


async def test_a_member_cannot_set_the_final_price(app_pool: asyncpg.Pool) -> None:
    s = await _world(app_pool)
    with pytest.raises(asyncpg.PostgresError) as err:
        await _as(app_pool, s, SET_FINAL, s["aa"], '{"status": "applied"}', actor="member:test")
    assert err.value.sqlstate == "CRM24"
