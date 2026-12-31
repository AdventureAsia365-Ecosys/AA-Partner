"""AA-1333 on PostgreSQL 15 with the RDS role shape: who waits for a reply, what the Inbox leaves out, the pages, two
agencies that never see each other. Rows are written directly: each test names the exact message mix it is about."""

from __future__ import annotations

import datetime as dt
import uuid
from typing import Any

import asyncpg
import pytest

from app.errors import NotFound
from app.mail import conversations, inbox
from app.tenancy import tenant_tx
from app.vault import Vault
from tests.integration.test_crm010_lifecycle import _inquiry, _raises, _sql
from tests.integration.test_mail_db import _keys

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

T0 = dt.datetime(2026, 11, 2, 9, 0, tzinfo=dt.UTC)


async def _agency(pool: asyncpg.Pool, *roles: str) -> dict[str, Any]:
    keys = _keys()
    return await _inquiry(pool, keys, *(roles or ("owner",))) | {"keys": keys}


async def _thread(pool: asyncpg.Pool, d: dict[str, Any], *messages: dict[str, Any], **over: Any) -> str:
    """A conversation of the agency's client and trip with these messages, one minute apart (``at`` = the minute)."""
    conv = {"traveler_id": d["lead"], "trip_id": d["trip"], "channel": "email", "last": 0, "opted_out_at": None,
            "agency_supplier_id": None, "sales_partner_id": None} | over  # fmt: skip
    [row] = await _sql(
        pool, d["tenant"],
        "INSERT INTO crm.conversation (traveler_id, trip_id, channel, last_message_at, opted_out_at, "
        "agency_supplier_id, sales_partner_id) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING conversation_id",
        conv["traveler_id"], conv["trip_id"], conv["channel"], T0 + dt.timedelta(minutes=conv["last"]),
        conv["opted_out_at"], conv["agency_supplier_id"], conv["sales_partner_id"],
    )  # fmt: skip
    for n, message in enumerate(messages):
        m = {"at": n, "status": "received", "author": None, "method": "sender", "imported": False} | message
        out = m["status"] != "received"
        at = T0 + dt.timedelta(minutes=m["at"])
        await _sql(
            pool, d["tenant"],
            "INSERT INTO crm.message (conversation_id, channel, direction, status, sender_kind, author_member_id, "
            "match_method, imported, occurred_at, sent_at, failure_code) "
            "VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)",
            row["conversation_id"], conv["channel"], "out" if out else "in", m["status"],
            "agency_mailbox" if out else None, m["author"], m["method"], m["imported"], at,
            at if m["status"] == "sent" else None, "retries_exhausted" if m["status"] == "failed" else None,
        )  # fmt: skip
    return str(row["conversation_id"])


async def _list(pool: asyncpg.Pool, d: dict[str, Any], who: int = 0, **kw: Any) -> dict[str, Any]:
    async with tenant_tx(pool, d["people"][who][0], d["tenant"]) as ctx:
        return await inbox.list_inbox(ctx, Vault(d["keys"], ctx), **({"view": "all"} | kw))


async def _ids(pool: asyncpg.Pool, d: dict[str, Any], who: int = 0, **kw: Any) -> set[str]:
    return {c["conversation_id"] for c in (await _list(pool, d, who, **kw))["conversations"]}


async def test_who_waits_for_a_reply(app_pool: asyncpg.Pool) -> None:
    d = await _agency(app_pool)
    me = d["owner_id"]
    asked: dict[str, Any] = {}
    waiting = {
        "a question": [asked],
        "a campaign after it": [asked, {"status": "sent", "method": "compose"}],
        "a failed reply": [asked, {"status": "failed", "method": "compose", "author": me}],
        "a held reply": [asked, {"status": "held_reconnect", "method": "compose", "author": me}],
        "a reply that was undone": [asked, {"status": "draft_autosaved", "method": "compose", "author": me}],
        "a question after the reply": [asked, {"status": "sent", "method": "compose", "author": me}, asked],
    }
    answered = {
        "a member's reply": [asked, {"status": "sent", "method": "compose", "author": me}],
        "a reply on its way": [asked, {"status": "queued", "method": "compose", "author": me}],
        "a copy from the mailbox": [asked, {"status": "sent", "method": "reply_header"}],
        "imported history": [{"imported": True}],
        "only our mail": [{"status": "sent", "method": "compose", "author": me}],
    }
    names = {await _thread(app_pool, d, *mix): name for name, mix in (waiting | answered).items()}
    stopped = await _thread(app_pool, d, asked, channel="sms", opted_out_at=T0)
    listed = {c["conversation_id"]: c for c in (await _list(app_pool, d))["conversations"]}
    assert set(listed) == set(names) | {stopped}
    assert {names[i] for i in listed if i in names and listed[i]["needs_reply"]} == set(waiting)
    assert listed[stopped]["needs_reply"] is False, "a STOP is not a question"
    assert {names[i] for i in await _ids(app_pool, d, view="needs_reply")} == set(waiting)
    since = {names[i]: c["waiting_since"] for i, c in listed.items() if i in names}
    assert since["a question"] == T0.isoformat()
    assert since["a question after the reply"] == (T0 + dt.timedelta(minutes=2)).isoformat()


async def test_the_wait_starts_at_the_first_message_without_a_reply(app_pool: asyncpg.Pool) -> None:
    d = await _agency(app_pool)
    await _thread(app_pool, d, {"at": 5}, {"at": 9}, {"at": 3, "status": "sent", "author": d["owner_id"]})
    [row] = (await _list(app_pool, d))["conversations"]
    assert row["waiting_since"] == (T0 + dt.timedelta(minutes=5)).isoformat() and row["message_count"] == 3


async def test_a_supplier_is_listed_by_name_and_a_sales_partner_is_not(app_pool: asyncpg.Pool) -> None:
    d = await _agency(app_pool)
    [supplier] = await _sql(
        app_pool, d["tenant"],
        "INSERT INTO crm.agency_supplier (kind, name, category) VALUES ('own', 'Lotus Boats', 'other') "
        "RETURNING agency_supplier_id",
    )  # fmt: skip
    async with tenant_tx(app_pool, d["owner"], d["tenant"]) as ctx:  # only an owner makes a sales partner
        await ctx.conn.execute("INSERT INTO crm.tenant_settings DEFAULT VALUES ON CONFLICT DO NOTHING")
        partner = await ctx.conn.fetchval(
            "INSERT INTO crm.sales_partner (kind, name_enc, rate) VALUES ('referrer', $1, 5) "
            "RETURNING sales_partner_id",
            b"\x01" * 40,
        )
    theirs = await _thread(app_pool, d, {}, traveler_id=None, agency_supplier_id=supplier[0])
    await _thread(app_pool, d, {}, traveler_id=None, trip_id=None, sales_partner_id=partner)
    [row] = (await _list(app_pool, d, view="needs_reply"))["conversations"]
    assert (row["conversation_id"], row["supplier_name"], row["client_name"]) == (theirs, "Lotus Boats", None)
    assert row["unmatched"] is False and row["trip"]["title"]
    assert await _ids(app_pool, d, view="unmatched") == set()


async def test_the_trash_and_the_filters(app_pool: asyncpg.Pool) -> None:
    d = await _agency(app_pool, "owner", "agent")
    trip = await _thread(app_pool, d, {})
    text = await _thread(app_pool, d, {}, channel="sms", trip_id=None)
    stranger = await _thread(app_pool, d, {"method": "unmatched"}, trip_id=None, traveler_id=None)
    everything = {trip, text, stranger}
    assert await _ids(app_pool, d) == everything
    assert await _ids(app_pool, d, view="unmatched") == {stranger}
    assert await _ids(app_pool, d, channel="sms") == {text} and await _ids(app_pool, d, channel="whatsapp") == set()

    # Mine: the trip's owner; without a trip, the client's; a stranger's thread is nobody's.
    agent = d["people"][1][1]
    await _sql(app_pool, d["tenant"], "UPDATE crm.trip SET owner_member_id = $1", d["owner_id"])
    await _sql(app_pool, d["tenant"], "UPDATE crm.traveler SET owner_member_id = $1", agent)
    assert await _ids(app_pool, d, mine=True) == {trip}
    assert await _ids(app_pool, d, 1, mine=True) == {text}

    gone = "SET deleted_at = now(), deleted_by = 'member:test', purge_after = now() + interval '30 days'"
    back = "SET deleted_at = NULL, deleted_by = NULL, purge_after = NULL"
    await _sql(app_pool, d["tenant"], f"UPDATE crm.trip {gone} WHERE trip_id = $1", d["trip"])
    assert await _ids(app_pool, d) == {text, stranger}
    await _sql(app_pool, d["tenant"], f"UPDATE crm.trip {back} WHERE trip_id = $1", d["trip"])
    await _sql(app_pool, d["tenant"], f"UPDATE crm.traveler {gone} WHERE traveler_id = $1", d["lead"])
    assert await _ids(app_pool, d) == {stranger}
    await _sql(app_pool, d["tenant"], f"UPDATE crm.traveler {back} WHERE traveler_id = $1", d["lead"])
    assert await _ids(app_pool, d) == everything


async def test_pages_with_equal_times_miss_and_repeat_nothing(app_pool: asyncpg.Pool) -> None:
    d = await _agency(app_pool)
    made = [await _thread(app_pool, d, {}, last=n // 3) for n in range(7)]
    seen: list[str] = []
    cursor = None
    for _ in range(4):
        page = await _list(app_pool, d, limit=2, cursor=cursor)
        seen += [c["conversation_id"] for c in page["conversations"]]
        cursor = page["next_cursor"]
    assert cursor is None and len(seen) == 7 and set(seen) == set(made)
    whole = [c["conversation_id"] for c in (await _list(app_pool, d))["conversations"]]
    assert seen == whole


async def test_two_agencies_never_see_each_other(app_pool: asyncpg.Pool) -> None:
    a, b = await _agency(app_pool), await _agency(app_pool)
    ours = [await _thread(app_pool, a, {}, last=n) for n in (1, 2)]
    theirs = [await _thread(app_pool, b, {}, last=n) for n in (0, 3)]
    for view in ("all", "needs_reply"):
        assert await _ids(app_pool, a, view=view) == set(ours)
        assert await _ids(app_pool, b, view=view) == set(theirs)
    # A cursor of the other agency is only a place in time: it opens nothing of theirs.
    cursor = (await _list(app_pool, a, limit=1))["next_cursor"]
    assert await _ids(app_pool, b, cursor=cursor) == {theirs[0]}
    async with tenant_tx(app_pool, b["owner"], b["tenant"]) as ctx:
        with _raises(NotFound, "conversation_not_found"):
            await conversations.conversation_messages(ctx, Vault(b["keys"], ctx), uuid.UUID(ours[0]))


async def test_the_pane_facts_and_the_newest_messages(app_pool: asyncpg.Pool) -> None:
    d = await _agency(app_pool, "owner", "assistant")
    cid = await _thread(app_pool, d)
    await _sql(
        app_pool, d["tenant"],
        "INSERT INTO crm.message (conversation_id, channel, direction, status, match_method, occurred_at) "
        "SELECT $1, 'email', 'in', 'received', 'sender', $2::timestamptz + n * interval '1 minute' "
        "FROM generate_series(1, 503) n",
        uuid.UUID(cid), T0,
    )  # fmt: skip

    async def opened(who: int) -> dict[str, Any]:
        async with tenant_tx(app_pool, d["people"][who][0], d["tenant"]) as ctx:
            return await conversations.conversation_messages(ctx, Vault(d["keys"], ctx), uuid.UUID(cid))

    thread = await opened(0)
    times = [m["occurred_at"] for m in thread["messages"]]
    assert len(times) == 500 and times == sorted(times)
    assert times[-1] == (T0 + dt.timedelta(minutes=503)).isoformat(), "a long thread ends with its newest message"
    assert thread["facts"]["client_name"] and thread["facts"]["trip"]["closed"] is False and thread["can_reply"] is True
    assert (await opened(1))["can_reply"] is False, "the assistant writes on a trip assigned to them only"
    await _sql(app_pool, d["tenant"], "UPDATE crm.trip SET owner_member_id = $1", d["people"][1][1])
    assert (await opened(1))["can_reply"] is True
