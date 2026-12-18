"""AA-1433 end to end on PostgreSQL as crm_app (real verifier, real ``tenant_tx()``, the audit table, the role tabs
migration): the agent and the assistant start on their standard tabs (``/me`` ``tabs``); the owner sets the agent's
tabs (one ``update`` audit event naming the field ``role_tabs``), the agent's ``/me`` then lists exactly them; an agent
cannot read or change the tabs; a tab over the assistant's matrix ceiling is refused with 422; a reset stores NULL;
the assistant has AA prices while the owner's AA prices switch is on (the default) and loses it when it is off.
"""

from __future__ import annotations

from typing import Any

import asyncpg
import httpx
import pytest

from app import role_tabs
from app.main import create_app
from tests.integration.test_crm005_intake import _agency
from tests.tokens import LocalPools

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

ROLES = ("owner", "agent", "assistant")
ON, OFF = True, False  # the agency's AA prices switch (AA-1395): no settings row = on


async def _read(pool: asyncpg.Pool, tenant: Any, sql: str) -> Any:
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant))
        await conn.execute("SELECT set_config('app.actor', 'job:test', true)")
        return await conn.fetchval(sql)


async def test_the_owner_sets_the_tabs_each_role_sees(app_pool: asyncpg.Pool, migrated_app_dsn: str) -> None:
    tenant, people = await _agency(app_pool, *ROLES)
    who = {role: people[i][0] for i, role in enumerate(ROLES)}
    pools = LocalPools()
    settings = pools.settings(database_url=migrated_app_dsn)
    app = create_app(settings, verifier=pools.verifier(settings), keys=object())
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://crm.test") as client:

            def headers(role: str) -> dict[str, str]:
                token = pools.partner_web(sub=who[role].sub)
                return {"Authorization": f"Bearer {token}", "X-AA-Tenant-Id": str(tenant)}

            for role in ROLES:
                me = await client.get("/crm/v1/me", headers=headers(role))
                assert me.status_code == 200, me.text
                assert me.json()["tabs"] == role_tabs.tabs_for(role, None, ON)

            for role in ("agent", "assistant"):
                r = await client.get("/crm/v1/settings/role-tabs", headers=headers(role))
                assert (r.status_code, r.json()["detail"]) == (403, "role_forbidden")
                r = await client.put(
                    "/crm/v1/settings/role-tabs", headers=headers(role), json={"role_tabs": {"agent": ["reports"]}}
                )
                assert r.status_code == 403

            r = await client.put(
                "/crm/v1/settings/role-tabs",
                headers=headers("owner"),
                json={"role_tabs": {"assistant": ["commissions"]}},
            )
            assert (r.status_code, r.json()["detail"]) == (422, "role_tabs_forbidden")

            r = await client.put(
                "/crm/v1/settings/role-tabs",
                headers=headers("owner"),
                json={"role_tabs": {"agent": ["reports", "pipeline"]}},
            )
            assert r.status_code == 200, r.text
            assert r.json()["roles"]["agent"] == {
                "tabs": ["pipeline", "reports"],
                "standard": role_tabs.standard()["agent"],
                "allowed": list(role_tabs.CONFIGURABLE),
                "customised": True,
            }
            me = await client.get("/crm/v1/me", headers=headers("agent"))
            assert me.json()["tabs"] == ["home", "pipeline", "reports", "settings", "help"]
            me = await client.get("/crm/v1/me", headers=headers("assistant"))
            assert me.json()["tabs"] == role_tabs.tabs_for("assistant", None, ON)
            assert "aa-tariff" in me.json()["tabs"]

            r = await client.get("/crm/v1/settings/role-tabs", headers=headers("owner"))
            assert r.json()["roles"]["agent"]["tabs"] == ["pipeline", "reports"]
            stored = await _read(app_pool, tenant, "SELECT role_tabs::text FROM crm.tenant_settings")
            assert stored == '{"agent": ["pipeline", "reports"]}'

            r = await client.put(
                "/crm/v1/settings/role-tabs", headers=headers("owner"), json={"role_tabs": {"agent": None}}
            )
            assert r.status_code == 200 and r.json()["roles"]["agent"]["customised"] is False
            assert await _read(app_pool, tenant, "SELECT role_tabs IS NULL FROM crm.tenant_settings") is True

            # The owner turns AA prices for every member off: the assistant loses the tab and cannot be given it.
            r = await client.put(
                "/crm/v1/settings/aa-prices", headers=headers("owner"), json={"aa_prices_all_members": False}
            )
            assert r.status_code == 200, r.text
            me = await client.get("/crm/v1/me", headers=headers("assistant"))
            assert me.json()["tabs"] == role_tabs.tabs_for("assistant", None, OFF)
            assert "aa-tariff" not in me.json()["tabs"]
            r = await client.put(
                "/crm/v1/settings/role-tabs", headers=headers("owner"), json={"role_tabs": {"assistant": ["aa-tariff"]}}
            )
            assert (r.status_code, r.json()["detail"]) == (422, "role_tabs_forbidden")
    finally:
        await app.state.db.close()

    async with app_pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant))
        await conn.execute("SELECT set_config('app.actor', 'job:test', true)")
        rows = await conn.fetch(
            "SELECT outcome, fields AS changed FROM crm.audit_event "
            "WHERE action = 'update' AND object_kind = 'tenant_settings' ORDER BY at, event_id"
        )
    assert [(r["outcome"], list(r["changed"])) for r in rows] == [("allowed", ["role_tabs"])] * 2 + [
        ("allowed", ["aa_prices_all_members"])
    ]
