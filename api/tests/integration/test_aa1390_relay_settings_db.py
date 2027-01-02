"""AA-1390, crm-NEXT_crm (a contract settings seed shipped with its reader) on PostgreSQL with the RDS role shape: the
five settings of the counts relay exist with their defaults and bounds, platform scope, single approval, enforced; the
compiled defaults the reader serves before a value is approved are the same; the file is registered and runs again as a
no-op."""

from __future__ import annotations

import json
from pathlib import Path

import asyncpg
import pytest

from app import platform_settings as ps
from tests.integration.conftest import OWNER

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

MIGRATION = Path(__file__).resolve().parents[2] / "migrations" / "NEXT_crm_workqueue_relay_settings.sql"
VERSION_SQL = "SELECT count(*) FROM shared.schema_versions WHERE version = 'crm-NEXT_crm'"
EXPECTED = {
    ps.WORKQUEUE_RELAY_ENABLED: (True, None, None, "high"),
    ps.WORKQUEUE_RELAY_FRESH_S: (60, 10, 300, "low"),
    ps.WORKQUEUE_RELAY_STALE_MAX_S: (900, 0, 900, "low"),
    ps.WORKQUEUE_RELAY_TIMEOUT_MS: (2000, 500, 3000, "medium"),
    ps.WORKQUEUE_RELAY_MAX_PARALLEL: (8, 1, 32, "medium"),
}


async def _definitions(admin: asyncpg.Connection) -> dict[str, dict]:
    rows = await admin.fetch("SELECT * FROM crm.setting_definition WHERE key = ANY($1::text[])", list(EXPECTED))
    return {r["key"]: dict(r) for r in rows}


async def test_the_file_is_registered_and_runs_again_as_a_no_op(admin: asyncpg.Connection) -> None:
    assert await admin.fetchval(VERSION_SQL) == 1
    before = await _definitions(admin)
    await admin.execute(f"SET ROLE {OWNER}")
    try:
        await admin.execute(MIGRATION.read_text(encoding="utf-8"))
    finally:
        await admin.execute("RESET ROLE")
    assert await _definitions(admin) == before
    assert await admin.fetchval(VERSION_SQL) == 1


async def test_the_five_settings_match_the_compiled_defaults(admin: asyncpg.Connection) -> None:
    rows = await _definitions(admin)
    assert set(rows) == set(EXPECTED)
    for key, (default, low, high, impact) in EXPECTED.items():
        row = rows[key]
        bounds = [None if row[c] is None else int(row[c]) for c in ("min_value", "max_value")]
        assert (json.loads(row["default_value"]), *bounds, row["impact"]) == (default, low, high, impact), key
        assert (row["app"], row["area"], row["scope_kind"], row["approval"]) == ("crm", "ops", "platform", "single")
        assert (row["cache_s"], row["env_override"], row["enforced"]) == (30, None, True)
        assert ps.definition(key).default_value == default
