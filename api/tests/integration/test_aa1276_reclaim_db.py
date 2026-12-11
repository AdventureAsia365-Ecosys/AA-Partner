"""AA-1276 (review): one person, several live invitations, no sign-in yet. A claim of a never-signed-in address makes
the account again (a new sub, nothing mailed) only when nothing else needs it; when another live invitation (a second
agency's, or a Content studio invitation) is already bound to the account's sub, the claim keeps the account and its
sub (RESEND), so every invitation can be accepted after one sign-in. Real database (row security, the clean-up's
per-agency reads); the partner pool is a MemoryDirectory. Invented names only."""

from __future__ import annotations

import uuid

import asyncpg
import pytest

from app.auth.route_guard import Caller
from app.members import invitations, studio, team
from app.members.directory import MemoryDirectory
from app.members.mail import MemoryMailer
from app.permissions import Action
from app.tenancy import tenant_tx
from app.vault import Vault
from tests.integration.test_crm005_intake import ISS, _agency, _keys
from tests.integration.test_studio_invitations_db import cis

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

ORIGIN = "https://partner.example.test"


def _caller(sub: str) -> Caller:
    return Caller("agency", "partner", "partner-web", ISS, sub, ())


async def _crm_invite(pool: asyncpg.Pool, keys, email: str) -> str:  # noqa: ANN001
    tenant_id, [(owner, _)] = await _agency(pool, "owner")
    mailer = MemoryMailer()
    async with tenant_tx(pool, owner, tenant_id, action=Action.TEAM_MANAGE) as ctx:
        await team.invite(ctx, Vault(keys, ctx), mailer, email=email, role="agent", web_origin=ORIGIN, ttl_hours=168)
    return mailer.sent[0].text.split("/join?t=")[1].split()[0]


async def _studio_invite(pool: asyncpg.Pool, email: str) -> str:
    mailer = MemoryMailer()
    await studio.issue(
        pool,
        cis_tenant_id=uuid.uuid4(),
        cis_invitation_id=uuid.uuid4(),
        email=email,
        locale="en",
        staff_sub="staff-1",
        mailer=mailer,
        web_origin=ORIGIN,
        ttl_hours=72,
    )
    return mailer.sent[-1].text.split("/join?t=")[1].split()[0]


async def test_two_agencies_invite_one_person_who_opens_both_before_signing_in(app_pool: asyncpg.Pool) -> None:
    keys, directory = _keys(), MemoryDirectory(ISS)
    email = "tam.guide@lotus-coast.example"
    first_token = await _crm_invite(app_pool, keys, email)
    second_token = await _crm_invite(app_pool, keys, email)
    first = await invitations.claim(app_pool, keys, directory, first_token)
    sub = directory.accounts[email]["sub"]
    second = await invitations.claim(app_pool, keys, directory, second_token)
    assert (first.state, second.state) == ("created", "created")
    # The first agency's claimed invitation still needs the account: kept, sub and all, a new temporary password.
    assert directory.accounts[email]["sub"] == sub and directory.resent == [sub] and directory.reissued == []
    assert second.temporary_password == directory.accounts[email]["password"] != first.temporary_password
    # One sign-in (the account of both claims) accepts both.
    assert (await invitations.accept(app_pool, _caller(sub), first_token))["member_role"] == "agent"
    assert (await invitations.accept(app_pool, _caller(sub), second_token))["member_role"] == "agent"


async def test_a_crm_and_a_studio_invitation_opened_before_signing_in(app_pool: asyncpg.Pool) -> None:
    """The reviewer's case: AA sends an agency owner a CRM invitation and a Content studio invitation; both links are
    opened before the first sign-in, in either order. Both stay acceptable with the one account."""
    keys = _keys()
    for crm_first, email in ((True, "lan.owner@saffron-bay.example"), (False, "minh.owner@jade-river.example")):
        directory = MemoryDirectory(ISS)
        crm_token = await _crm_invite(app_pool, keys, email)
        studio_token = await _studio_invite(app_pool, email)
        if crm_first:
            await invitations.claim(app_pool, keys, directory, crm_token)
        else:
            await studio.claim(app_pool, directory, studio_token)
        sub = directory.accounts[email]["sub"]
        if crm_first:
            await studio.claim(app_pool, directory, studio_token)
        else:
            await invitations.claim(app_pool, keys, directory, crm_token)
        assert directory.accounts[email]["sub"] == sub and directory.resent == [sub] and directory.reissued == []
        assert (await invitations.accept(app_pool, _caller(sub), crm_token))["member_role"] == "agent"
        accepted = await studio.accept(app_pool, _caller(sub), studio_token, cis(503))
        assert accepted["status"] == "accepted"


async def test_a_replaced_invitation_still_makes_the_account_again(app_pool: asyncpg.Pool) -> None:
    """The usual case is unchanged: the earlier invitation ended (here: expired), nothing else needs the account, so a
    new invitation makes it again with a new sub and Cognito mails nothing; the old sub is never bound to a live row."""
    keys, directory = _keys(), MemoryDirectory(ISS)
    email = "hoa.agent@pine-hill.example"
    studio_token = await _studio_invite(app_pool, email)
    await studio.claim(app_pool, directory, studio_token)
    old_sub = directory.accounts[email]["sub"]
    async with app_pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.actor', 'platform:staff-1', true)")
        await conn.execute(
            "UPDATE crm.studio_invitation SET status = 'revoked' WHERE cognito_iss = $1 AND cognito_sub = $2",
            ISS,
            old_sub,
        )
    crm_token = await _crm_invite(app_pool, keys, email)
    await invitations.claim(app_pool, keys, directory, crm_token)
    new_sub = directory.accounts[email]["sub"]
    assert new_sub != old_sub and directory.reissued == [old_sub] and directory.resent == []
    # The deleted account's only invitation was a studio one (no agency): nothing to record in an agency; the claim's
    # own event in the new invitation's agency names the delete.
    assert (await invitations.accept(app_pool, _caller(new_sub), crm_token))["member_role"] == "agent"
