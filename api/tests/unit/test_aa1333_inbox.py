"""AA-1333 the Inbox list on scripted SQL: what a row shows, one event per page, the cursor. The rule itself (who waits
for a reply) and the isolation of agencies run on PostgreSQL in tests/integration/test_aa1333_inbox_db.py."""

from __future__ import annotations

import datetime as dt
import uuid
from typing import Any

import pytest

from app.audit_log import decode_cursor
from app.errors import Invalid
from app.mail import conversations, inbox
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import MEMBER, FakeVault, enc, tenant_ctx

pytestmark = pytest.mark.asyncio
NOW = dt.datetime(2031, 3, 1, 9, 30, 0, 123456, tzinfo=dt.UTC)
CLIENT = uuid.UUID("00000000-0000-4000-8000-000000133301")
TRIP = uuid.UUID("00000000-0000-4000-8000-000000133302")


def _id(n: int) -> uuid.UUID:
    return uuid.UUID(int=0x1333_0000 + n)


def _row(n: int, **over: Any) -> dict[str, Any]:
    return {
        "conversation_id": _id(n), "trip_id": TRIP, "traveler_id": CLIENT, "channel": "email", "last_message_at": NOW,
        "agency_supplier_id": None, "supplier_name": None, "trip_title": "Harbour walk", "trip_stage": "proposal",
        "trip_start_date": dt.date(2031, 5, 2), "client_name_enc": enc("traveler", "display_name_enc", "Lan Example"),
        "waiting_since": NOW, "message_count": 2, "held_count": 0, "last_direction": "in",
    } | over  # fmt: skip


def _unmatched(n: int) -> dict[str, Any]:
    return _row(n, trip_id=None, traveler_id=None, trip_title=None, trip_stage=None, trip_start_date=None,
                client_name_enc=None)  # fmt: skip


async def test_a_linked_row_shows_names_and_dates_and_never_text() -> None:
    conn = ScriptedConn().on("WITH page AS", [_row(1), _row(2, waiting_since=None)])
    ctx, vault = tenant_ctx(conn), FakeVault()
    out = await inbox.list_inbox(ctx, vault, view="all")
    first, second = out["conversations"]
    assert first["client_name"] == "Lan Example" and first["needs_reply"] is True
    assert first["trip"] == {"title": "Harbour walk", "stage": "proposal", "start_date": "2031-05-02"}
    assert first["waiting_since"] == NOW.isoformat()
    assert (second["needs_reply"], second["waiting_since"]) == (False, None)
    assert not {"sender", "subject", "preview", "text"} & set(first)
    assert vault.decrypted == [("traveler", "display_name_enc")], "one client, opened once"
    [event] = ctx.audit_events
    assert (event.action, event.object_kind, event.fields) == ("list_view", "traveler", ("display_name",))
    assert event.object_ids == (str(CLIENT),)
    assert out["next_cursor"] is None


async def test_only_unmatched_rows_keep_their_preview() -> None:
    latest = {
        "conversation_id": _id(2), "message_id": _id(9), "from_enc": enc("message", "from_enc", "kim@guest.example"),
        "subject_enc": None, "body_enc": enc("message", "body_enc", "Hello there"),
    }  # fmt: skip
    conn = ScriptedConn().on("WITH page AS", [_row(1), _unmatched(2)]).on("DISTINCT ON (conversation_id)", [latest])
    ctx = tenant_ctx(conn)
    linked, stranger = (await inbox.list_inbox(ctx, FakeVault(), view="all"))["conversations"]
    assert "preview" not in linked and stranger["trip"] is None and stranger["client_name"] is None
    assert (stranger["sender"], stranger["preview"]) == ("kim@guest.example", "Hello there")
    assert conn.sql("DISTINCT ON (conversation_id)") == [([_id(2)],)]
    assert [(e.object_kind, e.reason) for e in ctx.audit_events] == [
        ("traveler", None),
        ("message", "unmatched_preview"),
    ]


async def test_an_empty_page_still_writes_one_event() -> None:
    ctx = tenant_ctx(ScriptedConn())
    assert await inbox.list_inbox(ctx, FakeVault(), view="needs_reply") == {"conversations": [], "next_cursor": None}
    assert [(e.action, e.object_kind) for e in ctx.audit_events] == [("list_view", "conversation")]


async def test_the_filters_and_the_cursor_reach_the_query() -> None:
    conn = ScriptedConn().on("WITH page AS", [_row(3), _row(2), _row(1)])
    ctx = tenant_ctx(conn)
    out = await inbox.list_inbox(ctx, FakeVault(), view="needs_reply", mine=True, channel="sms", limit=2)
    assert [c["conversation_id"] for c in out["conversations"]] == [str(_id(3)), str(_id(2))]
    assert decode_cursor(out["next_cursor"]) == (NOW, _id(2)), "the last row shown, to the microsecond"
    await inbox.list_inbox(ctx, FakeVault(), view="all", cursor=out["next_cursor"], limit=500)
    assert conn.sql("WITH page AS") == [
        ("needs_reply", MEMBER, "sms", None, None, 3),
        ("all", None, None, NOW, _id(2), conversations.MAX_LIST + 1),
    ]
    with pytest.raises(Invalid):
        await inbox.list_inbox(ctx, FakeVault(), view="all", cursor="%%%")
