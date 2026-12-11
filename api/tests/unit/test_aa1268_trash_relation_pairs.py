"""AA-1268: the trash purge of ``crm_lifecycle`` counts a relationship pair once.

A relationship is two rows (crm-006 ``traveler_relation_mirror``: erasing one deletes its inverse in the same
statement), both in the trash with the same ``purge_after``. The first live run (10/12/2026) erased 24 of 48 due
relations and counted the other 24 ``trash_kept_subject_not_found``, though nothing was kept: their pair had taken them.
Now the inverse of a pair this run erased (or, in a DRY RUN, would erase) is counted ``trash_relation_already_gone``
without a second erase, so the DRY RUN and the live run give the same counts; an item the erase no longer finds
(CRM13) is ``trash_<kind>_already_gone``, never "kept". A kept item (a hold) does not mark its pair gone. No DB.
"""

from __future__ import annotations

import uuid
from typing import Any

import pytest

from app.errors import Conflict, NotFound
from app.lifecycle import growth
from app.lifecycle import job as lifecycle_job
from app.tenancy import LifecycleContext
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import TENANT

A = uuid.UUID("00000000-0000-4000-8000-0000000012a1")
B = uuid.UUID("00000000-0000-4000-8000-0000000012a2")
C = uuid.UUID("00000000-0000-4000-8000-0000000012a3")
D = uuid.UUID("00000000-0000-4000-8000-0000000012a4")
NOTE = uuid.UUID("00000000-0000-4000-8000-0000000012b1")
RULE = growth.GrowthRule(2, 1000)  # the growth stop never trips here


def _ctx(conn: ScriptedConn) -> LifecycleContext:
    return LifecycleContext(conn=conn, tenant_id=TENANT, actor="job:crm_lifecycle", status="active")


def _conn(relations: list[dict[str, Any]], notes: list[dict[str, Any]] | None = None) -> ScriptedConn:
    return (
        ScriptedConn()
        .on("FROM crm.traveler_relation WHERE deleted_at", relations)
        .on("FROM crm.note WHERE deleted_at", notes or [])
        .on("AS due_submission", {"due_submission": 0, "due_trash_relation": len(relations)})
    )


def test_the_due_list_of_a_relation_names_its_pair_and_other_kinds_none() -> None:
    assert "inverse_id AS pair FROM crm.traveler_relation" in lifecycle_job.TRASH_DUE_SQL["relation"]
    assert "NULL::uuid AS pair FROM crm.trip" in lifecycle_job.TRASH_DUE_SQL["trip"]


@pytest.mark.parametrize("dry_run", [True, False])
@pytest.mark.asyncio
async def test_a_pair_is_erased_once_and_its_inverse_counted_already_gone(
    monkeypatch: pytest.MonkeyPatch, dry_run: bool
) -> None:
    erased: list[uuid.UUID] = []

    async def fake_erase(ctx: Any, kind: str, subject: uuid.UUID, *, dry_run: bool, **_: Any) -> dict[str, int]:
        erased.append(subject)
        return {"traveler_relation": 1}

    monkeypatch.setattr(lifecycle_job.erase, "erase", fake_erase)
    conn = _conn([{"id": A, "pair": B}, {"id": B, "pair": A}, {"id": C, "pair": D}, {"id": D, "pair": C}])
    counts = await lifecycle_job.run_agency(_ctx(conn), dry_run=dry_run, keys=None, store=None, pilot=True, rule=RULE)
    assert erased == [A, C]
    assert counts["trash_relation_purged"] == 2 and counts["trash_relation_already_gone"] == 2
    assert not any(k.startswith("trash_kept_") for k in counts)
    assert counts["due_trash_relation"] == 4  # the candidates stay the rows due (the growth stop's measure)


@pytest.mark.asyncio
async def test_a_kept_relation_leaves_its_inverse_to_its_own_turn(monkeypatch: pytest.MonkeyPatch) -> None:
    async def held(ctx: Any, kind: str, subject: uuid.UUID, *, dry_run: bool, **_: Any) -> dict[str, int]:
        raise Conflict("legal_hold")

    monkeypatch.setattr(lifecycle_job.erase, "erase", held)
    conn = _conn([{"id": A, "pair": B}, {"id": B, "pair": A}])
    counts = await lifecycle_job.run_agency(_ctx(conn), dry_run=False, keys=None, store=None, pilot=True, rule=RULE)
    assert counts["trash_kept_legal_hold"] == 2 and "trash_relation_already_gone" not in counts


@pytest.mark.asyncio
async def test_an_item_the_erase_no_longer_finds_is_already_gone_not_kept(monkeypatch: pytest.MonkeyPatch) -> None:
    """A row in the due list that an earlier erase of the same run removed (a relation without its pair id, a note)."""

    async def missing(ctx: Any, kind: str, subject: uuid.UUID, *, dry_run: bool, **_: Any) -> dict[str, int]:
        raise NotFound("subject_not_found")

    monkeypatch.setattr(lifecycle_job.erase, "erase", missing)
    conn = _conn([{"id": A, "pair": None}], [{"id": NOTE, "pair": None}])
    counts = await lifecycle_job.run_agency(_ctx(conn), dry_run=False, keys=None, store=None, pilot=True, rule=RULE)
    assert counts["trash_relation_already_gone"] == 1 and counts["trash_note_already_gone"] == 1
    assert not any(k.startswith("trash_kept_") for k in counts)
    assert growth.deletions(counts) == 0, "already gone is not a deletion of this item"
