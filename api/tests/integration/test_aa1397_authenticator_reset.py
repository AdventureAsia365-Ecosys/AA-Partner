"""AA-1397 (root ADR 0006b amendment A2): the authenticator reset on PostgreSQL with the RDS role shape.

- An owner resets an active member of their own agency: the partner-pool account's authenticator is off, one
  ``allowed`` ``member_mfa_reset`` row on the member.
- **Tenant isolation**: the owner of agency A asks for a member of agency B: the member row is not found (row-level
  security of A's transaction), nothing is reset, and agency B's log is untouched.
- Never oneself: 403 ``self_reset`` with a committed ``denied`` row. An agent may not reset anyone (the matrix).
- AA support resets through ``platform_tx`` with the ticket on the row.
"""

from __future__ import annotations

import uuid

import asyncpg
import pytest

from app.errors import Forbidden, NotFound
from app.members import authenticator, recovery
from app.members.directory import MemoryDirectory
from app.members.mail import MemoryMailer
from app.permissions import Action
from app.tenancy import tenant_tx
from tests.integration.test_crm005_intake import ISS, _agency, _owner_fetch

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]


async def _rows(admin: asyncpg.Connection, tenant_id: uuid.UUID) -> list[tuple[str, str, str | None]]:
    rows = await _owner_fetch(
        admin,
        tenant_id,
        "SELECT outcome, object_id, reason FROM crm.audit_event WHERE action = 'member_mfa_reset' "
        "ORDER BY at, event_id",
    )
    return [(r["outcome"], r["object_id"], r["reason"]) for r in rows]


def _directory_with(*subs: str) -> MemoryDirectory:
    directory = MemoryDirectory(ISS)
    for n, sub in enumerate(subs):
        directory.accounts[f"person{n}@lantern.example"] = {"sub": sub, "status": "CONFIRMED"}
    return directory


async def _sub(pool: asyncpg.Pool, owner, tenant_id: uuid.UUID, member_id: uuid.UUID) -> str:  # noqa: ANN001
    async with tenant_tx(pool, owner, tenant_id, action=Action.TEAM_VIEW) as ctx:
        return await ctx.conn.fetchval("SELECT cognito_sub FROM crm.member WHERE member_id = $1", member_id)


async def test_an_owner_resets_a_member_of_their_own_agency(app_pool: asyncpg.Pool, admin: asyncpg.Connection) -> None:
    tenant_id, [(owner, _owner_id), (_, agent_id)] = await _agency(app_pool, "owner", "agent")
    sub = await _sub(app_pool, owner, tenant_id, agent_id)
    directory, mailer = _directory_with(sub), MemoryMailer()
    async with tenant_tx(app_pool, owner, tenant_id, action=Action.TEAM_MANAGE) as ctx:
        out = await authenticator.reset(ctx, directory, mailer, agent_id, by="by_owner", actor_member_id=ctx.member_id)
    assert out["authenticator"] == "reset" and directory.mfa_reset == [sub] and directory.signed_out == [sub]
    assert mailer.sent[0].kind == "authenticator_reset_notice" and "Sen Vàng Travel" in mailer.sent[0].text
    assert await _rows(admin, tenant_id) == [("allowed", str(agent_id), "by_owner")]


async def test_an_owner_never_reaches_a_member_of_another_agency(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection
) -> None:
    tenant_a, [(owner_a, _)] = await _agency(app_pool, "owner")
    tenant_b, [(owner_b, _), (_, agent_b)] = await _agency(app_pool, "owner", "agent")
    sub_b = await _sub(app_pool, owner_b, tenant_b, agent_b)
    directory = _directory_with(sub_b)
    with pytest.raises(NotFound) as exc:
        async with tenant_tx(app_pool, owner_a, tenant_a, action=Action.TEAM_MANAGE) as ctx:
            await authenticator.reset(ctx, directory, None, agent_b, by="by_owner", actor_member_id=ctx.member_id)
    assert exc.value.code == "member_not_found"
    assert directory.mfa_reset == [] and directory.signed_out == []
    assert await _rows(admin, tenant_b) == []


async def test_never_oneself_and_never_an_agent(app_pool: asyncpg.Pool, admin: asyncpg.Connection) -> None:
    tenant_id, [(owner, owner_id), (agent, agent_id), (_, other_id)] = await _agency(
        app_pool, "owner", "agent", "agent"
    )
    directory = _directory_with(await _sub(app_pool, owner, tenant_id, owner_id))
    with pytest.raises(Forbidden) as own:
        async with tenant_tx(app_pool, owner, tenant_id, action=Action.TEAM_MANAGE) as ctx:
            await authenticator.reset(ctx, directory, None, owner_id, by="by_owner", actor_member_id=ctx.member_id)
    assert own.value.code == "self_reset" and directory.mfa_reset == []
    assert await _rows(admin, tenant_id) == [("denied", str(owner_id), "self_reset")]
    with pytest.raises(Forbidden) as role:
        async with tenant_tx(app_pool, agent, tenant_id, action=Action.TEAM_MANAGE) as ctx:
            await authenticator.reset(ctx, directory, None, other_id, by="by_owner", actor_member_id=agent_id)
    assert role.value.code == "role_forbidden" and directory.mfa_reset == []


async def test_aa_support_resets_with_the_ticket(app_pool: asyncpg.Pool, admin: asyncpg.Connection) -> None:
    tenant_id, [(owner, owner_id)] = await _agency(app_pool, "owner")
    sub = await _sub(app_pool, owner, tenant_id, owner_id)
    directory = _directory_with(sub)
    out = await recovery.reset_member_authenticator(
        app_pool,
        tenant_id,
        owner_id,
        staff_sub="staff-1",
        directory=directory,
        mailer=MemoryMailer(),
        ticket_ref="SUP-7",
    )
    assert out["authenticator"] == "reset" and directory.mfa_reset == [sub]
    rows = await _owner_fetch(
        admin,
        tenant_id,
        "SELECT actor_kind, reason, object_ids FROM crm.audit_event WHERE action = 'member_mfa_reset'",
    )
    assert [(r["actor_kind"], r["reason"]) for r in rows] == [("aa_ops", "by_aa_support")]
    assert "ticket:SUP-7" in list(rows[0]["object_ids"])
