"""crm-102 (AA-1399, a contract file: a platform table without RLS) on PostgreSQL with the RDS role shape.

``crm.session_revocation`` is a platform table keyed by the person (cognito_iss, cognito_sub): crm_app writes it
without an agency context (the reset runs in the agency's context, but nothing in the row belongs to one agency),
replaces the row on the next revocation, and the CHECKs refuse a malformed issuer, an empty subject or an unknown
reason. The key is registered.
"""

from __future__ import annotations

import asyncpg
import pytest

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

ISS = "https://cognito-idp.local.test/local_partner"
UPSERT = """
INSERT INTO crm.session_revocation (cognito_iss, cognito_sub, revoked_at, reason)
VALUES ($1, $2, $3::text::timestamptz, $4)
ON CONFLICT (cognito_iss, cognito_sub) DO UPDATE
   SET revoked_at = EXCLUDED.revoked_at, reason = EXCLUDED.reason, created_by = EXCLUDED.created_by
"""


async def test_crm_app_records_and_replaces_a_revocation(app_pool: asyncpg.Pool) -> None:
    sub = "sub-crm102-replace"
    async with app_pool.acquire() as conn:
        await conn.execute("SELECT set_config('app.actor', 'member:crm102-owner', false)")
        await conn.execute(UPSERT, ISS, sub, "2026-12-01T10:00:00Z", "authenticator_reset")
        await conn.execute(UPSERT, ISS, sub, "2026-12-02T10:00:00Z", "authenticator_reset")
        rows = await conn.fetch(
            "SELECT extract(epoch FROM revoked_at)::bigint AS at, created_by AS actor FROM crm.session_revocation "
            "WHERE cognito_iss = $1 AND cognito_sub = $2",
            ISS,
            sub,
        )
    assert [(r["at"], r["actor"]) for r in rows] == [(1796205600, "member:crm102-owner")]


@pytest.mark.parametrize(
    ("iss", "sub", "reason"),
    [
        ("not-a-url", "sub-crm102-a", "authenticator_reset"),
        (ISS, "", "authenticator_reset"),
        (ISS, "sub-crm102-b", "password_changed"),
    ],
)
async def test_checks_refuse_bad_rows(app_pool: asyncpg.Pool, iss: str, sub: str, reason: str) -> None:
    async with app_pool.acquire() as conn:
        with pytest.raises(asyncpg.CheckViolationError):
            await conn.execute(UPSERT, iss, sub, "2026-12-01T10:00:00Z", reason)


async def test_crm102_is_registered(admin: asyncpg.Connection) -> None:
    assert await admin.fetchval("SELECT count(*) AS n FROM shared.schema_versions WHERE version = 'crm-102'") == 1


async def test_every_column_carries_a_comment(admin: asyncpg.Connection) -> None:
    rows = await admin.fetch(
        "SELECT a.attname AS name, col_description(a.attrelid, a.attnum) AS comment FROM pg_attribute a"
        " WHERE a.attrelid = 'crm.session_revocation'::regclass AND a.attnum > 0 AND NOT a.attisdropped"
    )
    assert {r["name"] for r in rows} == {
        "cognito_iss",
        "cognito_sub",
        "revoked_at",
        "reason",
        "created_by",
        "updated_at",
    }
    assert [r["name"] for r in rows if not r["comment"]] == []
