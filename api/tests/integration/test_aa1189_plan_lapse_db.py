"""AA-1189 D6 on PostgreSQL with the RDS role shape, through the real entitlement pull (CIS is the fake transport of
test_crm043_entitlement_feed) and the real tenant_tx():

- a live CRM plan: no lapse, every route open;
- an agency that never had a live crm plan (first projection free) never lapses;
- CIS cancels a live crm subscription: the projection writes plan free and crm_lapsed_at; in the grace period
  tenant_tx() passes and the lapse reads grace; a second run keeps the first end date;
- past the grace period (the end moved back, as a platform writer): tenant_tx() refuses 403 crm_not_entitled and the
  denied audit event is committed; a lapsed_ok route still passes and sees the lapse (ended);
- the renewal (CIS live again) clears the lapse and the CRM opens again.
Invented agencies only."""

from __future__ import annotations

import asyncpg
import pytest

from app import plan_lapse
from app.errors import Forbidden
from app.permissions import Action
from app.tenancy import tenant_tx
from tests.integration.test_crm005_intake import _agency
from tests.integration.test_crm043_entitlement_feed import JOB, Cis, _job, cis  # noqa: F401 — the fixture

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]


def _cancel(fake: Cis, tenant) -> None:  # noqa: ANN001
    fake.account(tenant, ents={"content.rewrite": None})
    for sub in fake.accounts[str(tenant)]["subscriptions"]:
        if sub["product"] == "crm":
            sub["status"] = "canceled"


async def _lapse_row(pool: asyncpg.Pool, owner, tenant):  # noqa: ANN001, ANN202
    async with tenant_tx(pool, owner, tenant, lapsed_ok=True) as ctx:
        return await ctx.conn.fetchrow(
            "SELECT plan, crm_lapsed_at FROM crm.tenant_entitlement WHERE deleted_at IS NULL"
        )


async def _move_end_back(pool: asyncpg.Pool, tenant, days: int) -> None:  # noqa: ANN001
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant))
        await conn.execute("SELECT set_config('app.actor', 'platform:test', true)")  # crm-008: a platform writer
        await conn.execute("UPDATE crm.tenant_entitlement SET crm_lapsed_at = now() - make_interval(days => $1)", days)


async def test_the_plan_end_grace_refusal_and_renewal(app_pool: asyncpg.Pool, cis: Cis) -> None:  # noqa: F811
    tenant, people = await _agency(app_pool)
    owner = people[0][0]
    cis.account(tenant)  # crm.core live
    await _job(cis)(app_pool, JOB)
    async with tenant_tx(app_pool, owner, tenant, action=Action.TRIP_EDIT) as ctx:
        lapse = await plan_lapse.read(ctx.conn, ctx.tenant_id)
        assert lapse is None

    _cancel(cis, tenant)
    await _job(cis)(app_pool, JOB)
    row = await _lapse_row(app_pool, owner, tenant)
    assert row["plan"] == "free" and row["crm_lapsed_at"] is not None
    first_end = row["crm_lapsed_at"]
    async with tenant_tx(app_pool, owner, tenant, action=Action.TRIP_EDIT) as ctx:
        lapse = await plan_lapse.read(ctx.conn, ctx.tenant_id)
        assert lapse is not None and lapse.state == "grace"
    cis.account(tenant, ents={"content.rewrite": None})  # another event, still cancelled
    _cancel(cis, tenant)
    await _job(cis)(app_pool, JOB)
    assert (await _lapse_row(app_pool, owner, tenant))["crm_lapsed_at"] == first_end  # the first end date stays

    await _move_end_back(app_pool, tenant, 30)
    with pytest.raises(Forbidden) as info:
        async with tenant_tx(app_pool, owner, tenant, action=Action.TRIP_EDIT):
            raise AssertionError("the route's work must not run")
    assert info.value.code == "crm_not_entitled"
    async with app_pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant))
        denied = await conn.fetchval(
            "SELECT count(*) FROM crm.audit_event WHERE outcome = 'denied' AND reason = 'crm_not_entitled'"
        )
    assert denied == 1
    async with tenant_tx(app_pool, owner, tenant, action=Action.SESSION_VIEW, lapsed_ok=True) as ctx:
        lapse = await plan_lapse.read(ctx.conn, ctx.tenant_id)
        assert lapse.state == "ended"

    cis.account(tenant)  # renewed: crm.core live again
    await _job(cis)(app_pool, JOB)
    row = await _lapse_row(app_pool, owner, tenant)
    assert row["plan"] == "core" and row["crm_lapsed_at"] is None
    async with tenant_tx(app_pool, owner, tenant, action=Action.TRIP_EDIT) as ctx:
        lapse = await plan_lapse.read(ctx.conn, ctx.tenant_id)
        assert lapse is None


async def test_an_agency_that_never_had_a_live_plan_never_lapses(app_pool: asyncpg.Pool, cis: Cis) -> None:  # noqa: F811
    """A tenant CIS holds with no crm subscription (an E2E / rehearsal agency): its first projection is free, with no
    lapse, and a second projection keeps it so; the CRM stays open."""
    tenant, people = await _agency(app_pool)
    owner = people[0][0]
    cis.account(tenant, plan=None, ents={"content.rewrite": None})
    await _job(cis)(app_pool, JOB)
    row = await _lapse_row(app_pool, owner, tenant)
    assert row["plan"] == "free" and row["crm_lapsed_at"] is None
    cis.account(tenant, plan=None, ents={"content.rewrite": None})
    await _job(cis)(app_pool, JOB)
    assert (await _lapse_row(app_pool, owner, tenant))["crm_lapsed_at"] is None
    async with tenant_tx(app_pool, owner, tenant, action=Action.TRIP_EDIT) as ctx:
        assert await plan_lapse.read(ctx.conn, ctx.tenant_id) is None
