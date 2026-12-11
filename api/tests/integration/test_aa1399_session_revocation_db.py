"""AA-1399 on PostgreSQL with the RDS role shape (needs crm-102).

- An owner resets a member's authenticator: ``crm.session_revocation`` holds the person (actor ``member:<owner>``), the
  access log has ``member_mfa_reset`` and ``member_sessions_end``; from then on ``tenant_tx()`` and the memberships
  lookup refuse a token signed in before the reset (401 ``session_revoked``) and accept one signed in after it.
- **Every agency**: the same person's token is refused in a second agency too (the revocation is per person).
- AA support resets a member the agency removed (``disabled``): allowed, revocation by ``platform:<staff sub>``.
- S311: after the reset a fresh token WITHOUT a Cognito session id (``sid``) is refused too (fail closed when the
  partner pool's session tracking is off: a silent managed-login answer carries a fresh ``auth_time``).
"""

from __future__ import annotations

import dataclasses
import time
import uuid

import asyncpg
import pytest

from app.auth.route_guard import Caller
from app.errors import Unauthorized
from app.members import authenticator, recovery
from app.members.directory import MemoryDirectory
from app.members.mail import MemoryMailer
from app.permissions import Action
from app.tenancy import caller_memberships, tenant_tx
from tests.integration.test_crm005_intake import ISS, _agency, _owner_fetch

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]


SID = "tkn0000000000000000000000001"  # an invented Cognito token session id


def _at(caller: Caller, auth_time: int | None, session_id: str | None = SID) -> Caller:
    return dataclasses.replace(caller, auth_time=auth_time, session_id=session_id)


async def _sub(pool: asyncpg.Pool, owner: Caller, tenant_id: uuid.UUID, member_id: uuid.UUID) -> str:
    async with tenant_tx(pool, owner, tenant_id, action=Action.TEAM_VIEW) as ctx:
        return await ctx.conn.fetchval("SELECT cognito_sub AS sub FROM crm.member WHERE member_id = $1", member_id)


async def _join(pool: asyncpg.Pool, sub: str, role: str = "agent") -> uuid.UUID:
    """A second agency where the same person (same sub) is an active member."""
    tenant_id = uuid.uuid4()
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant_id))
        await conn.execute("SELECT set_config('app.actor', 'seed:test', true)")
        await conn.execute(
            "INSERT INTO crm.tenant (tenant_id, display_name) VALUES ($1, 'Lantern Bay Tours')", tenant_id
        )
        member_id = await conn.fetchval(
            "INSERT INTO crm.member (cognito_iss, cognito_sub, role, status) VALUES ($1, $2, $3, 'invited') "
            "RETURNING member_id",
            ISS,
            sub,
            role,
        )
        await conn.execute("UPDATE crm.member SET status = 'active' WHERE member_id = $1", member_id)
    return tenant_id


async def _revocation(pool: asyncpg.Pool, sub: str) -> tuple[str, str] | None:
    async with pool.acquire() as conn:
        row = await conn.fetchrow(
            "SELECT reason AS why, created_by AS actor FROM crm.session_revocation "
            "WHERE cognito_iss = $1 AND cognito_sub = $2",
            ISS,
            sub,
        )
    return (row["why"], row["actor"]) if row else None


async def test_a_reset_ends_every_session_of_the_person(app_pool: asyncpg.Pool, admin: asyncpg.Connection) -> None:
    tenant_id, [(owner, owner_id), (agent, agent_id)] = await _agency(app_pool, "owner", "agent")
    sub = await _sub(app_pool, owner, tenant_id, agent_id)
    other_tenant = await _join(app_pool, sub)
    before = int(time.time()) - 600
    # Before the reset a token without auth_time (and an old one) works as it always did.
    async with tenant_tx(app_pool, _at(agent, before), tenant_id) as ctx:
        assert ctx.member_id == agent_id
    directory = MemoryDirectory(ISS)
    directory.accounts["person@lantern.example"] = {"sub": sub, "status": "CONFIRMED"}
    async with tenant_tx(app_pool, owner, tenant_id, action=Action.TEAM_MANAGE) as ctx:
        out = await authenticator.reset(
            ctx, directory, MemoryMailer(), agent_id, by="by_owner", actor_member_id=owner_id
        )
    assert out["signed_out"] is True and directory.signed_out == [sub]
    assert await _revocation(app_pool, sub) == ("authenticator_reset", f"member:{owner_id}")
    rows = await _owner_fetch(
        admin,
        tenant_id,
        "SELECT action, reason FROM crm.audit_event WHERE object_id = $1 AND action LIKE 'member_%' "
        "ORDER BY at, event_id",
        str(agent_id),
    )
    assert [(r["action"], r["reason"]) for r in rows] == [
        ("member_mfa_reset", "by_owner"),
        ("member_sessions_end", "signed_out_everywhere"),
    ]
    # After it: refused in both agencies and in the memberships lookup; a sign-in after the reset works.
    for tid in (tenant_id, other_tenant):
        for stale in (_at(agent, before), _at(agent, None)):
            with pytest.raises(Unauthorized) as exc:
                async with tenant_tx(app_pool, stale, tid):
                    pytest.fail("a stale token must not reach the agency")
            assert exc.value.code == "session_revoked"
    with pytest.raises(Unauthorized):
        await caller_memberships(app_pool, _at(agent, before))
    fresh = _at(agent, int(time.time()) + 2)
    for untracked in (_at(agent, int(time.time()) + 2, None),):  # S311: fresh auth_time, no sid
        with pytest.raises(Unauthorized):
            async with tenant_tx(app_pool, untracked, tenant_id):
                pytest.fail("a token without a session id must not reach the agency after a revocation")
        with pytest.raises(Unauthorized):
            await caller_memberships(app_pool, untracked)
    async with tenant_tx(app_pool, fresh, other_tenant) as ctx:
        assert ctx.member_role == "agent"
    assert {m.tenant_id for m in await caller_memberships(app_pool, fresh)} == {tenant_id, other_tenant}
    # The owner (another person) is untouched.
    async with tenant_tx(app_pool, _at(owner, before), tenant_id) as ctx:
        assert ctx.member_id == owner_id


async def test_aa_support_resets_a_removed_member(app_pool: asyncpg.Pool) -> None:
    tenant_id, [(owner, _owner_id), (_, agent_id)] = await _agency(app_pool, "owner", "agent")
    sub = await _sub(app_pool, owner, tenant_id, agent_id)
    directory = MemoryDirectory(ISS)
    directory.accounts["removed@lantern.example"] = {"sub": sub, "status": "CONFIRMED"}
    await recovery.deactivate_member(app_pool, tenant_id, agent_id, staff_sub="staff-1", directory=directory)
    out = await recovery.reset_member_authenticator(
        app_pool,
        tenant_id,
        agent_id,
        staff_sub="staff-1",
        directory=directory,
        mailer=None,
        ticket_ref="SUP-9",
    )
    assert out["authenticator"] == "reset" and directory.mfa_reset == [sub]
    assert await _revocation(app_pool, sub) == ("authenticator_reset", "platform:staff-1")
