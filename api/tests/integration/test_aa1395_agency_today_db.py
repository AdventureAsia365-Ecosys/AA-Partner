"""AA-1395 end to end on PostgreSQL as crm_app (real verifier, real ``tenant_tx()``, the audit table, crm-105):

- the owner's "AA prices for every member" switch (``crm.tenant_settings.aa_prices_all_members``): on by default; the
  owner turns it off (one ``update`` audit event naming the field); the assistant is then refused AA prices (403
  ``aa_prices_off``, a ``denied`` audit event that survives the rollback, Booking never asked) and ``/me`` hides them;
  the agent still reads; an agent cannot change the switch; on again, the assistant reads;
- ``GET /crm/v1/today`` on real rows: each role's strip, the caller's own overdue task and a TripPlanner lead nobody
  took yet, counts only.
"""

from __future__ import annotations

import datetime as dt
from typing import Any

import asyncpg
import httpx
import pytest

from app.main import create_app
from tests.aa_fakes import FakeBooking, booking_client
from tests.integration.test_crm005_intake import _agency
from tests.tokens import LocalPools

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

ROLES = ("owner", "agent", "assistant")


async def _seed(pool: asyncpg.Pool, tenant: Any, sql: str, *args: Any) -> Any:
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant))
        await conn.execute("SELECT set_config('app.actor', 'seed:test', true)")
        return await conn.fetchval(sql, *args)


async def _events(pool: asyncpg.Pool, tenant: Any) -> list[tuple[str, str, str | None]]:
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant))
        await conn.execute("SELECT set_config('app.actor', 'job:test', true)")
        rows = await conn.fetch(
            "SELECT action AS action_code, outcome, reason AS reason_code FROM crm.audit_event "
            "WHERE action IN ('aa_tariff_view', 'update') ORDER BY at, event_id"
        )
    return [(r["action_code"], r["outcome"], r["reason_code"]) for r in rows]


async def test_the_owner_switch_decides_whether_the_assistant_reads_aa_prices(
    app_pool: asyncpg.Pool, migrated_app_dsn: str
) -> None:
    tenant, people = await _agency(app_pool, *ROLES)
    who = {role: people[i][0] for i, role in enumerate(ROLES)}
    fake = FakeBooking()
    pools = LocalPools()
    settings = pools.settings(database_url=migrated_app_dsn)
    app = create_app(settings, verifier=pools.verifier(settings), keys=object(), booking_client=booking_client(fake))
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://crm.test") as client:

            def headers(role: str) -> dict[str, str]:
                token = pools.partner_web(sub=who[role].sub)
                return {"Authorization": f"Bearer {token}", "X-AA-Tenant-Id": str(tenant)}

            r = await client.get("/crm/v1/settings/aa-prices", headers=headers("owner"))
            assert (r.status_code, r.json()) == (200, {"aa_prices_all_members": True})  # the default: on
            r = await client.get("/crm/v1/settings/aa-prices", headers=headers("agent"))
            assert (r.status_code, r.json()["detail"]) == (403, "role_forbidden")
            r = await client.put(
                "/crm/v1/settings/aa-prices", headers=headers("agent"), json={"aa_prices_all_members": False}
            )
            assert r.status_code == 403

            r = await client.put(
                "/crm/v1/settings/aa-prices", headers=headers("owner"), json={"aa_prices_all_members": False}
            )
            assert (r.status_code, r.json()) == (200, {"aa_prices_all_members": False})
            r = await client.get("/crm/v1/aa/tariff", headers=headers("assistant"))
            assert (r.status_code, r.json()["detail"]) == (403, "aa_prices_off")
            assert fake.calls["GET tariff"] == 0
            me = await client.get("/crm/v1/me", headers=headers("assistant"))
            assert me.json()["permissions"] == {"aa_tariff_view": False, "aa_tariff_download": False}
            r = await client.get("/crm/v1/aa/tariff", headers=headers("agent"))
            assert r.status_code == 200 and "b2b_price" in r.json()["items"][0]  # the matrix, not the switch

            r = await client.put(
                "/crm/v1/settings/aa-prices", headers=headers("owner"), json={"aa_prices_all_members": True}
            )
            assert r.status_code == 200
            r = await client.get("/crm/v1/aa/tariff", headers=headers("assistant"))
            assert r.status_code == 200, r.text
            first = r.json()["items"][0]
            assert "agency_price_per_person" in first and not [k for k in first if k.startswith("b2b_")]
    finally:
        await app.state.db.close()

    # The agent's two refusals are team_manage denials (tenant_tx's matrix check), not listed here.
    events = await _events(app_pool, tenant)
    assert events == [
        ("update", "allowed", None),
        ("aa_tariff_view", "denied", "aa_prices_off"),
        ("aa_tariff_view", "allowed", "format_json"),
        ("update", "allowed", None),
        ("aa_tariff_view", "allowed", "all_members"),
    ]
    stored = await _seed(app_pool, tenant, "SELECT aa_prices_all_members FROM crm.tenant_settings")
    assert stored is True


async def test_today_counts_real_rows_for_each_role(app_pool: asyncpg.Pool, migrated_app_dsn: str) -> None:
    tenant, people = await _agency(app_pool, *ROLES)
    who = {role: people[i][0] for i, role in enumerate(ROLES)}
    agent_id = people[1][1]
    trip = await _seed(app_pool, tenant, "INSERT INTO crm.trip (title) VALUES ('Fern ridge walk') RETURNING trip_id")
    await _seed(
        app_pool,
        tenant,
        "INSERT INTO crm.task (trip_id, kind, assignee_member_id, due_at) VALUES ($1, 'call_back', $2, $3) "
        "RETURNING task_id",
        trip,
        agent_id,
        dt.datetime.now(dt.UTC) - dt.timedelta(days=1),
    )
    await _seed(
        app_pool,
        tenant,
        "INSERT INTO crm.trip (title, lead_source) VALUES ('Lagoon days', 'tripplanner') RETURNING trip_id",
    )
    pools = LocalPools()
    settings = pools.settings(database_url=migrated_app_dsn)
    app = create_app(settings, verifier=pools.verifier(settings), keys=object())
    out: dict[str, dict[str, Any]] = {}
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://crm.test") as client:
            for role in ROLES:
                token = pools.partner_web(sub=who[role].sub)
                r = await client.get(
                    "/crm/v1/today", headers={"Authorization": f"Bearer {token}", "X-AA-Tenant-Id": str(tenant)}
                )
                assert r.status_code == 200, (role, r.text)
                out[role] = {row["id"]: row for row in r.json()["rows"]}
                assert r.json()["strip"] == {"owner": "owner", "agent": "consultant", "assistant": "reader"}[role]
                assert r.json()["timezone"], role  # AA-1459: every role reads the agency zone (RLS lets it)
    finally:
        await app.state.db.close()

    assert out["agent"]["tasks_overdue"]["count"] == 1  # the agent's own task
    assert out["owner"]["tasks_overdue"]["count"] == 0 and out["assistant"]["tasks_overdue"]["count"] == 0
    assert out["owner"]["planner_leads"]["count"] == 1 and out["agent"]["planner_leads"]["count"] == 1
    assert "planner_leads" not in out["assistant"]
    assert {k for k in out["owner"] if k.startswith(("approvals.", "aa.", "money."))} == {
        "approvals.discount",
        "approvals.refund",
        "aa.holds",
        "aa.final_price",
        "money.overdue",
        "money.aa_invoices",
    }
    assert all(row["count"] == 0 for k, row in out["owner"].items() if k.startswith(("approvals.", "aa.", "money.")))
