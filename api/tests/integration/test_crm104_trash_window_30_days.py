"""crm-104 (AA-1268, tech lead decision S310: the CRM trash window is 30 days for every agency, floor 7) on PostgreSQL
with the RDS role shape:

- the registry defaults say 30 days (``crm.agency_defaults.trash_days``) and a floor of 7
  (``crm.agency_defaults.trash_days_min``), the same as the compiled defaults the reader serves;
- the column default of ``crm.tenant_settings.trash_days`` is 30 (a row written without the column gets 30);
- the data step, run as a first apply over agencies of every case: an agency at the old default of 7 days moves to 30;
  an agency below the new floor (1, 3) is raised to the floor of 7 (the tech lead's range is 7 to 30, nothing else
  clamps a saved window), and is not moved on to 30; an agency whose owner chose 8 to 30 days keeps it (14, 30); the
  file is registered once and a re-run leaves every agency as it is (a raised agency at 7 does not move again).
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


async def _run_again(admin: asyncpg.Connection, *, first_apply: bool = False) -> None:
    """The file again, as Migration Apply runs it; ``first_apply`` drops its registration first (the data step runs
    only while crm-104 is not registered)."""
    if first_apply:
        await admin.execute("DELETE FROM shared.schema_versions WHERE version = 'crm-104'")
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


async def test_agencies_at_the_old_default_move_to_30_below_the_floor_rise_to_7_and_a_chosen_window_stays(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    unset = await _agency_at(admin, app_pool, None)
    assert await _as_owner(admin, unset, DAYS_SQL, unset) == 30, "the column default"
    cases = {days: await _agency_at(admin, app_pool, days) for days in (7, 1, 3, 14, 30)}
    await _run_again(admin, first_apply=True)
    got = {days: await _as_owner(admin, tenant, DAYS_SQL, tenant) for days, tenant in cases.items()}
    assert got == {7: 30, 1: 7, 3: 7, 14: 14, 30: 30}
    await _run_again(admin)  # re-run: registered, a raised agency at 7 is not moved on to 30
    assert {days: await _as_owner(admin, tenant, DAYS_SQL, tenant) for days, tenant in cases.items()} == got
    assert await admin.fetchval("SELECT count(*) FROM shared.schema_versions WHERE version = 'crm-104'") == 1
