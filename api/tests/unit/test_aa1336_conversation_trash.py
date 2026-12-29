"""AA-1336: which conversations may go to the trash. The SQL and the races run on PostgreSQL in
tests/integration/test_aa1336_unmatched_trash.py."""

from __future__ import annotations

from typing import Any

import pytest

from app.errors import Conflict, Forbidden
from app.lifecycle import trash
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import tenant_ctx
from tests.unit.test_lifecycle import ID, _row, codes


@pytest.mark.asyncio
async def test_a_held_conversation_stays() -> None:
    conn = ScriptedConn().on("FROM crm.conversation WHERE", _row(linked=False, channel="email"))
    conn.on("legal_hold_blocks", True)
    ctx = tenant_ctx(conn)
    with codes(Conflict, "legal_hold"):
        await trash.move_to_trash(ctx, "conversation", ID)
    assert ctx.audit_events[-1].reason == "legal_hold"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("over", "code"),
    [
        ({"linked": True, "channel": "email"}, "conversation_linked"),
        ({"linked": False, "channel": "whatsapp"}, "channel_not_supported"),  # its STOP lives only on that row
        ({"linked": False, "channel": "sms"}, "channel_not_supported"),
    ],
)
async def test_only_an_unmatched_e_mail_conversation_goes_to_the_trash(over: dict[str, Any], code: str) -> None:
    """AA-1336: a refusal is on record and nothing is written."""
    conn = ScriptedConn().on("FROM crm.conversation WHERE", _row(**over))
    ctx = tenant_ctx(conn, role="agent")
    with codes(Conflict, code):
        await trash.move_to_trash(ctx, "conversation", ID)
    assert (ctx.audit_events[-1].outcome, ctx.audit_events[-1].reason) == ("denied", code)
    assert not conn.sql("SET deleted_at")


@pytest.mark.asyncio
async def test_an_assistant_cannot_delete_a_conversation() -> None:
    ctx = tenant_ctx(role="assistant")  # AA-1336: the route's action allows the role, the trash refuses it
    with codes(Forbidden, "not_allowed_for_role"):
        await trash.move_to_trash(ctx, "conversation", ID)
    assert ctx.audit_events[0].outcome == "denied"
