"""crm-106 (AA-1276, a contract settings seed shipped with its reader) on PostgreSQL with the RDS role shape: the two
limits of the CRM web's own Forgot password page exist with their defaults and bounds (per e-mail address 5, 0 to
1000; per client address 30, 0 to 10000), platform scope, maker-checker, enforced; the compiled defaults the reader
serves before a value is approved are the same; the file is registered and runs again as a no-op.
"""

from __future__ import annotations

import json
from pathlib import Path

import asyncpg
import pytest

from app import platform_settings as ps
from tests.integration.conftest import OWNER

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

MIGRATION = Path(__file__).resolve().parents[2] / "migrations" / "106_crm_password_reset_rate_settings.sql"
DEFINITIONS_SQL = (
    "SELECT key, default_value, min_value, max_value, scope_kind, approval, area, enforced FROM crm.setting_definition"
    " WHERE key LIKE 'crm.rate.password_reset_%' ORDER BY key"
)


async def test_crm106_is_registered_and_runs_again_as_a_no_op(admin: asyncpg.Connection) -> None:
    assert await admin.fetchval("SELECT count(*) FROM shared.schema_versions WHERE version = 'crm-106'") == 1
    before = [dict(r) for r in await admin.fetch(DEFINITIONS_SQL)]
    await admin.execute(f"SET ROLE {OWNER}")
    try:
        await admin.execute(MIGRATION.read_text(encoding="utf-8"))
    finally:
        await admin.execute("RESET ROLE")
    assert [dict(r) for r in await admin.fetch(DEFINITIONS_SQL)] == before
    assert await admin.fetchval("SELECT count(*) FROM shared.schema_versions WHERE version = 'crm-106'") == 1


async def test_the_two_limits_match_the_compiled_defaults(admin: asyncpg.Connection) -> None:
    rows = {r["key"]: r for r in await admin.fetch(DEFINITIONS_SQL)}
    expected = {ps.RATE_RESET_PER_ADDRESS: (5, 0, 1000), ps.RATE_RESET_PER_IP: (30, 0, 10000)}
    assert set(rows) == set(expected)
    for key, (default, low, high) in expected.items():
        row = rows[key]
        assert (json.loads(row["default_value"]), int(row["min_value"]), int(row["max_value"])) == (default, low, high)
        assert (row["scope_kind"], row["approval"], row["area"], row["enforced"]) == (
            "platform",
            "maker_checker",
            "rate_limit",
            True,
        )
        assert ps.definition(key).default_value == default
