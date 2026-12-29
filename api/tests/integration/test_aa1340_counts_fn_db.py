"""AA-1340 on PostgreSQL with the RDS role shape: ``crm.staff_today_counts``, the counts of the staff Today page over
many agencies in one call.

- Parity: for every state of a release, an extra-night request, a grant and a session the function answers what the
  per-agency queries answer inside ``ops_tx`` / ``staff_tx``, and what the lists show.
- The gates: agency status per surface, the trash, the Dev-only E2E identity, empty and NULL lists.
- The tenant boundary: no agency's row counts for another one, and no tenant setting outlives the call.

The per-agency reference queries below are built from the ``WHERE`` of the lists in the API.
"""

from __future__ import annotations

import datetime as dt
import uuid
from typing import Any

import asyncpg
import pytest

from app import platform_settings as ps
from app.booking import extra_nights
from app.errors import Conflict, Forbidden, NotFound
from app.ops_release import build, service
from app.ops_release import staff as ops_staff
from app.support import sessions
from app.tenancy import ENTITLEMENT_FEED_ACTOR, OPS_STATUSES, STAFF_STATUSES, ops_tx, staff_actor, staff_tx, tenant_tx
from tests.integration.test_crm005_intake import _keys, _owner_fetch
from tests.integration.test_crm006_travellers import _inquiry
from tests.integration.test_ops_release_api import _feed, _setup, _sync
from tests.integration.test_staff_console_api import _breakglass, _set_synthetic, staff
from tests.integration.test_support_access_api import _grant

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

DAY = dt.timedelta(days=1)
SIGNATURE = "crm.staff_today_counts(uuid[],text[],text[],text[],text,text,boolean,integer,integer,text)"
CALL = "SELECT * FROM crm.staff_today_counts($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)"
NIGHTS = {"position": "before", "place": "Lotus Bay", "nights": 1, "rooms": 1, "adults": 2, "children": 0}
EAST, WEST = "Pacific/Kiritimati", "Pacific/Pago_Pago"  # UTC+14 and UTC-11: never on the same calendar day

MISSING_REF = f"""
SELECT count(*)::int AS n, min(greatest(r.start_date - {service.T21_DAYS},
         (r.released_at AT TIME ZONE coalesce((SELECT timezone FROM crm.tenant_settings LIMIT 1), $3))::date)) AS due
  FROM crm.ops_release r WHERE {ops_staff.MISSING_WHERE}
"""  # noqa: S608 — fixed text
WITHDRAWN_REF = f"""
SELECT count(*)::int AS n, min(r.withdrawn_at) AS oldest FROM crm.ops_release r WHERE {ops_staff.WITHDRAWN_WHERE}
"""  # noqa: S608 — fixed text
NIGHTS_REF = f"""
SELECT count(*)::int AS n, min(created_at) AS oldest FROM crm.aa_extra_night_request WHERE {extra_nights.OPEN_WHERE}
"""  # noqa: S608 — fixed text
LIVE_REF = f"""
SELECT s.kind, s.started_at, s.expires_at FROM crm.support_session s
  LEFT JOIN crm.support_grant g ON g.support_grant_id = s.support_grant_id
 WHERE s.staff_iss = $1 AND s.staff_sub = $2 AND {sessions._LIVE}
"""  # noqa: S608 — fixed text


def _past() -> int:
    return int(ps.get(ps.STAFF_BOARD_PAST_DAYS))


def _args(caller: Any, *agencies: uuid.UUID, **over: Any) -> list[Any]:
    """The call for a caller of both groups; ``over`` replaces one argument."""
    named = {
        "agencies": list(agencies),
        "ops": sorted(OPS_STATUSES),
        "session": sorted(STAFF_STATUSES["breakglass"]),
        "grant": sorted(STAFF_STATUSES["support"]),
        "iss": caller.iss,
        "sub": caller.sub,
        "synthetic_only": caller.e2e_synthetic_only,
        "due_days": service.T21_DAYS,
        "past_days": _past(),
        "tz": build.DEFAULT_TZ,
    }
    assert set(over) <= set(named)
    return list({**named, **over}.values())


async def _counts(pool: asyncpg.Pool, caller: Any, *agencies: uuid.UUID, **over: Any) -> dict[uuid.UUID, Any]:
    """The function as the API calls it: one read-only transaction of ``crm_app`` with no tenant set."""
    async with pool.acquire() as conn, conn.transaction(readonly=True):
        rows = await conn.fetch(CALL, *_args(caller, *agencies, **over))
        assert not await conn.fetchval("SELECT current_setting('app.tenant_id', true)")
        assert await conn.fetchval("SELECT count(*) FROM crm.tenant") == 0
    return {r["agency_id"]: dict(r) for r in rows}


def _least(values: list[Any]) -> Any:
    return min(values, default=None)


async def _reference(pool: asyncpg.Pool, caller: Any, agency: uuid.UUID) -> dict[str, Any] | None:
    """The same row from one transaction per agency and surface, through the staff contexts; None = both refuse."""
    found: dict[str, Any] = {}
    try:
        async with ops_tx(pool, caller, agency) as ctx:
            on = await service.today(ctx)
            m = await ctx.conn.fetchrow(MISSING_REF, on, on + service.T21_DAYS * DAY, build.DEFAULT_TZ)
            w = await ctx.conn.fetchrow(WITHDRAWN_REF, on - _past() * DAY)
            x = await ctx.conn.fetchrow(NIGHTS_REF)
            found |= {
                "agency_status": ctx.status, "local_day": on, "missing": m["n"], "missing_due": m["due"],
                "withdrawn": w["n"], "withdrawn_oldest": w["oldest"],
                "extra_nights": x["n"], "extra_nights_oldest": x["oldest"],
            }  # fmt: skip
    except (NotFound, Forbidden):
        pass
    try:
        async with staff_tx(pool, agency, caller=caller, actor=staff_actor("support", caller),
                            statuses=STAFF_STATUSES["breakglass"]) as ctx:  # fmt: skip
            grant = None
            if ctx.status in STAFF_STATUSES["support"]:
                grant = await ctx.conn.fetchrow(sessions.GRANT_SUMMARY_SQL)
            waits = grant is not None and not grant["started"]
            live = await ctx.conn.fetch(LIVE_REF, caller.iss, caller.sub)
            found |= {
                "waiting": int(waits),
                "waiting_oldest": grant["starts_at"] if waits else None,
                "waiting_due": grant["expires_at"] if waits else None,
            }
            for kind in ("support", "breakglass"):
                mine = [s for s in live if s["kind"] == kind]
                found |= {
                    f"{kind}_sessions": len(mine),
                    f"{kind}_oldest": _least([s["started_at"] for s in mine]),
                    f"{kind}_due": _least([s["expires_at"] for s in mine]),
                }
    except (NotFound, Conflict, Forbidden):
        pass
    return {"agency_id": agency, **found} if found else None


async def _same(pool: asyncpg.Pool, caller: Any, *agencies: uuid.UUID) -> dict[uuid.UUID, Any]:
    """The function's rows, after checking each against the per-agency queries (an agency left out by both too)."""
    got = await _counts(pool, caller, *agencies)
    for agency in agencies:
        assert got.get(agency) == await _reference(pool, caller, agency), agency
    return got


async def _released(pool: asyncpg.Pool) -> dict[str, Any]:
    s = await _setup(pool)
    await _feed(pool, s["tenant"], "line.confirmed", s["line"])
    assert (await _sync(pool, s["keys"], s["tenant"], s["trip"]))["created"] == 1
    return s


async def _set(admin: asyncpg.Connection, s: dict[str, Any], sets: str, *args: Any) -> None:
    sql = f"UPDATE crm.ops_release SET {sets} WHERE trip_id = $1 RETURNING ops_release_id"  # noqa: S608 — test text
    assert len(await _owner_fetch(admin, s["tenant"], sql, s["trip"], *args)) == 1


async def _zone(admin: asyncpg.Connection, tenant: uuid.UUID, zone: str) -> dt.date:
    """The agency's time zone; returns its calendar day."""
    [row] = await _owner_fetch(
        admin, tenant, "INSERT INTO crm.tenant_settings (tenant_id, timezone) VALUES ($1, $2) "
        "ON CONFLICT (tenant_id) DO UPDATE SET timezone = excluded.timezone "
        "RETURNING (now() AT TIME ZONE timezone)::date AS d",
        tenant, zone,
    )  # fmt: skip
    return row["d"]


async def _agency_set(admin: asyncpg.Connection, tenant: uuid.UUID, sets: str, actor: str = "platform:test") -> None:
    async with admin.transaction():
        await admin.execute("SET LOCAL ROLE crm_owner")
        await admin.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant))
        await admin.execute("SELECT set_config('app.actor', $1, true)", actor)
        done = await admin.execute(f"UPDATE crm.tenant SET {sets} WHERE tenant_id = $1", tenant)  # noqa: S608
    assert done == "UPDATE 1"


async def _board(pool: asyncpg.Pool, caller: Any, view: Any, agency: uuid.UUID) -> int:
    items = (await ops_staff.board(pool, caller, view=view))["items"]
    return len([i for i in items if i["tenant_id"] == str(agency)])


async def test_every_state_of_a_release_counts_as_in_the_board(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection
) -> None:
    s = await _released(app_pool)
    agency, today, ops = s["tenant"], s["today"], staff("crm-ops", "crm-support")
    now = dt.datetime.now(dt.UTC)
    old, past = now - 60 * DAY, _past()
    live = "start_date = $2::date, end_date = $2::date + 5, released_at = $3, complete = $4, withdrawn_at = $5, "
    live += "withdraw_reason = CASE WHEN $5::timestamptz IS NULL THEN NULL ELSE 'agency_withdrawn' END"

    async def check(start: dt.date | None, released: dt.datetime, complete: bool, gone: dt.datetime | None) -> Any:
        await _set(admin, s, live, start, released, complete, gone)
        row = (await _same(app_pool, ops, agency))[agency]
        assert row["missing"] == await _board(app_pool, ops, "missing", agency)
        assert row["withdrawn"] == await _board(app_pool, ops, "withdrawn", agency)
        return row["missing"], row["missing_due"], row["withdrawn"]

    # A late booking is due the day it was released; otherwise 21 days before departure.
    assert await check(today + 10 * DAY, now, False, None) == (1, today, 0)
    assert await check(today + 10 * DAY, old, False, None) == (1, today - 11 * DAY, 0)
    assert await check(today, old, False, None) == (1, today - 21 * DAY, 0)
    assert await check(today + 21 * DAY, old, False, None) == (1, today, 0)
    # Day 22, under way, no date, complete.
    for start, complete in ((today + 22 * DAY, False), (today - DAY, False), (None, False), (today + 5 * DAY, True)):
        assert await check(start, old, complete, None) == (0, None, 0), (start, complete)
    # Withdrawn inside and outside the look-back, complete or not.
    for complete in (False, True):
        assert await check(today + 5 * DAY, old, complete, now - 2 * DAY) == (0, None, 1)
        assert await check(today + 5 * DAY, old, complete, now - (past + 2) * DAY) == (0, None, 0)
    # Purged.
    await _set(admin, s, live + ", purged_at = now(), purge_reason = 'retention', payload_enc = NULL, "
               "deletion_receipt = '{}'::jsonb", today + 5 * DAY, old, False, None)  # fmt: skip
    row = (await _same(app_pool, ops, agency))[agency]
    assert (row["missing"], row["withdrawn"]) == (0, 0)


async def test_two_agencies_on_different_days_each_count_on_their_own(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection
) -> None:
    east, west = await _released(app_pool), await _released(app_pool)
    ops = staff("crm-ops")
    ids = (east["tenant"], west["tenant"])
    old = dt.datetime.now(dt.UTC) - 60 * DAY
    days = {s["tenant"]: await _zone(admin, s["tenant"], z) for s, z in ((east, EAST), (west, WEST))}
    assert days[ids[0]] > days[ids[1]]

    async def both(start: dt.date) -> dict[uuid.UUID, Any]:
        for s in (east, west):
            await _set(admin, s, "start_date = $2::date, end_date = $2::date + 5, released_at = $3", start, old)
        return await _same(app_pool, ops, *ids)

    # Leaving on the western day: still to come there, already under way in the east.
    got = await both(days[ids[1]])
    assert [got[i]["missing"] for i in ids] == [0, 1]
    # Day 21 of the east is beyond the window of the west.
    got = await both(days[ids[0]] + 21 * DAY)
    assert [got[i]["missing"] for i in ids] == [1, 0]
    assert {i: got[i]["local_day"] for i in ids} == days
    # The release day is read in the agency's zone too: one instant, two due days.
    at = dt.datetime.now(dt.UTC)
    for s in (east, west):
        await _set(admin, s, "start_date = $2::date, end_date = $2::date + 5, released_at = $3", days[ids[0]] + DAY, at)
    got = await _same(app_pool, ops, *ids)
    assert got[ids[0]]["missing_due"] > got[ids[1]]["missing_due"]


async def test_extra_nights_count_the_open_requests_of_their_own_agency(app_pool: asyncpg.Pool) -> None:
    s, other = await _setup(app_pool), await _setup(app_pool)
    ops, agent = staff("crm-ops"), s["who"]["agent"][0]
    made = []
    for days in (1, 2):
        async with tenant_tx(app_pool, agent, s["tenant"]) as ctx:
            body = {**NIGHTS, "check_in": (s["start"] - days * DAY).isoformat()}
            made.append(await extra_nights.create(ctx, s["trip"], body))
    for left in (2, 1, 0):
        got = await _same(app_pool, ops, s["tenant"], other["tenant"])
        assert (got[s["tenant"]]["extra_nights"], got[other["tenant"]]["extra_nights"]) == (left, 0)
        listed = (await extra_nights.staff_board(app_pool, ops))["items"]
        assert len([i for i in listed if i["tenant_id"] == str(s["tenant"])]) == left
        if made:
            async with tenant_tx(app_pool, agent, s["tenant"]) as ctx:
                await extra_nights.close(ctx, uuid.UUID(made.pop()["request_id"]), "quoted")


async def test_grants_and_sessions_in_every_state(app_pool: asyncpg.Pool, admin: asyncpg.Connection) -> None:
    agency, owner, _t, _l = await _inquiry(app_pool, _keys())
    quiet, _o, _t2, _l2 = await _inquiry(app_pool, _keys())
    me, other = staff("crm-ops", "crm-support"), staff("crm-support")

    async def check(who: Any) -> tuple[int, int, int]:
        got = await _same(app_pool, who, agency, quiet)
        assert [got[quiet][k] for k in ("waiting", "support_sessions", "breakglass_sessions")] == [0, 0, 0]
        listed = [i for i in (await sessions.granted_agencies(app_pool, who))["items"] if i["tenant_id"] == str(agency)]
        assert got[agency]["waiting"] == len([i for i in listed if not i["started"]])
        live = [i for i in (await sessions.my_sessions(app_pool, who, agency))["sessions"] if i["end_reason"] is None]
        row = got[agency]
        assert row["support_sessions"] + row["breakglass_sessions"] == len(live)
        return row["waiting"], row["support_sessions"], row["breakglass_sessions"]

    assert await check(me) == (0, 0, 0)
    await _grant(app_pool, owner, agency)
    assert await check(me) == (1, 0, 0)
    await sessions.start_support(app_pool, me, agency, ticket_ref="SUP-1")
    await _breakglass(app_pool, me, agency)
    assert await check(me) == (0, 1, 1)
    assert await check(other) == (0, 0, 0)  # answered, and not theirs
    # A lock keeps both sessions active; what a locked agency allows is the API's rule, so the kinds come apart.
    await _agency_set(admin, agency, "status = 'locked'")
    got = (await _same(app_pool, me, agency))[agency]
    assert (got["agency_status"], got["support_sessions"], got["breakglass_sessions"]) == ("locked", 1, 1)
    await _agency_set(admin, agency, "status = 'active'")
    # The break-glass window passes, then the grant's (the support session still says active: nothing swept it).
    window = "starts_at = now() - interval '2 days', expires_at = now() - interval '1 minute'"
    sql = "UPDATE crm.support_session SET started_at = now() - interval '30 minutes', "
    sql += "expires_at = now() - interval '1 minute' WHERE kind = 'breakglass' RETURNING 1"
    assert len(await _owner_fetch(admin, agency, sql)) == 1
    assert await check(me) == (0, 1, 0)
    assert len(await _owner_fetch(admin, agency, f"UPDATE crm.support_grant SET {window} RETURNING 1")) == 1  # noqa: S608
    assert await check(me) == (0, 0, 0)
    await sessions.end_session(app_pool, me, agency, kind="support")
    assert await check(me) == (0, 0, 0)


async def test_a_locked_agency_waits_for_nobody_and_a_closing_or_trashed_one_is_left_out(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection
) -> None:
    s = await _released(app_pool)
    agency, who = s["tenant"], staff("crm-ops", "crm-support")
    await _grant(app_pool, s["who"]["owner"][0], agency)
    row = (await _same(app_pool, who, agency))[agency]
    assert (row["missing"], row["waiting"]) == (1, 1)
    await _agency_set(admin, agency, "status = 'locked'")
    row = (await _same(app_pool, who, agency))[agency]
    assert (row["agency_status"], row["missing"], row["waiting"]) == ("locked", 1, 0)
    for sets in (
        "status = 'offboarding'",
        "status = 'active', deleted_at = now(), deleted_by = 'platform:test', purge_after = now() + interval '7 days'",
    ):
        await _agency_set(admin, agency, sets)
        assert await _same(app_pool, who, agency) == {}, sets


async def test_the_e2e_identity_gets_synthetic_agencies_that_are_not_the_pilot(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection
) -> None:
    s = await _released(app_pool)
    agency = s["tenant"]
    e2e, person = staff("crm-ops", "crm-support", e2e=True), staff("crm-ops", "crm-support")
    await _set_synthetic(admin, agency, True)
    assert set(await _same(app_pool, e2e, agency)) == {agency}
    await _agency_set(admin, agency, "is_pilot = true", ENTITLEMENT_FEED_ACTOR)
    assert await _same(app_pool, e2e, agency) == {}
    await _agency_set(admin, agency, "is_pilot = false", ENTITLEMENT_FEED_ACTOR)
    assert set(await _same(app_pool, e2e, agency)) == {agency}
    await _set_synthetic(admin, agency, False)
    assert await _same(app_pool, e2e, agency) == {}
    assert set(await _same(app_pool, person, agency)) == {agency}
    # Not said = the narrow answer.
    assert await _counts(app_pool, person, agency, synthetic_only=None) == {}


async def test_each_surface_opens_only_with_its_own_statuses(app_pool: asyncpg.Pool) -> None:
    s = await _released(app_pool)
    agency, who = s["tenant"], staff("crm-ops", "crm-support")
    await _grant(app_pool, s["who"]["owner"][0], agency)
    await _breakglass(app_pool, who, agency)
    keys = ("missing", "waiting", "breakglass_sessions")
    for shut in ([], None):
        for over, want in (
            ({"ops": shut}, (0, 1, 1)),
            ({"grant": shut}, (1, 0, 1)),
            ({"session": shut}, (1, 1, 0)),
        ):
            row = (await _counts(app_pool, who, agency, **over))[agency]
            assert tuple(row[k] for k in keys) == want, over
        assert await _counts(app_pool, who, agency, ops=shut, session=shut) == {}


async def test_one_row_per_known_agency_whatever_the_list_holds(app_pool: asyncpg.Pool) -> None:
    s, other = await _released(app_pool), await _setup(app_pool)
    who = staff("crm-ops")
    ids = [s["tenant"], other["tenant"]]
    got = await _counts(app_pool, who, *ids, agencies=[*ids, None, uuid.UUID(int=1), *ids])
    assert set(got) == set(ids) and [got[i]["missing"] for i in ids] == [1, 0]
    assert await _counts(app_pool, who) == {} and await _counts(app_pool, who, agencies=None) == {}


async def test_no_tenant_setting_outlives_the_call(app_pool: asyncpg.Pool) -> None:
    s, mine = await _released(app_pool), await _setup(app_pool)
    args = _args(staff("crm-ops"), s["tenant"])
    setting = "SELECT current_setting('app.tenant_id', true)"
    visible = "SELECT array_agg(tenant_id) FROM crm.tenant"
    async with app_pool.acquire() as conn:
        # Outside a transaction block: the setting ends with the statement.
        assert len(await conn.fetch(CALL, *args)) == 1
        assert not await conn.fetchval(setting) and await conn.fetchval(visible) is None
        async with conn.transaction():
            # The caller's own agency comes back, also after an error half way (an unknown time zone).
            await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(mine["tenant"]))
            assert len(await conn.fetch(CALL, *args)) == 1
            assert await conn.fetchval(visible) == [mine["tenant"]]
            with pytest.raises(asyncpg.InvalidParameterValueError):
                async with conn.transaction():
                    await conn.fetch(CALL, *args[:-1], "Nowhere/Lotus")
            assert await conn.fetchval(visible) == [mine["tenant"]]
        assert not await conn.fetchval(setting) and await conn.fetchval(visible) is None


async def test_only_the_api_role_may_call_it_and_it_runs_as_its_caller(admin: asyncpg.Connection) -> None:
    row = await admin.fetchrow(
        "SELECT prosecdef, pg_get_userbyid(proowner) AS owner FROM pg_proc WHERE oid = $1::text::regprocedure",
        SIGNATURE,
    )
    assert tuple(row) == (False, "crm_owner")
    for role, may in (("crm_app", True), ("public", False), ("crm_ai_reader", False), ("cis_app", False)):
        assert await admin.fetchval("SELECT has_function_privilege($1, $2, 'EXECUTE')", role, SIGNATURE) is may, role
