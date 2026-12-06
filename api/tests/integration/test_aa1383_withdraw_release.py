"""AA-1383 on PostgreSQL with the RDS role shape (crm_app, the tenant's RLS): withdrawing a sent builder version parks
its Booking hold in ``hold_release_id`` in the same update (the crm-021 CHECKs hold: the five hold columns go together,
a parked hold never stands beside a live one), the release then clears it; a version without a hold, or with a hold
already parked by an unanswered release, keeps what it has.

All names are invented."""

from __future__ import annotations

import os
from typing import Any

import asyncpg
import pytest

from app.proposals import holds
from tests.integration.test_crm010_schema import _agency
from tests.integration.test_crm019_schema import _run
from tests.integration.test_crm021_schema import HOLD_SQL, _sent

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

COLUMNS = (
    "SELECT status, hold_id, hold_quote_id, hold_expires_at, hold_selection_sha256, hold_placed_at, hold_release_id"
    " FROM crm.proposal WHERE proposal_id = $1"
)


async def _row(pool: asyncpg.Pool, tenant: Any, proposal: Any) -> dict[str, Any]:
    from tests.integration.test_crm010_schema import _ctx  # noqa: PLC0415 — the same tenant context as _run

    async with pool.acquire() as conn, conn.transaction():
        await _ctx(conn, tenant, "member:test")
        return dict(await conn.fetchrow(COLUMNS, proposal))


async def test_withdraw_parks_the_hold_then_the_release_clears_it(app_pool: asyncpg.Pool) -> None:
    ids = await _agency(app_pool)
    p = (await _sent(app_pool, ids))["proposal"]
    await _run(app_pool, ids["tenant"], HOLD_SQL, p, os.urandom(32))
    assert await _run(app_pool, ids["tenant"], holds.WITHDRAW_SQL, p) == "h1"
    row = await _row(app_pool, ids["tenant"], p)
    assert row["status"] == "withdrawn" and row["hold_release_id"] == "h1"
    assert [row[k] for k in ("hold_id", "hold_quote_id", "hold_expires_at", "hold_selection_sha256",
                             "hold_placed_at")] == [None] * 5  # fmt: skip
    await _run(app_pool, ids["tenant"], holds.RELEASED_SQL, p, "h1")
    assert (await _row(app_pool, ids["tenant"], p))["hold_release_id"] is None


async def test_withdraw_without_a_hold_or_with_a_parked_one(app_pool: asyncpg.Pool) -> None:
    ids = await _agency(app_pool)
    bare = (await _sent(app_pool, ids))["proposal"]
    assert await _run(app_pool, ids["tenant"], holds.WITHDRAW_SQL, bare) is None
    assert (await _row(app_pool, ids["tenant"], bare))["status"] == "withdrawn"

    other = await _agency(app_pool)  # one builder version per trip in these fixtures
    parked = (await _sent(app_pool, other))["proposal"]
    await _run(
        app_pool, other["tenant"], "UPDATE crm.proposal SET hold_release_id = 'h9' WHERE proposal_id = $1", parked
    )
    assert await _run(app_pool, other["tenant"], holds.WITHDRAW_SQL, parked) == "h9"
