"""AA-1441 on PostgreSQL 15 with the RDS role shape: a member who leaves the agency stops sending mail.

- An owner removes an agent who connected their own mailbox and has a client mail queued: the mailbox is
  ``disconnected``, the agent's mail credential (the stored tokens) is deleted, the owner's access log shows
  ``mailbox_disconnect``, and the queued mail is never handed to the provider (``failed`` / ``member_inactive``).
- AA support deactivating a member disconnects their mailbox the same way.
- The sender refuses a member mailbox whose member is not active even when no path disconnected it (defence in depth),
  and the agency mailbox keeps sending.
"""

from __future__ import annotations

import uuid
from typing import Any

import asyncpg
import pytest

from app.dispatch.worker import build_handler as build_dispatch
from app.jobs.queue import Job
from app.mail import conversations, mailbox
from app.mail.sender import MailSender
from app.mail.state import MailRuntime
from app.members import recovery, team
from app.permissions import Action
from app.tenancy import tenant_tx
from app.vault import Vault
from tests.integration.test_crm005_intake import _keys
from tests.integration.test_crm010_lifecycle import _inquiry
from tests.unit.mail_fakes import FakeProvider

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

AGENT_ADDRESS = "lan.agent@riverlantern.example"
AGENCY_ADDRESS = "hello@riverlantern.example"


async def _scalar(pool: asyncpg.Pool, tenant_id: uuid.UUID, sql: str, *args: Any) -> Any:
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant_id))
        return await conn.fetchval(sql, *args)


async def _setup(pool: asyncpg.Pool) -> dict[str, Any]:
    """An agency with an owner and an agent; the agent connected their own Gmail; the trip is the agent's."""
    keys = _keys()
    d = await _inquiry(pool, keys, "owner", "agent")
    d["keys"] = keys
    d["agent"], d["agent_id"] = d["people"][1]
    async with tenant_tx(pool, d["agent"], d["tenant"], action=Action.OWN_MAILBOX_CONNECT) as ctx:
        connected = await mailbox.connect(
            ctx,
            Vault(keys, ctx),
            scope="own",
            provider="google",
            secret={"refresh_token": "rt", "address": AGENT_ADDRESS},
        )
    d["agent_box"] = uuid.UUID(connected["channel_account_id"])
    async with tenant_tx(pool, d["owner"], d["tenant"], action=Action.REASSIGN) as ctx:
        await team.reassign(ctx, d["owner_id"], d["agent_id"], None)
    return d


async def _queue(pool: asyncpg.Pool, d: dict[str, Any], caller: Any) -> tuple[uuid.UUID, Job]:
    message_id = uuid.uuid4()
    async with tenant_tx(pool, caller, d["tenant"], action=Action.MESSAGE_SEND) as ctx:
        sent = await conversations.send(
            ctx,
            Vault(d["keys"], ctx),
            message_id,
            conversation_id=None,
            trip_id=d["trip"],
            subject="Your river plan",
            body="Dear guest, here is the plan.",
        )
    job = Job("j", "crm_dispatch", {"tenant_id": str(d["tenant"]), "dispatch_id": sent["dispatch_id"]}, 1, 5)
    return message_id, job


async def _agent_credentials(pool: asyncpg.Pool, d: dict[str, Any]) -> int:
    sql = "SELECT count(*) FROM crm.integration_credential WHERE member_id = $1"
    return int(await _scalar(pool, d["tenant"], sql, d["agent_id"]))


async def test_removed_member_mailbox_is_disconnected_and_sends_nothing(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection
) -> None:
    d = await _setup(app_pool)
    provider = FakeProvider()
    runtime = MailRuntime(keys=d["keys"], providers={"gmail": provider})
    message_id, job = await _queue(app_pool, d, d["agent"])
    box = await _scalar(
        app_pool, d["tenant"], "SELECT channel_account_id FROM crm.message WHERE message_id = $1", message_id
    )
    assert box == d["agent_box"] and await _agent_credentials(app_pool, d) == 1

    async with tenant_tx(app_pool, d["owner"], d["tenant"], action=Action.TEAM_MANAGE) as ctx:
        out = await team.remove_member(ctx, None, d["agent_id"])
    assert out["status"] == "disabled" and out["mailbox_disconnected"] is True

    # Tokens revoked on our side: the credential row is gone; the mailbox row stays as history, disconnected.
    assert await _agent_credentials(app_pool, d) == 0
    status, credential = await _scalar(
        app_pool,
        d["tenant"],
        "SELECT ARRAY[status, coalesce(credential_id::text, '')] FROM crm.channel_account"
        " WHERE channel_account_id = $1",
        d["agent_box"],
    )
    assert (status, credential) == ("disconnected", "")

    # The queued mail is refused, never held for a reconnect that cannot come, and never sent another way.
    assert (await build_dispatch(MailSender(runtime))(app_pool, job))["reason_code"] == "send_failed"
    assert provider.sent == []
    row = await _scalar(
        app_pool, d["tenant"], "SELECT ARRAY[status, failure_code] FROM crm.message WHERE message_id = $1", message_id
    )
    assert row == ["failed", "member_inactive"]

    # The owner's access log shows the disconnect (crm_owner reads crm.audit_event, as the audit route does).
    async with admin.transaction():
        await admin.execute("SELECT set_config('app.tenant_id', $1, true)", str(d["tenant"]))
        events = await admin.fetch(
            "SELECT object_kind, object_id, reason FROM crm.audit_event WHERE action = 'mailbox_disconnect'"
        )
    assert [(e["object_kind"], e["object_id"], e["reason"]) for e in events] == [
        ("channel_account", str(d["agent_box"]), "member_removed")
    ]

    # Removing again is a no-op for the mailbox: nothing left to disconnect.
    async with tenant_tx(app_pool, d["owner"], d["tenant"], action=Action.TEAM_MANAGE) as ctx:
        assert (await team.remove_member(ctx, None, d["agent_id"]))["mailbox_disconnected"] is False


async def test_support_deactivation_disconnects_the_mailbox(app_pool: asyncpg.Pool) -> None:
    d = await _setup(app_pool)
    await recovery.deactivate_member(app_pool, d["tenant"], d["agent_id"], staff_sub="staff-1", directory=None)
    assert await _agent_credentials(app_pool, d) == 0
    status = await _scalar(
        app_pool, d["tenant"], "SELECT status FROM crm.channel_account WHERE channel_account_id = $1", d["agent_box"]
    )
    assert status == "disconnected"


async def test_sender_refuses_an_inactive_member_mailbox_without_the_disconnect(app_pool: asyncpg.Pool) -> None:
    """A member disabled by a path that did not disconnect: the still-connected mailbox sends nothing; the agency
    mailbox is unaffected."""
    d = await _setup(app_pool)
    provider = FakeProvider()
    runtime = MailRuntime(keys=d["keys"], providers={"gmail": provider})
    message_id, job = await _queue(app_pool, d, d["agent"])
    async with tenant_tx(app_pool, d["owner"], d["tenant"], action=Action.TEAM_MANAGE) as ctx:
        await ctx.conn.execute(team.DISABLE_SQL, d["agent_id"])
    status = await _scalar(
        app_pool, d["tenant"], "SELECT status FROM crm.channel_account WHERE channel_account_id = $1", d["agent_box"]
    )
    assert status == "connected" and await _agent_credentials(app_pool, d) == 1
    assert (await build_dispatch(MailSender(runtime))(app_pool, job))["reason_code"] == "send_failed"
    assert provider.sent == []
    failure = await _scalar(
        app_pool, d["tenant"], "SELECT failure_code FROM crm.message WHERE message_id = $1", message_id
    )
    assert failure == "member_inactive"

    # The agency mailbox (no member) still sends the owner's mail.
    async with tenant_tx(app_pool, d["owner"], d["tenant"], action=Action.INTEGRATIONS_MANAGE) as ctx:
        await mailbox.connect(
            ctx,
            Vault(d["keys"], ctx),
            scope="agency",
            provider="google",
            secret={"refresh_token": "rt-a", "address": AGENCY_ADDRESS},
        )
    _, agency_job = await _queue(app_pool, d, d["owner"])
    assert (await build_dispatch(MailSender(runtime))(app_pool, agency_job))["status"] == "sent"
    assert len(provider.sent) == 1
