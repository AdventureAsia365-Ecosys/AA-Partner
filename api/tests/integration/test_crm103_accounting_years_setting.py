"""crm-103 (AA-1398, a contract settings seed shipped with its reader) on PostgreSQL with the RDS role shape: the
setting ``crm.retention.accounting_years`` exists with its default, floor and ceiling (10, 10, 30), platform scope and
maker-checker; the compiled default the reader serves before a value is approved is the same; the file is registered
and runs again as a no-op.
"""

from __future__ import annotations

import json
from pathlib import Path

import asyncpg
import pytest

from app import platform_settings as ps
from tests.integration.conftest import OWNER

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

MIGRATION = Path(__file__).resolve().parents[2] / "migrations" / "103_crm_accounting_years_setting.sql"
DEFINITION_SQL = (
    "SELECT default_value, min_value, max_value, scope_kind, approval, impact, enforced FROM crm.setting_definition"
    " WHERE key = 'crm.retention.accounting_years'"
)


async def test_crm103_is_registered_and_runs_again_as_a_no_op(admin: asyncpg.Connection) -> None:
    assert await admin.fetchval("SELECT count(*) FROM shared.schema_versions WHERE version = 'crm-103'") == 1
    before = dict(await admin.fetchrow(DEFINITION_SQL))
    await admin.execute(f"SET ROLE {OWNER}")
    try:
        await admin.execute(MIGRATION.read_text(encoding="utf-8"))
    finally:
        await admin.execute("RESET ROLE")
    assert dict(await admin.fetchrow(DEFINITION_SQL)) == before
    assert await admin.fetchval("SELECT count(*) FROM shared.schema_versions WHERE version = 'crm-103'") == 1


async def test_the_accounting_years_setting_has_its_floor_and_matches_the_compiled_default(
    admin: asyncpg.Connection,
) -> None:
    row = await admin.fetchrow(DEFINITION_SQL)
    assert row is not None
    assert (json.loads(row["default_value"]), int(row["min_value"]), int(row["max_value"])) == (10, 10, 30)
    assert (row["scope_kind"], row["approval"], row["impact"], row["enforced"]) == (
        "platform",
        "maker_checker",
        "high",
        True,
    )
    assert ps.ACCOUNTING_RETENTION_YEARS == "crm.retention.accounting_years"
    assert ps.definition(ps.ACCOUNTING_RETENTION_YEARS).default_value == 10
