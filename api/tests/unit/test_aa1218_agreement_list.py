"""S302 (E2E Dev red, the confirm-step series): the agreement list caps versions inside their kind, so one crowded kind
never pushes the other kinds off Settings > Agreements. The PostgreSQL proof (101 booking terms drafts, the waiver
and the insurance declination still listed) is
``tests/integration/test_lifecycle_api.py::test_the_agreement_list_keeps_every_kind``."""

from __future__ import annotations

import pytest

from app.proposals import agreements
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import tenant_ctx


def test_the_cap_ranks_inside_each_kind() -> None:
    sql = " ".join(agreements.LIST_SQL.split())
    # Published first, then drafts newest first, then retired: ranked inside the kind, interleaved across kinds.
    assert "PARTITION BY kind, status = 'retired'" in sql
    assert "ORDER BY status = 'published' DESC, created_at DESC, doc_id" in sql
    assert "ORDER BY status = 'retired', kind_rank, kind LIMIT $1" in sql
    # The page order the web expects stays kind, newest first.
    assert sql.endswith("ORDER BY kind, created_at DESC")


@pytest.mark.asyncio
async def test_the_list_passes_the_cap() -> None:
    conn = ScriptedConn()
    listed = await agreements.list_docs(tenant_ctx(conn))
    assert listed["agreements"] == []
    assert conn.sql("FROM crm.agreement_doc") == [(agreements.LIST_CAP,)]
