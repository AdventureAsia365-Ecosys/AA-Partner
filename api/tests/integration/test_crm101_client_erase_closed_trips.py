"""crm-101 (AA-1398, a contract file) on PostgreSQL with the RDS role shape: a client can be erased while a closed trip
of theirs keeps its accounting records.

- ``crm.client_erase_blocking_trips``: an open trip refuses; a closed trip that can still be deleted refuses (delete it
  first, as before); a closed trip that keeps a record (a numbered invoice) does not; a trip in the trash does not.
- ``crm.erase_subject('traveler')``: the client of a completed trip with a numbered invoice is erased (their trip rows,
  party row and profile go); the trip and the invoice stay; the result counts ``trip_kept``. The same client on an open
  trip, or on a lost trip with no record, is refused (CRM12), dry run included.
- The crm-038 behaviour of every other scope is untouched (the trip erase of a plain trip still runs).
- Registered; the file runs again as a no-op.
"""

from __future__ import annotations

import json
import os
import uuid
from pathlib import Path
from typing import Any

import asyncpg
import pytest

from tests.integration.conftest import OWNER
from tests.integration.test_crm051_schema import _agency, _as_owner, _invoice, _trip

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

MIGRATION = Path(__file__).resolve().parents[2] / "migrations" / "101_crm_client_erase_closed_trips.sql"


def _blob() -> bytes:
    return os.urandom(40)  # shaped like a sealed value (>= 30 bytes); never opened here


async def _client(admin: asyncpg.Connection, tenant: uuid.UUID, trips: list[uuid.UUID]) -> dict[str, uuid.UUID]:
    """A client with an F2 profile, lead traveller of every trip in ``trips``."""
    ids = {"traveler": uuid.uuid4(), "token": uuid.uuid4()}
    await _as_owner(admin, tenant, "INSERT INTO crm.traveler_profile (traveler_token) VALUES ($1)", ids["token"])
    await _as_owner(
        admin, tenant,
        "INSERT INTO crm.traveler (traveler_id, display_name_enc, profile_token_enc) VALUES ($1, $2, $3)",
        ids["traveler"], _blob(), _blob(),
    )  # fmt: skip
    for trip in trips:
        await _as_owner(
            admin, tenant,
            "INSERT INTO crm.trip_traveler (trip_id, traveler_id, role) VALUES ($1, $2, 'lead')",
            trip, ids["traveler"],
        )  # fmt: skip
        await _as_owner(
            admin, tenant,
            "INSERT INTO crm.trip_party (trip_id, traveler_token, role) VALUES ($1, $2, 'lead')",
            trip, ids["token"],
        )  # fmt: skip
    return ids


async def _blocking(pool: asyncpg.Pool, tenant: uuid.UUID, traveler: uuid.UUID) -> list[uuid.UUID]:
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant))
        return list(await conn.fetchval("SELECT crm.client_erase_blocking_trips($1)", traveler))


async def _erase(
    pool: asyncpg.Pool, tenant: uuid.UUID, scope: str, subject: uuid.UUID, token: Any, *, dry_run: bool
) -> dict[str, Any]:
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant))
        await conn.execute("SELECT set_config('app.actor', 'job:crm_lifecycle', true)")
        await conn.execute("SET LOCAL ROLE crm_eraser")
        return json.loads(
            await conn.fetchval("SELECT crm.erase_subject($1, $2, $3, $4)", scope, subject, token, dry_run)
        )


async def _count(admin: asyncpg.Connection, tenant: uuid.UUID, sql: str, *args: Any) -> int:
    return int(await _as_owner(admin, tenant, sql, *args))


async def test_crm101_is_registered_and_runs_again_as_a_no_op(admin: asyncpg.Connection) -> None:
    assert await admin.fetchval("SELECT count(*) FROM shared.schema_versions WHERE version = 'crm-101'") == 1
    await admin.execute(f"SET ROLE {OWNER}")
    try:
        await admin.execute(MIGRATION.read_text(encoding="utf-8"))
    finally:
        await admin.execute("RESET ROLE")
    definer = await admin.fetchval(
        "SELECT prosecdef FROM pg_proc WHERE oid = 'crm.erase_subject(text, uuid, uuid, boolean)'::regprocedure"
    )
    assert definer is True


async def test_a_client_of_a_closed_trip_with_an_invoice_is_erased_and_the_invoice_stays(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    ids = await _agency(admin)
    tenant = ids["tenant"]
    trip = await _trip(admin, tenant, 2, [], stage="completed")
    await _invoice(admin, tenant, trip, "service_fee", "100", "0", "USD", status="paid")
    client = await _client(admin, tenant, [trip])
    assert await _blocking(app_pool, tenant, client["traveler"]) == []

    dry = await _erase(app_pool, tenant, "traveler", client["traveler"], client["token"], dry_run=True)
    assert dry["counts"]["trip_kept"] == 1 and dry["counts"]["trip_traveler"] == 1
    done = await _erase(app_pool, tenant, "traveler", client["traveler"], client["token"], dry_run=False)
    assert done["counts"]["trip_kept"] == 1
    assert done["counts"]["traveler"] == 1 and done["counts"]["trip_party"] == 1
    assert done["counts"]["traveler_profile"] == 1

    assert await _count(admin, tenant, "SELECT count(*) FROM crm.trip WHERE trip_id = $1", trip) == 1
    assert await _count(admin, tenant, "SELECT count(*) FROM crm.invoice WHERE trip_id = $1", trip) == 1
    assert await _count(admin, tenant, "SELECT count(*) FROM crm.trip_traveler WHERE trip_id = $1", trip) == 0
    assert await _count(admin, tenant, "SELECT count(*) FROM crm.trip_party WHERE trip_id = $1", trip) == 0
    assert await _count(admin, tenant, "SELECT count(*) FROM crm.traveler") == 0


@pytest.mark.parametrize("stage", ["booked", "lost"])
async def test_an_open_trip_or_a_deletable_closed_trip_still_refuses(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool, stage: str
) -> None:
    """booked: an open trip, even with a numbered invoice. lost: a closed trip with no record (delete it first)."""
    ids = await _agency(admin)
    tenant = ids["tenant"]
    trip = await _trip(admin, tenant, 2, [], stage=stage)
    if stage == "booked":
        await _invoice(admin, tenant, trip, "service_fee", "100", "0", "USD")
    client = await _client(admin, tenant, [trip])
    assert await _blocking(app_pool, tenant, client["traveler"]) == [trip]
    for dry_run in (True, False):
        with pytest.raises(asyncpg.PostgresError, match="traveler_on_trip") as err:
            await _erase(app_pool, tenant, "traveler", client["traveler"], client["token"], dry_run=dry_run)
        assert err.value.sqlstate == "CRM12"
    assert await _count(admin, tenant, "SELECT count(*) FROM crm.traveler") == 1

    # The trip goes to the trash: the client erase runs as before (no trip kept).
    await _as_owner(
        admin, tenant,
        "UPDATE crm.trip SET deleted_at = now(), deleted_by = 'member:x', purge_after = now() WHERE trip_id = $1",
        trip,
    )  # fmt: skip
    assert await _blocking(app_pool, tenant, client["traveler"]) == []
    done = await _erase(app_pool, tenant, "traveler", client["traveler"], client["token"], dry_run=False)
    assert done["counts"]["trip_kept"] == 0 and done["counts"]["traveler"] == 1


async def test_the_function_is_the_owner_s_invoker_and_the_app_may_ask(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    row = await admin.fetchrow(
        "SELECT prosecdef AS definer, pg_get_userbyid(proowner) AS owner FROM pg_proc"
        " WHERE oid = 'crm.client_erase_blocking_trips(uuid)'::regprocedure"
    )
    assert (row["definer"], row["owner"]) == (False, OWNER)
    ids = await _agency(admin)
    assert await _blocking(app_pool, ids["tenant"], uuid.uuid4()) == []
