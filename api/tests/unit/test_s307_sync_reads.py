"""S307 (AA-1209, C4.3 W50 findings 3 and 7): the Booking sync's proposal reads and the timezone check.

- ``proposal_lines.due_sets`` runs ``DUE_SQL`` only for an agency with an accepted builder version holding a hold
  (``SETS_GATE_SQL``); ``holds.parked_due`` has its own gate (tests/unit/test_aa1383_withdraw_release.py).
- ``DUE_SQL`` / ``PARK_CLOSED_SQL`` keep their predicates; the rows and their order are checked on PostgreSQL by
  tests/integration/test_s307_sync_reads.py.
- ``intake.settings.known_zone`` reads ``pg_timezone_names`` once per process.
"""

from __future__ import annotations

import uuid
from types import SimpleNamespace
from typing import Any

import pytest

from app.booking import proposal_lines
from app.intake import settings
from app.proposals import holds
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import system_ctx


def flat(sql: str) -> str:
    return " ".join(sql.split())


@pytest.mark.asyncio
async def test_due_sets_skips_an_agency_without_an_accepted_hold() -> None:
    conn = ScriptedConn().on(flat(proposal_lines.SETS_GATE_SQL), False)
    assert await proposal_lines.due_sets(system_ctx(conn)) == []
    assert [f for f, _ in conn.calls] == [flat(proposal_lines.SETS_GATE_SQL)]


@pytest.mark.asyncio
async def test_due_sets_reads_the_due_sets_behind_the_gate() -> None:
    row = {"proposal_id": uuid.uuid4(), "accepted_hold_id": "h1"}
    conn = ScriptedConn().on(flat(proposal_lines.SETS_GATE_SQL), True).on(flat(proposal_lines.DUE_SQL), [row])
    assert await proposal_lines.due_sets(system_ctx(conn), 7) == [row]
    assert conn.sql(flat(proposal_lines.DUE_SQL)) == [(7,)]


def test_the_rewritten_statements_keep_their_predicates() -> None:
    """The rewrite moved the anti-join and the lock into MATERIALIZED CTEs; every filter of the old text is still
    there (the PostgreSQL test proves the rows)."""
    due = flat(proposal_lines.DUE_SQL)
    for part in (
        "WITH lined AS MATERIALIZED",
        "JOIN crm.option o ON o.option_id = l.booking_line_id",
        "p.status = 'accepted' AND p.kind = 'builder' AND p.accepted_hold_id IS NOT NULL AND p.deleted_at IS NULL",
        "t.stage NOT IN ('lost', 'cancelled', 'completed')",
        "ORDER BY p.accepted_at, p.proposal_id LIMIT $1",
    ):
        assert part in due
    park = flat(holds.PARK_CLOSED_SQL)
    for part in (
        "WITH due AS MATERIALIZED",
        "q.status = 'sent' AND q.hold_id IS NOT NULL AND q.deleted_at IS NULL",
        "make_interval(secs => $1)",
        "EXISTS (SELECT 1 FROM crm.trip_cancellation x WHERE x.trip_id = t.trip_id)",
        "ORDER BY q.proposal_id LIMIT $2 FOR UPDATE OF q SKIP LOCKED",
        "SET hold_release_id = p.hold_id, hold_id = NULL",
        "RETURNING p.proposal_id",
    ):
        assert part in park


class ZoneConn:
    def __init__(self, names: list[str]) -> None:
        self.names = names
        self.reads = 0

    async def fetch(self, sql: str, *args: Any) -> list[dict[str, str]]:
        assert sql == settings.ZONES_SQL and args == ()
        self.reads += 1
        return [{"name": n} for n in self.names]


@pytest.mark.asyncio
async def test_the_zone_list_is_read_once_per_process(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "_ZONES", {})
    empty = ZoneConn([])
    assert await settings.known_zone(SimpleNamespace(conn=empty), "UTC") is False  # type: ignore[arg-type]
    assert settings._ZONES == {}  # an empty answer is never kept
    conn = ZoneConn(["UTC", "Asia/Bangkok", "Singapore"])
    ctx: Any = SimpleNamespace(conn=conn)
    assert await settings.known_zone(ctx, "Asia/Bangkok") is True
    assert await settings.known_zone(ctx, "asia/bangkok") is False  # exact match, as WHERE name = $1
    assert await settings.known_zone(ctx, "Mars/Olympus") is False
    assert await settings.known_zone(ctx, "Singapore") is True  # the shape check is the database's (crm-012)
    assert conn.reads == 1
