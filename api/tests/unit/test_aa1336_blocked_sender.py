"""AA-1336: who may block the sender of an unmatched e-mail, what is refused, and what the ingest drops. The SQL and
the races run on PostgreSQL in tests/integration/test_aa1336_blocked_sender.py."""

from __future__ import annotations

import datetime as dt
import uuid
from typing import Any

import pytest

from app.errors import Conflict, Forbidden, NotFound
from app.lifecycle import erase, trash
from app.mail import blocked, ingest, threads
from app.mail.parse import parse
from tests.unit.fakes import ScriptedConn
from tests.unit.mail_fakes import INGEST_DOMAIN, MailVault, raw_mail
from tests.unit.slice_fakes import system_ctx, tenant_ctx
from tests.unit.test_lifecycle import codes

pytestmark = pytest.mark.asyncio

ID = uuid.UUID(int=0xE1)
MAIL = {"message_id": uuid.UUID(int=0xE2), "from_bidx": b"b" * 16, "from_enc": b"sealed"}
LATER = dt.datetime(2027, 1, 30, tzinfo=dt.UTC)


def _conn(*, conv: Any = None, mail: Any = MAIL, client: Any = None) -> ScriptedConn:
    row = {"linked": False, "channel": "email", "deleted_at": None, "created_by": "job:x", "owner_member_id": None}
    return (
        ScriptedConn()
        .on("FROM crm.conversation WHERE", {**row, **(conv or {})})
        .on("FROM crm.message", mail)
        .on("FROM crm.traveler WHERE email_bidx", client)
        .on("INSERT INTO crm.blocked_sender", lambda new_id, *_: new_id)
        .on("SET deleted_at", LATER)
    )


class _Vault:
    async def decrypt(self, table: str, column: str, row_id: Any, blob: bytes, purpose: str = "vault") -> str:
        assert (table, column, purpose) in {("message", "from_enc", "mail"), ("blocked_sender", "sender_enc", "vault")}
        return "stranger@example.test"

    async def encrypt(self, table: str, column: str, row_id: Any, value: str, purpose: str = "vault") -> bytes:
        assert (table, column, purpose) == ("blocked_sender", "sender_enc", "vault")
        return f"{row_id}:{value}".encode()


async def test_a_block_seals_the_address_for_its_own_row_and_trashes_the_conversation() -> None:
    conn = _conn()
    ctx = tenant_ctx(conn, role="agent")
    out = await blocked.block(ctx, _Vault(), ID)  # type: ignore[arg-type]
    [(row_id, bidx, sealed)] = conn.sql("INSERT INTO crm.blocked_sender")
    assert (bidx, sealed) == (MAIL["from_bidx"], f"{row_id}:stranger@example.test".encode())
    assert out == {
        "blocked_sender_id": str(row_id),
        "sender": "stranger@example.test",
        "already_blocked": False,
        "conversation_id": str(ID),
        "purge_after": LATER.isoformat(),
    }
    assert [(e.action, e.object_kind, e.outcome) for e in ctx.audit_events] == [
        ("sender_block", "blocked_sender", "allowed"),
        ("delete", "conversation", "allowed"),
    ]


@pytest.mark.parametrize(
    ("over", "code"),
    [
        ({"conv": {"linked": True}}, "conversation_linked"),
        ({"conv": {"channel": "sms"}}, "channel_not_supported"),
        ({"conv": {"channel": "whatsapp"}}, "channel_not_supported"),
        ({"mail": None}, "sender_unknown"),
        ({"mail": {**MAIL, "from_bidx": None}}, "sender_unknown"),
        ({"client": 1}, "sender_is_client"),
    ],
)
async def test_a_refusal_is_on_record_and_blocks_nobody(over: dict[str, Any], code: str) -> None:
    conn = _conn(**over)
    ctx = tenant_ctx(conn, role="owner")
    with codes(Conflict, code):
        await blocked.block(ctx, _Vault(), ID)  # type: ignore[arg-type]
    [event] = ctx.audit_events
    assert (event.action, event.outcome, event.reason) == ("sender_block", "denied", code)
    assert not conn.sql("INSERT INTO crm.blocked_sender") and not conn.sql("SET deleted_at")


async def test_who_may_block_is_who_may_delete_the_conversation() -> None:
    assert blocked.ROLES == trash.KINDS["conversation"].roles
    conn = _conn()
    ctx = tenant_ctx(conn, role="assistant")
    for call in (
        blocked.block(ctx, _Vault(), ID),  # type: ignore[arg-type]
        blocked.list_blocked(ctx, _Vault(), limit=10, offset=0),  # type: ignore[arg-type]
        blocked.unblock(ctx, ID),
    ):
        with codes(Forbidden, "not_allowed_for_role"):
            await call
    assert [e.outcome for e in ctx.audit_events] == ["denied"] * 3 and not conn.calls


async def test_the_list_opens_the_addresses_with_one_event_and_unblock_needs_the_row() -> None:
    row = {"blocked_sender_id": ID, "sender_enc": b"x", "created_at": LATER}
    conn = ScriptedConn().on("FROM crm.blocked_sender", [row]).on("SELECT count(*)", 5)
    ctx = tenant_ctx(conn, role="agent")
    out = await blocked.list_blocked(ctx, _Vault(), limit=1, offset=0)  # type: ignore[arg-type]
    assert out["total"] == 5 and [i["sender"] for i in out["blocked_senders"]] == ["stranger@example.test"]
    [event] = ctx.audit_events
    assert (event.action, event.fields, event.object_ids) == ("list_view", ("from",), (str(ID),))
    with codes(NotFound, "blocked_sender_not_found"):
        await blocked.unblock(tenant_ctx(ScriptedConn()), ID)


async def _store(monkeypatch: pytest.MonkeyPatch, *, method: str, imported: bool = False, own: Any = None) -> Any:
    async def found(*_: Any, **__: Any) -> threads.Thread:
        return threads.Thread(ID, None, None, method)

    monkeypatch.setattr(threads, "thread", found)
    conn = ScriptedConn().on("FROM crm.blocked_sender", 1).on("FROM crm.channel_account WHERE address_bidx", own)
    conn.on("INSERT INTO crm.message", lambda *a: a[0])
    ctx = system_ctx(conn)
    mail = parse(raw_mail(), ingest_domain=INGEST_DOMAIN)
    outcome, _ = await ingest.store_message(ctx, MailVault(), None, mail, imported=imported)  # type: ignore[arg-type]
    return outcome, conn, ctx


async def test_the_ingest_keeps_nothing_of_a_blocked_sender(monkeypatch: pytest.MonkeyPatch) -> None:
    outcome, conn, ctx = await _store(monkeypatch, method="unmatched")
    assert outcome == "blocked"
    assert not conn.sql("INSERT INTO crm.message") and not conn.sql("SET last_message_at") and not ctx.audit_events


@pytest.mark.parametrize(
    "case",
    [
        {"method": "sender"},
        {"method": "trip_token"},
        {"method": "reply_header"},
        {"method": "unmatched", "imported": True},
        {"method": "unmatched", "imported": True, "own": ID},
    ],
)
async def test_a_match_an_import_and_the_own_copy_win_over_a_block(
    monkeypatch: pytest.MonkeyPatch, case: dict[str, Any]
) -> None:
    outcome, conn, _ = await _store(monkeypatch, **case)
    assert outcome == "stored" and not conn.sql("FROM crm.blocked_sender")


async def test_a_client_erase_takes_a_block_of_their_address(monkeypatch: pytest.MonkeyPatch) -> None:
    async def nothing(*_: Any) -> None:
        return None

    monkeypatch.setattr(erase, "seal_for_client_erase", nothing)
    for dry_run, calls in ((True, []), (False, [(ID,)])):
        conn = ScriptedConn()
        await erase._traveler_prepare(tenant_ctx(conn), MailVault(), ID, dry_run=dry_run)  # type: ignore[arg-type]
        assert conn.sql("DELETE FROM crm.blocked_sender") == calls
