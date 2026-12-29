"""AA-1340 on PostgreSQL with the RDS role shape: the counts of the staff Today page (``GET /crm/staff/v1/today``).

- Each count equals the rows of the page its row opens (the S-02 board with ``view``, the extra-night list, the support
  agencies not started, the caller's live sessions).
- What is not in ``releases.missing``: complete, withdrawn, purged, leaving in 22 days, already under way, no date.
- Late or due today is decided on each agency's own calendar day.
- Groups: no ops count without ``crm-ops``, no grant count without ``crm-support``; the Dev-only E2E identity counts
  synthetic agencies only; nothing is written, the agency's audit included.
- One database call: the statements do not grow with the agencies, and no tenant setting stays on the connection.
  The function itself: test_aa1340_counts_fn_db.py.

The database is shared by the whole run, so a test narrows the agency registry to its own agencies.
"""

from __future__ import annotations

import datetime as dt
import json
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import asyncpg
import pytest

from app import staff_counts, staff_today
from app.audit_export import registry
from app.booking import extra_nights
from app.ops_release import staff as ops_staff
from app.support import sessions
from app.tenancy import tenant_tx
from tests.integration.test_crm005_intake import _keys, _owner_fetch
from tests.integration.test_crm006_travellers import _inquiry
from tests.integration.test_ops_release_api import _feed, _seed, _setup, _sync
from tests.integration.test_staff_console_api import _breakglass, _set_synthetic, staff
from tests.integration.test_support_access_api import _grant

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

DAY = dt.timedelta(days=1)
NIGHTS = {"position": "before", "place": "Lotus Bay", "nights": 1, "rooms": 1, "adults": 2, "children": 0}


@pytest.fixture
def only(monkeypatch: pytest.MonkeyPatch) -> Any:
    """``only(tenant, ...)``: the registry lists these agencies and no other."""
    every = registry.agencies

    def narrow(*tenants: uuid.UUID) -> None:
        async def listed(pool: asyncpg.Pool) -> list[registry.Agency]:
            return [a for a in await every(pool) if a.tenant_id in tenants]

        monkeypatch.setattr(registry, "agencies", listed)

    return narrow


async def _rows(pool: asyncpg.Pool, caller: Any) -> dict[str, dict[str, Any]]:
    return {r["id"]: r for r in (await staff_today.today(pool, caller))["rows"]}


async def _released(pool: asyncpg.Pool) -> dict[str, Any]:
    s = await _setup(pool)
    await _feed(pool, s["tenant"], "line.confirmed", s["line"])
    assert (await _sync(pool, s["keys"], s["tenant"], s["trip"]))["created"] == 1
    return s


async def _set(admin: asyncpg.Connection, s: dict[str, Any], sets: str, *args: Any) -> None:
    sql = f"UPDATE crm.ops_release SET {sets} WHERE trip_id = $1 RETURNING ops_release_id"  # noqa: S608 — test text
    assert len(await _owner_fetch(admin, s["tenant"], sql, s["trip"], *args)) == 1


async def _audit_count(admin: asyncpg.Connection, tenant: uuid.UUID) -> int:
    return (await _owner_fetch(admin, tenant, "SELECT count(*) AS n FROM crm.audit_event"))[0]["n"]


async def _same_as_board(pool: asyncpg.Pool, ops: Any, view: str, row: dict[str, Any]) -> list[dict[str, Any]]:
    board = await ops_staff.board(pool, ops, view=view)
    assert board["view"] == view and len(board["items"]) == row["count"]
    return board["items"]


async def test_missing_counts_the_rows_of_its_view_and_the_band_follows_the_due_day(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection, only: Any
) -> None:
    s = await _released(app_pool)
    only(s["tenant"])
    ops = staff("crm-ops")
    today, row = s["today"], "releases.missing"
    old = dt.datetime.now(dt.UTC) - 60 * DAY

    async def missing(start: dt.date | None, released: dt.datetime) -> dict[str, Any]:
        await _set(admin, s, "start_date = $2::date, end_date = $2::date + 5, released_at = $3", start, released)
        found = (await _rows(app_pool, ops))[row]
        await _same_as_board(app_pool, ops, "missing", found)
        return found

    # Released today, leaving in 10 days: due today, not ten days late before it existed.
    got = await missing(today + 10 * DAY, dt.datetime.now(dt.UTC))
    assert (got["count"], got["band"], got["due_at"]) == (1, "due_today", today.isoformat())
    # Day 21 is due today, day 20 of an older release is late by one day, a trip leaving today still counts.
    got = await missing(today + 21 * DAY, old)
    assert (got["count"], got["band"], got["due_at"]) == (1, "due_today", today.isoformat())
    got = await missing(today + 20 * DAY, old)
    assert (got["count"], got["band"], got["due_at"]) == (1, "late", (today - DAY).isoformat())
    assert (await missing(today, old))["count"] == 1
    # Day 22, a trip already under way and a release without a date are not in it.
    for start in (today + 22 * DAY, today - DAY, None):
        got = await missing(start, old)
        assert (got["count"], got["band"], got["due_at"]) == (0, "due_today", None), start

    # The full board still lists the trip under way (unchanged without the view), and names no view.
    await _set(admin, s, "start_date = $2::date, end_date = $2::date + 5", today - DAY)
    board = await ops_staff.board(app_pool, ops)
    assert [i["trip_id"] for i in board["items"]] == [str(s["trip"])] and "view" not in board

    # Complete, then purged: not in it either.
    await _set(admin, s, "start_date = $2::date, end_date = $2::date + 5, complete = true", today + 5 * DAY)
    assert (await _rows(app_pool, ops))[row]["count"] == 0
    await _set(
        admin, s, "complete = false, purged_at = now(), purge_reason = 'retention', payload_enc = NULL, "
        "deletion_receipt = '{}'::jsonb",
    )  # fmt: skip
    assert (await _rows(app_pool, ops))[row]["count"] == 0


async def test_the_due_day_is_the_agencys_calendar_day(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection, only: Any
) -> None:
    s = await _released(app_pool)
    only(s["tenant"])
    zone = "Pacific/Kiritimati"  # UTC+14: just after its midnight it is still the day before in UTC
    [made] = await _owner_fetch(
        admin, s["tenant"], "INSERT INTO crm.tenant_settings (tenant_id, timezone) VALUES ($1, $2) "
        "ON CONFLICT (tenant_id) DO UPDATE SET timezone = excluded.timezone RETURNING timezone",
        s["tenant"], zone,
    )  # fmt: skip
    assert made["timezone"] == zone
    [day] = await _owner_fetch(admin, s["tenant"], "SELECT (now() AT TIME ZONE $1)::date AS d", zone)
    await _set(
        admin, s, "start_date = $2::date, end_date = $2::date, "
        "released_at = ($2::date - 10)::timestamp AT TIME ZONE $3",
        day["d"] + 10 * DAY, zone,
    )  # fmt: skip
    got = (await _rows(app_pool, staff("crm-ops")))["releases.missing"]
    assert (got["count"], got["band"], got["due_at"]) == (1, "due_today", day["d"].isoformat())


async def test_a_late_agency_wins_the_band_and_the_due_day(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection, only: Any
) -> None:
    late, on_time = await _released(app_pool), await _released(app_pool)
    only(late["tenant"], on_time["tenant"])
    old = dt.datetime.now(dt.UTC) - 60 * DAY
    await _set(admin, late, "start_date = $2, end_date = $2, released_at = $3", late["today"] + 16 * DAY, old)
    got = (await _rows(app_pool, staff("crm-ops")))["releases.missing"]
    assert (got["count"], got["band"], got["due_at"]) == (2, "late", (late["today"] - 5 * DAY).isoformat())


async def test_withdrawn_counts_the_look_back_and_leaves_missing(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection, only: Any
) -> None:
    s, live = await _released(app_pool), await _released(app_pool)
    only(s["tenant"], live["tenant"])
    ops = staff("crm-ops")
    at = dt.datetime.now(dt.UTC) - 2 * DAY
    await _set(admin, s, "withdrawn_at = $2, withdraw_reason = 'agency_withdrawn'", at)
    rows = await _rows(app_pool, ops)
    assert rows["releases.missing"]["count"] == 1  # the live one only
    got = rows["releases.withdrawn"]
    assert (got["count"], got["band"], got["oldest_at"]) == (1, "watch", at.isoformat())
    [item] = await _same_as_board(app_pool, ops, "withdrawn", got)
    assert (item["trip_id"], item["status"]) == (str(s["trip"]), "withdrawn")
    [item] = await _same_as_board(app_pool, ops, "missing", rows["releases.missing"])
    assert item["trip_id"] == str(live["trip"])
    # Past the look-back (crm.staff_console.board_past_days) it is gone from both.
    await _set(admin, s, "withdrawn_at = $2", at - 200 * DAY)
    got = (await _rows(app_pool, ops))["releases.withdrawn"]
    assert (got["count"], got["oldest_at"]) == (0, None)
    await _same_as_board(app_pool, ops, "withdrawn", got)


async def test_extra_nights_counts_the_open_requests_of_its_list(app_pool: asyncpg.Pool, only: Any) -> None:
    s = await _setup(app_pool)
    only(s["tenant"])
    ops, agent = staff("crm-ops"), s["who"]["agent"][0]
    made = []
    for days in (1, 2):
        async with tenant_tx(app_pool, agent, s["tenant"]) as ctx:
            body = {**NIGHTS, "check_in": (s["start"] - days * DAY).isoformat()}
            made.append(await extra_nights.create(ctx, s["trip"], body))
    got = (await _rows(app_pool, ops))["extra_nights"]
    assert (got["count"], got["band"]) == (2, "do") and got["oldest_at"] is not None
    assert len((await extra_nights.staff_board(app_pool, ops))["items"]) == 2
    async with tenant_tx(app_pool, agent, s["tenant"]) as ctx:
        await extra_nights.close(ctx, uuid.UUID(made[0]["request_id"]), "quoted")
    assert (await _rows(app_pool, ops))["extra_nights"]["count"] == 1
    assert len((await extra_nights.staff_board(app_pool, ops))["items"]) == 1


async def test_a_grant_waits_until_someone_starts_and_a_session_is_the_callers_own(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection, only: Any
) -> None:
    tenant, owner, _trip, _lead = await _inquiry(app_pool, _keys())
    only(tenant)
    me, other = staff("crm-support"), staff("crm-support")
    assert (await _rows(app_pool, me))["support.waiting"]["count"] == 0
    await _grant(app_pool, owner, tenant)
    [item] = (await sessions.granted_agencies(app_pool, me))["items"]
    rows = await _rows(app_pool, me)
    assert rows["support.waiting"]["count"] == 1 and item["started"] is False
    assert rows["support.waiting"]["due_at"] == item["expires_at"]
    assert (rows["sessions.mine"]["count"], rows["sessions.mine"]["href"]) == (0, "/staff/support")

    opened = await sessions.start_support(app_pool, me, tenant, ticket_ref="SUP-7")
    rows = await _rows(app_pool, me)
    assert rows["support.waiting"]["count"] == 0
    mine = rows["sessions.mine"]
    assert (mine["count"], mine["href"], mine["due_at"]) == (1, f"/staff/support/{tenant}", opened["expires_at"])
    # Someone else: the grant is answered, the session is not theirs.
    rows = await _rows(app_pool, other)
    assert (rows["support.waiting"]["count"], rows["sessions.mine"]["count"]) == (0, 0)
    assert rows["sessions.mine"]["href"] == "/staff/support"
    # Ended: no longer mine, and the used grant does not wait again.
    await sessions.end_session(app_pool, me, tenant, kind="support")
    rows = await _rows(app_pool, me)
    assert (rows["support.waiting"]["count"], rows["sessions.mine"]["count"]) == (0, 0)
    assert (await sessions.granted_agencies(app_pool, me))["items"][0]["started"] is True


@pytest.mark.parametrize("ends", ["expired", "revoked"])
async def test_a_grant_that_ends_takes_the_session_row_with_it(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection, only: Any, ends: str
) -> None:
    tenant, owner, _trip, _lead = await _inquiry(app_pool, _keys())
    only(tenant)
    me = staff("crm-support")
    await _grant(app_pool, owner, tenant)
    await sessions.start_support(app_pool, me, tenant, ticket_ref="SUP-8")
    assert (await _rows(app_pool, me))["sessions.mine"]["count"] == 1
    # The grant alone ends; the session row still says active, as before any sweep.
    sets = (
        "starts_at = now() - interval '2 days', expires_at = now() - interval '1 minute'"
        if ends == "expired"
        else "status = 'revoked', ended_at = now(), ended_by = 'member:test'"
    )
    sql = f"UPDATE crm.support_grant SET {sets} RETURNING support_grant_id"  # noqa: S608 — test text
    assert len(await _owner_fetch(admin, tenant, sql)) == 1
    assert (await _owner_fetch(admin, tenant, "SELECT status FROM crm.support_session"))[0]["status"] == "active"
    rows = await _rows(app_pool, me)
    assert (rows["sessions.mine"]["count"], rows["support.waiting"]["count"]) == (0, 0)


async def test_two_sessions_in_one_agency_link_to_it_and_a_lock_ends_only_the_support_one(
    app_pool: asyncpg.Pool, only: Any
) -> None:
    first, owner, _t1, _l1 = await _inquiry(app_pool, _keys())
    second, _owner2, _t2, _l2 = await _inquiry(app_pool, _keys())
    only(first, second)
    both = staff("crm-ops", "crm-support")
    await _grant(app_pool, owner, first)
    await sessions.start_support(app_pool, both, first, ticket_ref="SUP-9")
    await _breakglass(app_pool, both, first)
    mine = (await _rows(app_pool, both))["sessions.mine"]
    assert (mine["count"], mine["href"]) == (2, f"/staff/support/{first}")
    await _breakglass(app_pool, both, second)
    mine = (await _rows(app_pool, both))["sessions.mine"]
    assert (mine["count"], mine["href"]) == (3, "/staff/support")
    # A lock does not end the support session, but nobody can read with it: only break-glass still counts.
    await _seed(app_pool, first, "UPDATE crm.tenant SET status = 'locked' WHERE tenant_id = $1", first,
                actor="platform:test")  # fmt: skip
    mine = (await _rows(app_pool, both))["sessions.mine"]
    assert (mine["count"], mine["href"]) == (2, "/staff/support")


async def test_a_locked_agency_does_not_wait_for_support(app_pool: asyncpg.Pool, only: Any) -> None:
    tenant, owner, _trip, _lead = await _inquiry(app_pool, _keys())
    only(tenant)
    await _grant(app_pool, owner, tenant)
    me = staff("crm-support")
    assert (await _rows(app_pool, me))["support.waiting"]["count"] == 1
    await _seed(app_pool, tenant, "UPDATE crm.tenant SET status = 'locked' WHERE tenant_id = $1", tenant,
                actor="platform:test")  # fmt: skip
    assert (await _rows(app_pool, me))["support.waiting"]["count"] == 0
    assert (await sessions.granted_agencies(app_pool, me))["items"] == []


async def test_the_e2e_identity_counts_synthetic_agencies_only_and_nothing_is_audited(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection, only: Any
) -> None:
    s = await _released(app_pool)
    tenant, agent = s["tenant"], s["who"]["agent"][0]
    only(tenant)
    async with tenant_tx(app_pool, agent, tenant) as ctx:
        await extra_nights.create(ctx, s["trip"], {**NIGHTS, "check_in": (s["start"] - DAY).isoformat()})
    await _grant(app_pool, s["who"]["owner"][0], tenant)
    e2e = staff("crm-ops", "crm-support", e2e=True)
    person = staff("crm-ops", "crm-support")
    await _breakglass(app_pool, e2e, tenant)
    before = await _audit_count(admin, tenant)
    views = "SELECT view_count FROM crm.ops_release"
    assert (await _owner_fetch(admin, tenant, views))[0]["view_count"] == 0

    counted = {"releases.missing": 1, "extra_nights": 1, "releases.withdrawn": 0, "support.waiting": 1}
    answer = await staff_today.today(app_pool, e2e)
    assert {r["id"]: r["count"] for r in answer["rows"]} == {**counted, "sessions.mine": 1}
    # Counts, times and links: nothing of the agency but the id in the link to the caller's own session.
    text = json.dumps(answer)
    for never in ("Sen Vàng", "Lotus", "River loop", str(s["trip"]), e2e.sub, "INC-9"):
        assert never not in text, never

    await _set_synthetic(admin, tenant, False)
    assert {r["count"] for r in (await _rows(app_pool, e2e)).values()} == {0}
    assert {i: r["count"] for i, r in (await _rows(app_pool, person)).items()} == {**counted, "sessions.mine": 0}

    # No page load above left a trace in the agency's access log or on the release.
    assert await _audit_count(admin, tenant) == before
    assert (await _owner_fetch(admin, tenant, views))[0]["view_count"] == 0


async def test_the_statements_do_not_grow_with_the_agencies_and_no_tenant_stays_set(
    app_pool: asyncpg.Pool, only: Any
) -> None:
    ids = [(await _inquiry(app_pool, _keys()))[0] for _ in range(4)]
    both = staff("crm-ops", "crm-support")

    async def statements(*agencies: uuid.UUID) -> list[str]:
        """What one page load sends, over a pool of one connection that is left as a page load leaves it."""
        only(*agencies)
        seen: list[str] = []
        async with app_pool.acquire() as conn:
            pool: Any = _OneConnection(conn)
            conn.add_query_logger(lambda q: seen.append(q.query))
            await staff_today.today(pool, both)
            sent = list(seen)
            assert not await conn.fetchval("SELECT current_setting('app.tenant_id', true)")
            assert await conn.fetchval("SELECT count(*) FROM crm.tenant") == 0
        return sent

    await statements(ids[0])  # a new connection first asks PostgreSQL about the array types
    one = await statements(ids[0])
    assert await statements(*ids) == one
    assert sum(staff_counts.COUNTS_SQL == q for q in one) == 1 and len(one) <= 4, one


class _OneConnection:
    """A pool that always hands out the same connection."""

    def __init__(self, conn: Any) -> None:
        self.conn = conn
        self.fetch = conn.fetch

    @asynccontextmanager
    async def acquire(self) -> AsyncIterator[Any]:
        yield self.conn
