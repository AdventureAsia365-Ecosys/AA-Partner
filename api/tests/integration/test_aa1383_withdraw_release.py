"""AA-1383 on PostgreSQL with the RDS role shape (crm_app, the tenant's RLS): withdrawing a sent builder version parks
its Booking hold in ``hold_release_id`` in the same update (the crm-021 CHECKs hold: the five hold columns go together,
a parked hold never stands beside a live one), the release then clears it; a version without a hold, or with a hold
already parked by an unanswered release, keeps what it has.

Fix round: the Booking sync's :func:`app.proposals.holds.parked_due` parks the hold of a sent version whose trip is
Lost past the stage Undo window (not inside it, not after an Undo) and lists it with a withdrawn version's parked hold.

All names are invented."""

from __future__ import annotations

import os
from types import SimpleNamespace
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
    await _run(app_pool, other["tenant"], holds.RELEASED_SQL, parked, "h9")  # no parked hold left for later syncs


async def _lost(pool: asyncpg.Pool, ids: dict[str, Any], ago_s: int) -> None:
    sql = (
        "UPDATE crm.trip SET stage = 'lost', lost_reason_code = 'other', "
        "stage_entered_at = now() - make_interval(secs => $2) WHERE trip_id = $1"
    )
    await _run(pool, ids["tenant"], sql, ids["trip"], ago_s)


async def _parked_due(pool: asyncpg.Pool, tenant: Any) -> list[tuple[Any, str]]:
    from tests.integration.test_crm010_schema import _ctx  # noqa: PLC0415 — the same tenant context as _run

    async with pool.acquire() as conn, conn.transaction():
        await _ctx(conn, tenant, "job:crm_booking_sync")
        return await holds.parked_due(SimpleNamespace(conn=conn), 15, 20)  # type: ignore[arg-type]


async def test_a_lost_trip_parks_its_sent_version_s_hold_past_the_undo_window(app_pool: asyncpg.Pool) -> None:
    ids = await _agency(app_pool)
    p = (await _sent(app_pool, ids))["proposal"]
    await _run(app_pool, ids["tenant"], HOLD_SQL, p, os.urandom(32))
    await _lost(app_pool, ids, 5)  # inside the Undo window: the hold stays (an Undo would keep it)
    assert await _parked_due(app_pool, ids["tenant"]) == []
    assert (await _row(app_pool, ids["tenant"], p))["hold_id"] == "h1"
    await _lost(app_pool, ids, 60)
    assert await _parked_due(app_pool, ids["tenant"]) == [(p, "h1")]
    row = await _row(app_pool, ids["tenant"], p)
    assert row["status"] == "sent" and row["hold_release_id"] == "h1"
    assert [row[k] for k in ("hold_id", "hold_quote_id", "hold_expires_at", "hold_selection_sha256",
                             "hold_placed_at")] == [None] * 5  # fmt: skip
    # No answer from Booking: listed again on the next run; once released, gone.
    assert await _parked_due(app_pool, ids["tenant"]) == [(p, "h1")]
    await _run(app_pool, ids["tenant"], holds.RELEASED_SQL, p, "h1")
    assert await _parked_due(app_pool, ids["tenant"]) == []


async def test_an_open_trip_keeps_its_hold_and_a_parked_withdraw_is_listed(app_pool: asyncpg.Pool) -> None:
    ids = await _agency(app_pool)
    p = (await _sent(app_pool, ids))["proposal"]
    await _run(app_pool, ids["tenant"], HOLD_SQL, p, os.urandom(32))
    assert await _parked_due(app_pool, ids["tenant"]) == []  # the trip is open (or an Undo reopened it)
    other = await _agency(app_pool)
    w = (await _sent(app_pool, other))["proposal"]
    await _run(app_pool, other["tenant"], HOLD_SQL, w, os.urandom(32))
    await _run(app_pool, other["tenant"], holds.WITHDRAW_SQL, w)  # the route's release got no answer
    assert await _parked_due(app_pool, other["tenant"]) == [(w, "h1")]
    assert await _parked_due(app_pool, ids["tenant"]) == []  # one agency never sees another's (RLS)
    # Leave nothing for the Booking sync of later tests (a full run asks Booking for every agency).
    await _run(app_pool, other["tenant"], holds.RELEASED_SQL, w, "h1")
    await _run(app_pool, ids["tenant"], holds.CLEAR_HOLD_SQL, p, "h1")
