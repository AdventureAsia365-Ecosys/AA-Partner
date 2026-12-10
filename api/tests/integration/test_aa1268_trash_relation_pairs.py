"""AA-1268 on PostgreSQL with the RDS role shape: the daily ``crm_lifecycle`` run and a relationship pair in the trash.

Two relationships (each a pair of rows: crm-006 ``traveler_relation_mirror`` adds the inverse and mirrors the trash
stamp) go to the trash and their window passes. A DRY RUN and the live run give the same counts: 2 purged, 2 already
gone (the inverse rows), nothing kept; the DRY RUN changes nothing and the live run leaves no relationship row of the
agency behind, no orphan with a dangling or empty ``inverse_id`` either. A relationship still live is untouched.
"""

from __future__ import annotations

import json
import os
import uuid

import asyncpg
import pytest

from app.lifecycle.job import ACTOR, run_agency
from app.tenancy import lifecycle_tx
from tests.integration.test_crm005_intake import _agency, _keys
from tests.integration.test_crm051_schema import _as_owner

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

COUNT_SQL = "SELECT count(*) FROM crm.traveler_relation"
ORPHAN_SQL = (
    "SELECT count(*) FROM crm.traveler_relation r WHERE r.inverse_id IS NULL"
    " OR NOT EXISTS (SELECT 1 FROM crm.traveler_relation i WHERE i.relation_id = r.inverse_id)"
)


async def _traveler(admin: asyncpg.Connection, tenant: uuid.UUID) -> uuid.UUID:
    return await _as_owner(
        admin,
        tenant,
        "INSERT INTO crm.traveler (display_name_enc) VALUES ($1) RETURNING traveler_id",
        os.urandom(40),  # shaped like a sealed value; never opened here
    )


async def _relation(admin: asyncpg.Connection, tenant: uuid.UUID, kind: str) -> uuid.UUID:
    a, b = await _traveler(admin, tenant), await _traveler(admin, tenant)
    return await _as_owner(
        admin,
        tenant,
        "INSERT INTO crm.traveler_relation (from_traveler_id, to_traveler_id, kind) VALUES ($1, $2, $3)"
        " RETURNING relation_id",
        a,
        b,
        kind,
    )


async def test_a_pair_in_the_trash_is_purged_once_and_counted_honestly(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    tenant, _people = await _agency(app_pool, "owner")
    trashed = [await _relation(admin, tenant, "spouse"), await _relation(admin, tenant, "friend")]
    await _relation(admin, tenant, "sibling")  # stays live
    assert await _as_owner(admin, tenant, COUNT_SQL) == 6  # every relationship is a pair
    for relation in trashed:  # the trash stamp is mirrored onto the inverse row (crm-006)
        await _as_owner(
            admin,
            tenant,
            "UPDATE crm.traveler_relation SET deleted_at = now() - interval '31 days', deleted_by = 'member:test',"
            " purge_after = now() - interval '1 day' WHERE relation_id = $1",
            relation,
        )
    in_trash = "SELECT count(*) FROM crm.traveler_relation WHERE deleted_at IS NOT NULL"
    assert await _as_owner(admin, tenant, in_trash) == 4

    for dry_run in (True, False):
        async with lifecycle_tx(app_pool, tenant, actor=ACTOR) as ctx:
            counts = await run_agency(ctx, dry_run=dry_run, keys=_keys(), store=None)
        assert counts["due_trash_relation"] == 4, dry_run
        assert counts["trash_relation_purged"] == 2 and counts["trash_relation_already_gone"] == 2, dry_run
        assert not any(k.startswith("trash_kept_") for k in counts), (dry_run, counts)
        assert await _as_owner(admin, tenant, COUNT_SQL) == (6 if dry_run else 2), dry_run

    assert await _as_owner(admin, tenant, ORPHAN_SQL) == 0, "the live pair keeps both rows, nothing dangles"
    live = await _as_owner(
        admin, tenant, "SELECT counts::text FROM crm.lifecycle_run WHERE kind = 'crm_lifecycle' AND NOT dry_run"
    )
    run = json.loads(live)
    assert run["trash_relation_already_gone"] == 2 and "trash_kept_subject_not_found" not in run
