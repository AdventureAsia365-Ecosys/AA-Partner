"""AA-1336: an unmatched e-mail conversation goes to the trash, comes back, and is purged with its messages.

On PostgreSQL 15 with the RDS role shape, as crm_app. Only an e-mail conversation that belongs to nobody can go; the
daily run counts it in DRY RUN and deletes it when live, in its own agency only.
"""

from __future__ import annotations

import asyncio
import json
import uuid
from typing import Any

import asyncpg
import pytest

from app.errors import Conflict, Forbidden, NotFound
from app.jobs.queue import Job
from app.lifecycle import policy, trash
from app.lifecycle.job import build_handler as build_lifecycle
from app.mail import conversations, threads
from app.tenancy import tenant_tx
from app.vault import Vault
from tests.integration.test_crm005_intake import _keys
from tests.integration.test_crm010_lifecycle import _events, _inquiry, _raises, _sql

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]


async def _conversation(pool: asyncpg.Pool, tenant_id: uuid.UUID, *, channel: str = "email", **links: Any) -> uuid.UUID:
    """A synthetic conversation with one inbound message."""
    cid = uuid.uuid4()
    await _sql(
        pool,
        tenant_id,
        "INSERT INTO crm.conversation (conversation_id, channel, trip_id, traveler_id) VALUES ($1, $2, $3, $4)",
        cid,
        channel,
        links.get("trip_id"),
        links.get("traveler_id"),
    )
    await _sql(
        pool,
        tenant_id,
        "INSERT INTO crm.message (conversation_id, direction, status, match_method, occurred_at) "
        "VALUES ($1, 'in', 'received', 'unmatched', now())",
        cid,
    )
    return cid


async def _left(pool: asyncpg.Pool, tenant_id: uuid.UUID, cid: uuid.UUID) -> tuple[int, int]:
    conv = await _sql(pool, tenant_id, "SELECT 1 FROM crm.conversation WHERE conversation_id = $1", cid)
    msgs = await _sql(pool, tenant_id, "SELECT 1 FROM crm.message WHERE conversation_id = $1", cid)
    return len(conv), len(msgs)


async def test_who_and_what_goes_to_the_trash(app_pool: asyncpg.Pool, admin: asyncpg.Connection) -> None:
    a = await _inquiry(app_pool, _keys(), "owner", "agent", "assistant")
    (owner, _), (agent, _), (assistant, _) = a["people"]
    mail = await _conversation(app_pool, a["tenant"])
    linked = await _conversation(app_pool, a["tenant"], traveler_id=a["lead"])
    on_trip = await _conversation(app_pool, a["tenant"], trip_id=a["trip"])
    text = await _conversation(app_pool, a["tenant"], channel="sms")
    for who, cid, cls, code in (
        (assistant, mail, Forbidden, "not_allowed_for_role"),
        (agent, linked, Conflict, "conversation_linked"),
        (agent, on_trip, Conflict, "conversation_linked"),
        (owner, text, Conflict, "channel_not_supported"),
    ):
        with _raises(cls, code):
            async with tenant_tx(app_pool, who, a["tenant"]) as ctx:
                await trash.move_to_trash(ctx, "conversation", cid)
    async with tenant_tx(app_pool, owner, a["tenant"]) as ctx:
        hold = await policy.place_hold(ctx, "tenant", None, "litigation")
    with _raises(Conflict, "legal_hold"):
        async with tenant_tx(app_pool, owner, a["tenant"]) as ctx:
            await trash.move_to_trash(ctx, "conversation", mail)
    denied = [e["reason"] for e in await _events(admin, a["tenant"], "delete") if e["outcome"] == "denied"]
    assert sorted(denied) == sorted(
        ["not_allowed_for_role", "conversation_linked", "conversation_linked", "channel_not_supported", "legal_hold"]
    )
    async with tenant_tx(app_pool, owner, a["tenant"]) as ctx:
        await policy.release_hold(ctx, uuid.UUID(hold["hold_id"]))
    async with tenant_tx(app_pool, agent, a["tenant"]) as ctx:
        await trash.move_to_trash(ctx, "conversation", mail)
    for cid in (linked, on_trip, text):
        assert await _left(app_pool, a["tenant"], cid) == (1, 1)


async def test_the_trash_hides_it_and_restore_brings_it_back(app_pool: asyncpg.Pool) -> None:
    keys = _keys()
    a = await _inquiry(app_pool, keys, "owner", "agent")
    agent = a["people"][1][0]
    mail = await _conversation(app_pool, a["tenant"])
    async with tenant_tx(app_pool, agent, a["tenant"]) as ctx:
        await trash.move_to_trash(ctx, "conversation", mail)
        with _raises(NotFound, "conversation_not_found"):
            await trash.move_to_trash(ctx, "conversation", mail)
        vault = Vault(keys, ctx)
        [item] = (await trash.list_trash(ctx, vault))["items"]
        # The channel is the label: never the sender or the subject.
        assert (item["kind"], item["id"], item["label"]) == ("conversation", str(mail), "email")
        with _raises(NotFound, "conversation_not_found"):
            await conversations.link(ctx, mail, a["lead"], None)
        assert (await trash.restore(ctx, "conversation", mail, None))["restored"] is True
        assert (await trash.list_trash(ctx, vault))["items"] == []
        await conversations.link(ctx, mail, a["lead"], None)  # live again: it can be linked to the client


async def test_the_daily_run_counts_then_purges(app_pool: asyncpg.Pool) -> None:
    keys = _keys()
    a, b = await _inquiry(app_pool, keys), await _inquiry(app_pool, keys)
    gone, waiting, kept = [await _conversation(app_pool, a["tenant"]) for _ in range(3)]
    other = await _conversation(app_pool, b["tenant"])
    async with tenant_tx(app_pool, a["owner"], a["tenant"]) as ctx:
        await trash.move_to_trash(ctx, "conversation", gone)
        await trash.move_to_trash(ctx, "conversation", waiting)
    async with tenant_tx(app_pool, b["owner"], b["tenant"]) as ctx:
        await trash.move_to_trash(ctx, "conversation", other)  # its window has not passed
    await _sql(
        app_pool,
        a["tenant"],
        "UPDATE crm.conversation SET purge_after = now() - interval '1 hour' WHERE conversation_id = $1",
        gone,
    )

    async def run(dry_run: bool) -> dict[str, Any]:
        done = await build_lifecycle(dry_run=dry_run, keys=keys)(app_pool, Job("j", "crm_lifecycle", {}, 1, 3))
        assert done["failed_count"] == 0
        [row] = await _sql(
            app_pool, a["tenant"], "SELECT counts FROM crm.lifecycle_run ORDER BY created_at DESC, run_id LIMIT 1"
        )
        return json.loads(row["counts"])

    counts = await run(True)
    assert (counts["due_trash_conversation"], counts["trash_conversation_purged"]) == (1, 1)  # counted only
    assert await _left(app_pool, a["tenant"], gone) == (1, 1)
    await run(False)
    assert await _left(app_pool, a["tenant"], gone) == (0, 0)
    for tenant, cid in ((a["tenant"], waiting), (a["tenant"], kept), (b["tenant"], other)):
        assert await _left(app_pool, tenant, cid) == (1, 1)


async def _blocked(admin: asyncpg.Connection, racing: asyncio.Task[Any]) -> None:
    """Wait until another session waits for a lock (the second writer of a race is really in the race).
    It opens with ``long=True``: this process gives an agency one ordinary slot (app.tenant_gate); on Dev the other
    writer is the job worker or another task."""
    for _ in range(200):
        if await admin.fetchval("SELECT count(*) FROM pg_locks WHERE NOT granted"):
            return
        assert not racing.done(), f"the second writer did not wait: {racing}"
        await asyncio.sleep(0.02)
    raise AssertionError("the second writer never waited")


async def test_a_link_that_loses_the_race_against_delete_is_refused(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection
) -> None:
    a = await _inquiry(app_pool, _keys(), "owner", "agent")
    agent = a["people"][1][0]
    mail = await _conversation(app_pool, a["tenant"])

    async def link() -> None:
        async with tenant_tx(app_pool, agent, a["tenant"], long=True) as ctx:
            await conversations.link(ctx, mail, a["lead"], None)

    async with tenant_tx(app_pool, a["owner"], a["tenant"]) as ctx:
        await trash.move_to_trash(ctx, "conversation", mail)
        racing = asyncio.create_task(link())  # reads the row as live, then waits for this transaction
        await _blocked(admin, racing)
    with _raises(NotFound, "conversation_not_found"):
        await racing


async def test_mail_that_loses_the_race_against_delete_opens_a_new_conversation(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection
) -> None:
    a = await _inquiry(app_pool, _keys(), "owner", "agent")
    agent = a["people"][1][0]
    mail = await _conversation(app_pool, a["tenant"])
    sender, message_id = b"s" * 16, b"m" * 32
    await _sql(
        app_pool,
        a["tenant"],
        "INSERT INTO crm.message (conversation_id, direction, status, match_method, occurred_at, from_bidx, "
        "rfc_message_id_hash) VALUES ($1, 'in', 'received', 'unmatched', now(), $2, $3)",
        mail,
        sender,
        message_id,
    )

    async def arrive(refs: list[bytes]) -> uuid.UUID:
        async with tenant_tx(app_pool, agent, a["tenant"], long=True) as ctx:
            found = await threads.thread(
                ctx, reference_hashes=refs, trip_token=None, client_bidxs=[], sender_bidx=sender
            )
            return found.conversation_id

    assert await arrive([]) == mail and await arrive([message_id]) == mail
    for refs in ([], [message_id]):
        async with tenant_tx(app_pool, a["owner"], a["tenant"]) as ctx:
            await trash.move_to_trash(ctx, "conversation", mail)
            racing = asyncio.create_task(arrive(refs))
            await _blocked(admin, racing)
        assert await racing != mail
        async with tenant_tx(app_pool, a["owner"], a["tenant"]) as ctx:
            await trash.restore(ctx, "conversation", mail, None)


async def test_a_reply_to_a_linked_conversation_takes_no_lock(app_pool: asyncpg.Pool) -> None:
    """The mail sender touches a linked conversation after the provider took the mail: a wait there could time out and
    send the mail twice."""
    a = await _inquiry(app_pool, _keys(), "owner", "agent")
    linked = await _conversation(app_pool, a["tenant"], traveler_id=a["lead"])
    message_id = b"r" * 32
    await _sql(
        app_pool,
        a["tenant"],
        "INSERT INTO crm.message (conversation_id, direction, status, match_method, occurred_at, rfc_message_id_hash) "
        "VALUES ($1, 'in', 'received', 'sender', now(), $2)",
        linked,
        message_id,
    )
    async with tenant_tx(app_pool, a["owner"], a["tenant"]) as ctx:
        found = await threads.thread(
            ctx, reference_hashes=[message_id], trip_token=None, client_bidxs=[], sender_bidx=None
        )
        assert (found.conversation_id, found.match_method) == (linked, "reply_header")
        touch = "UPDATE crm.conversation SET last_message_at = now() WHERE conversation_id = $1"
        await asyncio.wait_for(_sql(app_pool, a["tenant"], touch, linked), timeout=3)


async def test_the_purge_gives_a_linked_conversation_back(app_pool: asyncpg.Pool) -> None:
    keys = _keys()
    a = await _inquiry(app_pool, keys)
    mail = await _conversation(app_pool, a["tenant"])
    async with tenant_tx(app_pool, a["owner"], a["tenant"]) as ctx:
        await trash.move_to_trash(ctx, "conversation", mail)
    await _sql(
        app_pool,
        a["tenant"],
        "UPDATE crm.conversation SET purge_after = now() - interval '1 hour', traveler_id = $2 "
        "WHERE conversation_id = $1",
        mail,
        a["lead"],
    )
    await build_lifecycle(dry_run=False, keys=keys)(app_pool, Job("j", "crm_lifecycle", {}, 1, 3))
    assert await _left(app_pool, a["tenant"], mail) == (1, 1)
    [row] = await _sql(
        app_pool, a["tenant"], "SELECT deleted_at FROM crm.conversation WHERE conversation_id = $1", mail
    )
    assert row["deleted_at"] is None
