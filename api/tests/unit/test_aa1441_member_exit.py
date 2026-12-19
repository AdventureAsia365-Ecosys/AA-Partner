"""AA-1441: a member who leaves the agency loses their own mailbox (``app.mail.member_exit``), called by the owner's
removal; the sender side is in ``test_mail_send.py``, the database side in
``tests/integration/test_aa1441_member_mailbox_db.py``."""

from __future__ import annotations

import uuid
from typing import Any

import pytest

from app.mail import mailbox, member_exit
from app.members import team
from tests.tokens import PARTNER_ISSUER
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import OTHER_MEMBER, tenant_ctx


def _member(status: str = "active") -> dict[str, Any]:
    return {
        "member_id": OTHER_MEMBER,
        "role": "agent",
        "status": status,
        "cognito_iss": PARTNER_ISSUER,
        "cognito_sub": "s-1",
    }


def test_mail_providers_have_one_source() -> None:
    assert mailbox.MAIL_PROVIDERS is member_exit.MAIL_PROVIDERS == ("google", "microsoft", "smtp")


@pytest.mark.asyncio
async def test_credentials_without_a_mailbox_are_still_deleted_and_audited() -> None:
    cred = uuid.UUID(int=0x1443)
    conn = ScriptedConn().on("WHERE member_id = $1 AND provider", [{"integration_credential_id": cred}])
    ctx = tenant_ctx(conn)
    assert await member_exit.disconnect_member(ctx, OTHER_MEMBER, reason="member_deactivated") is True
    assert conn.sql("SET status = 'disconnected'") == []
    (event,) = ctx.audit_events
    assert (event.action, event.object_id, event.reason) == ("mailbox_disconnect", None, "member_deactivated")
    # Nothing at all: no event.
    ctx = tenant_ctx(ScriptedConn().on("WHERE member_id = $1 AND provider", []))
    assert await member_exit.disconnect_member(ctx, OTHER_MEMBER, reason="member_deactivated") is False
    assert ctx.audit_events == []


@pytest.mark.asyncio
async def test_remove_member_disconnects_their_mailbox() -> None:
    """AA-1441: the removed member's own mailbox is disconnected and their mail credentials deleted, audited."""
    box, cred = uuid.UUID(int=0x1441), uuid.UUID(int=0x1442)
    conn = (
        ScriptedConn()
        .on("FOR UPDATE", _member())
        .on("SELECT channel_account_id FROM crm.channel_account WHERE member_id", box)
        .on("RETURNING channel_account_id", box)
        .on("DELETE FROM crm.integration_credential WHERE member_id", [{"integration_credential_id": cred}])
    )
    ctx = tenant_ctx(conn)
    out = await team.remove_member(ctx, None, OTHER_MEMBER)
    assert out["mailbox_disconnected"] is True
    assert conn.sql("SET status = 'disconnected'") == [(box,)]
    assert conn.sql("DELETE FROM crm.integration_credential WHERE member_id") == [
        (OTHER_MEMBER, ["google", "microsoft", "smtp"])
    ]
    event = next(e for e in ctx.audit_events if e.action == "mailbox_disconnect")
    assert (event.object_id, event.reason) == (str(box), "member_removed")
    assert event.object_ids == (f"member:{OTHER_MEMBER}",)
    # A member disabled earlier: removing again still cleans up a mailbox left behind (no second member_remove event).
    again = ScriptedConn().on("FOR UPDATE", _member(status="disabled")).on("WHERE member_id = $1 AND provider", [])
    again.on("SELECT channel_account_id FROM crm.channel_account WHERE member_id", box)
    again.on("RETURNING channel_account_id", box)
    ctx = tenant_ctx(again)
    assert (await team.remove_member(ctx, None, OTHER_MEMBER))["mailbox_disconnected"] is True
    assert [e.action for e in ctx.audit_events] == ["mailbox_disconnect"]
    assert ctx.audit_events[0].object_id == str(box)
    # Already disconnected, no credential left: nothing to do, no event.
    done = ScriptedConn().on("FOR UPDATE", _member(status="disabled")).on("WHERE member_id = $1 AND provider", [])
    done.on("SELECT channel_account_id FROM crm.channel_account WHERE member_id", box)
    ctx = tenant_ctx(done)
    assert (await team.remove_member(ctx, None, OTHER_MEMBER))["mailbox_disconnected"] is False
    assert ctx.audit_events == []
