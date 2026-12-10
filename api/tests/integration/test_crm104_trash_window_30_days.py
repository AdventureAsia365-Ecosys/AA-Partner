"""crm-104 (AA-1268, tech lead decision S310: the CRM trash window is 30 days for every agency, floor 7) on PostgreSQL
with the RDS role shape:

- the registry defaults say 30 days (``crm.agency_defaults.trash_days``) and a floor of 7
  (``crm.agency_defaults.trash_days_min``), the same as the compiled defaults the reader serves;
- the column default of ``crm.tenant_settings.trash_days`` is 30 (a row written without the column gets 30);
- the data step, run again over agencies of every case: an agency at the old default of 7 days moves to 30; an agency
  whose owner chose another window keeps it, inside the range (14, 30) or below today's floor (3: the registry never
  rewrites a saved window when the range narrows); the file is registered once and runs again as a no-op.
"""

from __future__ import annotations

import json
import uuid
from pathlib import Path

import asyncpg
import pytest

from app import platform_settings as ps
from tests.integration.conftest import OWNER
from tests.integration.test_crm005_intake import _agency
from tests.integration.test_crm051_schema import _as_owner

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

MIGRATION = Path(__file__).resolve().parents[2] / "migrations" / "104_crm_trash_window_30_days.sql"
DEFAULTS_SQL = (
    "SELECT key, default_value, min_value, max_value FROM crm.setting_definition"
    " WHERE key IN ('crm.agency_defaults.trash_days', 'crm.agency_defaults.trash_days_min',"
    " 'crm.agency_defaults.trash_days_max') ORDER BY key"
)
DAYS_SQL = "SELECT trash_days FROM crm.tenant_settings WHERE tenant_id = $1"


async def _run_again(admin: asyncpg.Connection) -> None:
    await admin.execute(f"SET ROLE {OWNER}")
    try:
        await admin.execute(MIGRATION.read_text(encoding="utf-8"))
    finally:
        await admin.execute("RESET ROLE")


async def _agency_at(admin: asyncpg.Connection, pool: asyncpg.Pool, days: int | None) -> uuid.UUID:
    """A new agency with a settings row at ``days`` (None: the row is written without the column)."""
    tenant, _people = await _agency(pool, "owner")
    if days is None:
        await _as_owner(admin, tenant, "INSERT INTO crm.tenant_settings (tenant_id) VALUES ($1)", tenant)
    else:
        await _as_owner(
            admin, tenant, "INSERT INTO crm.tenant_settings (tenant_id, trash_days) VALUES ($1, $2)", tenant, days
        )
    return tenant


async def test_the_registry_says_30_days_with_a_floor_of_7_like_the_compiled_defaults(
    admin: asyncpg.Connection,
) -> None:
    rows = {r["key"]: r for r in await admin.fetch(DEFAULTS_SQL)}
    got = {k: (json.loads(r["default_value"]), int(r["min_value"]), int(r["max_value"])) for k, r in rows.items()}
    assert got == {
        "crm.agency_defaults.trash_days": (30, 1, 30),
        "crm.agency_defaults.trash_days_min": (7, 1, 30),
        "crm.agency_defaults.trash_days_max": (30, 1, 30),
    }
    for key, (default, _lo, _hi) in got.items():
        assert ps.definition(key).default_value == default, key


async def test_agencies_at_the_old_default_move_to_30_and_a_chosen_window_stays(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    unset = await _agency_at(admin, app_pool, None)
    assert await _as_owner(admin, unset, DAYS_SQL, unset) == 30, "the column default"
    cases = {days: await _agency_at(admin, app_pool, days) for days in (7, 3, 14, 30)}
    await _run_again(admin)
    got = {days: await _as_owner(admin, tenant, DAYS_SQL, tenant) for days, tenant in cases.items()}
    assert got == {7: 30, 3: 3, 14: 14, 30: 30}
    await _run_again(admin)  # re-runnable: nothing left to move
    assert {days: await _as_owner(admin, tenant, DAYS_SQL, tenant) for days, tenant in cases.items()} == got
    assert await admin.fetchval("SELECT count(*) FROM shared.schema_versions WHERE version = 'crm-104'") == 1
