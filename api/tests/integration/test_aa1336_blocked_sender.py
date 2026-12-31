"""AA-1336: block, drop, unblock on PostgreSQL 15 with the RDS role shape, real field encryption and the mail job.

A blocked sender's mail leaves no row while it would be unmatched; a client's address, a trip token and a reply always
win; a legal hold refuses the whole block; an erased client leaves no readable address behind.
"""

from __future__ import annotations

import asyncio
import uuid
from typing import Any

import asyncpg
import pytest

from app.errors import Conflict, NotFound
from app.lifecycle import erase, policy, trash
from app.mail import blocked, ingest
from app.mail.parse import parse
from app.mail.store import MemoryIngestStore
from app.tenancy import tenant_tx
from app.vault import Vault
from tests.integration.test_aa1336_unmatched_trash import _blocked as _waits
from tests.integration.test_crm010_lifecycle import _events, _raises, _sql
from tests.integration.test_mail_db import DOMAIN, JOB, _count, _setup
from tests.unit.mail_fakes import raw_mail

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

STRANGER = "Pat Loud <pat.loud@example.test>"


async def _arrives(
    pool: asyncpg.Pool, d: dict[str, Any], n: int, sender: str = STRANGER, **over: Any
) -> dict[str, Any]:
    store = MemoryIngestStore()
    raw = raw_mail(to=d["address"], sender=sender, message_id=f"<m{n}@mail.example.test>", **over)
    store.objects[f"raw/{n}"] = raw
    out: dict[str, Any] = await ingest.build_handler(store, None, d["keys"], DOMAIN)(pool, JOB)
    assert store.objects == {}, "handled: stored or dropped, the raw mail is gone"
    return out


async def _latest(pool: asyncpg.Pool, d: dict[str, Any]) -> uuid.UUID:
    [row] = await _sql(
        pool,
        d["tenant"],
        "SELECT conversation_id FROM crm.message ORDER BY created_at DESC, message_id LIMIT 1",
    )
    return row["conversation_id"]


async def _client(pool: asyncpg.Pool, d: dict[str, Any], traveler_id: uuid.UUID, address: str) -> None:
    """Give a synthetic client this address (index only: what the ingest and the block compare)."""
    async with tenant_tx(pool, d["owner"], d["tenant"]) as ctx:
        bidx = await Vault(d["keys"], ctx).email_index("traveler", "email", address)
        await ctx.conn.execute("UPDATE crm.traveler SET email_bidx = $2 WHERE traveler_id = $1", traveler_id, bidx)


async def _block(pool: asyncpg.Pool, d: dict[str, Any], cid: uuid.UUID) -> dict[str, Any]:
    async with tenant_tx(pool, d["owner"], d["tenant"]) as ctx:
        return await blocked.block(ctx, Vault(d["keys"], ctx), cid)


async def test_block_drops_their_mail_and_unblock_lets_it_in_again(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection
) -> None:
    d, other = await _setup(app_pool), await _setup(app_pool)
    assert (await _arrives(app_pool, d, 1))["stored_count"] == 1
    first = await _latest(app_pool, d)
    done = await _block(app_pool, d, first)
    assert (done["sender"], done["already_blocked"]) == ("pat.loud@example.test", False)
    before = {t: await _count(app_pool, d["tenant"], t) for t in ("conversation", "message", "document")}

    assert await _arrives(app_pool, d, 2) == {"blocked_count": 1}
    assert {t: await _count(app_pool, d["tenant"], t) for t in before} == before, "nothing kept, no empty thread"
    assert (await _arrives(app_pool, d, 3, "Kim <kim@example.test>"))["stored_count"] == 1
    assert (await _arrives(app_pool, other, 4))["stored_count"] == 1, "another agency's mail is its own"
    assert len(await _events(admin, d["tenant"], "mail_ingest")) == 2, "no event for a dropped mail"

    async with tenant_tx(app_pool, d["owner"], d["tenant"]) as ctx:
        shown = await blocked.list_blocked(ctx, Vault(d["keys"], ctx), limit=10, offset=0)
        assert [i["sender"] for i in shown["blocked_senders"]] == ["pat.loud@example.test"] and shown["total"] == 1
        row_id = uuid.UUID(done["blocked_sender_id"])
        await blocked.unblock(ctx, row_id)
        with _raises(NotFound, "blocked_sender_not_found"):
            await blocked.unblock(ctx, row_id)
        await trash.restore(ctx, "conversation", first, None)
    assert (await _arrives(app_pool, d, 5))["stored_count"] == 1
    assert await _latest(app_pool, d) == first, "back in the restored thread"


async def test_a_second_block_of_the_address_keeps_the_first_row(app_pool: asyncpg.Pool) -> None:
    d = await _setup(app_pool)
    await _arrives(app_pool, d, 1)
    cid = await _latest(app_pool, d)
    done = await _block(app_pool, d, cid)
    async with tenant_tx(app_pool, d["owner"], d["tenant"]) as ctx:
        await trash.restore(ctx, "conversation", cid, None)
    again = await _block(app_pool, d, cid)
    assert (again["blocked_sender_id"], again["already_blocked"]) == (done["blocked_sender_id"], True)
    async with tenant_tx(app_pool, d["owner"], d["tenant"]) as ctx:
        shown = await blocked.list_blocked(ctx, Vault(d["keys"], ctx), limit=10, offset=0)
    assert [i["sender"] for i in shown["blocked_senders"]] == ["pat.loud@example.test"], "the first seal still opens"


async def test_client_mail_a_trip_token_and_a_reply_win_over_a_block(app_pool: asyncpg.Pool) -> None:
    d = await _setup(app_pool)
    await _arrives(app_pool, d, 1)
    await _block(app_pool, d, await _latest(app_pool, d))
    out = await _arrives(app_pool, d, 2, subject=f"Our trip [ref:{d['token']}]")
    assert out["stored_count"] == 1, "names a trip"
    out = await _arrives(app_pool, d, 3, in_reply_to="<m2@mail.example.test>")
    assert out["stored_count"] == 1, "answers a stored mail"
    assert await _arrives(app_pool, d, 4) == {"blocked_count": 1}
    await _client(app_pool, d, d["lead"], "pat.loud@example.test")
    assert (await _arrives(app_pool, d, 5))["stored_count"] == 1, "a client added after the block"
    twin = uuid.uuid4()
    await _sql(
        app_pool,
        d["tenant"],
        "INSERT INTO crm.traveler (traveler_id, display_name_enc, email_enc, email_bidx) "
        "SELECT $1, display_name_enc, email_enc, email_bidx FROM crm.traveler WHERE traveler_id = $2",
        twin,
        d["lead"],
    )
    assert (await _arrives(app_pool, d, 6))["stored_count"] == 1, "two clients share it: unmatched, but never lost"


async def test_a_client_a_hold_and_a_history_import(app_pool: asyncpg.Pool) -> None:
    d = await _setup(app_pool)
    await _arrives(app_pool, d, 1)
    cid = await _latest(app_pool, d)
    async with tenant_tx(app_pool, d["owner"], d["tenant"]) as ctx:
        hold = await policy.place_hold(ctx, "tenant", None, "litigation")
    with _raises(Conflict, "legal_hold"):
        await _block(app_pool, d, cid)
    assert await _count(app_pool, d["tenant"], "blocked_sender") == 0, "the hold refuses the whole call"
    async with tenant_tx(app_pool, d["owner"], d["tenant"]) as ctx:
        await policy.release_hold(ctx, uuid.UUID(hold["hold_id"]))
    await _block(app_pool, d, cid)
    async with tenant_tx(app_pool, d["owner"], d["tenant"]) as ctx:
        raw = raw_mail(sender=STRANGER, message_id="<old@mail.example.test>")
        outcome, _ = await ingest.store_message(
            ctx,  # type: ignore[arg-type]
            Vault(d["keys"], ctx),
            None,
            parse(raw, ingest_domain=DOMAIN),
            imported=True,
        )
        assert outcome == "stored", "the member chose that file"
    imported = await _latest(app_pool, d)
    await _client(app_pool, d, d["lead"], "pat.loud@example.test")
    with _raises(Conflict, "sender_is_client"):
        await _block(app_pool, d, imported)


async def test_mail_that_waits_for_the_block_is_dropped(app_pool: asyncpg.Pool, admin: asyncpg.Connection) -> None:
    d = await _setup(app_pool)
    await _arrives(app_pool, d, 1)
    cid = await _latest(app_pool, d)
    async with tenant_tx(app_pool, d["owner"], d["tenant"]) as ctx:
        await blocked.block(ctx, Vault(d["keys"], ctx), cid)
        racing = asyncio.create_task(_arrives(app_pool, d, 2))  # finds the thread live, then waits for its lock
        await _waits(admin, racing)
    assert await racing == {"blocked_count": 1}


async def test_an_erased_client_leaves_no_blocked_address(app_pool: asyncpg.Pool) -> None:
    d = await _setup(app_pool)
    await _arrives(app_pool, d, 1)
    await _block(app_pool, d, await _latest(app_pool, d))
    await _client(app_pool, d, d["lead"], "pat.loud@example.test")
    async with tenant_tx(app_pool, d["owner"], d["tenant"]) as ctx:
        await ctx.conn.execute(
            "UPDATE crm.trip SET deleted_at = now(), deleted_by = 'member:x', purge_after = now() WHERE trip_id = $1",
            d["trip"],
        )
        vault = Vault(d["keys"], ctx)
        await erase.erase(ctx, "traveler", d["lead"], dry_run=True, vault=vault)
        assert await ctx.conn.fetchval("SELECT count(*) FROM crm.blocked_sender") == 1
        await erase.erase(ctx, "traveler", d["lead"], dry_run=False, vault=vault)
        assert await ctx.conn.fetchval("SELECT count(*) FROM crm.blocked_sender") == 0
