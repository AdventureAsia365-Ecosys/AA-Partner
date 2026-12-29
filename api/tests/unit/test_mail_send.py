"""AA-945 send-as behind the dispatcher (scripted SQL, fake providers).

Card R: a revoked token holds the message ``held_reconnect``, disconnects the mailbox and its credential, alerts the
owners once through AA's system mail, and the client's message never goes through SES. Also: no mailbox -> held,
rejected -> failed, sent -> the Message-ID hash and the provider id; the nightly health check and the Test button;
reconnect re-queues held messages; the sender table covers every send path."""

from __future__ import annotations

import ast
import email
import email.policy
import uuid
from email.message import EmailMessage
from pathlib import Path
from typing import Any

import pytest

from app.jobs.queue import Job
from app.mail import health, senders, state, threads
from app.mail.parse import id_hash, parse
from app.mail.providers import Rejected, Transient
from app.mail.sender import MailSender
from app.mail.state import MailRuntime
from app.members.directory import MemoryDirectory
from app.members.mail import MemoryMailer
from app.portal.codes import CODE_MASK
from tests.unit.fakes import ScriptedConn
from tests.unit.mail_fakes import INGEST_DOMAIN, REVOKED, FakeProvider, MailVault, raw_mail, secret_blob
from tests.unit.slice_fakes import enc, system_ctx, tenant_ctx

MESSAGE = uuid.UUID("00000000-0000-4000-8000-00000000d001")
DISPATCH = uuid.UUID("00000000-0000-4000-8000-00000000d002")
MAILBOX = uuid.UUID("00000000-0000-4000-8000-00000000d003")
CREDENTIAL = uuid.UUID("00000000-0000-4000-8000-00000000d004")
CLIENT = uuid.UUID("00000000-0000-4000-8000-00000000d005")
CONV = uuid.UUID("00000000-0000-4000-8000-00000000d006")
APP = Path(__file__).resolve().parents[2] / "app"


def _message(**over: Any) -> dict[str, Any]:
    return {
        "message_id": MESSAGE,
        "status": "queued",
        "direction": "out",
        "channel_account_id": MAILBOX,
        "subject_enc": enc("message", "subject_enc", "Your Hoi An plan"),
        "body_enc": enc("message", "body_enc", "Dear Lan, here is the plan."),
        "conversation_id": CONV,
        "traveler_id": CLIENT,
        "trip_id": None,
        "mail_token": "ref000000001",
    } | over


def _mailbox(**over: Any) -> dict[str, Any]:
    return {
        "channel_account_id": MAILBOX,
        "kind": "gmail",
        "status": "connected",
        "address_enc": enc("channel_account", "address_enc", "hello@sunshine.example"),
        "credential_id": CREDENTIAL,
        "secret_enc": secret_blob(refresh_token="rt", address="hello@sunshine.example"),
        "owner_ok": True,
    } | over


def _conn(message: Any = None, mailbox: Any = None) -> ScriptedConn:
    conn = ScriptedConn()
    conn.on("FROM crm.message m JOIN crm.conversation c", _message() if message is None else message)
    conn.on("FROM crm.channel_account a LEFT JOIN", _mailbox() if mailbox is None else mailbox)
    conn.on("SELECT email_enc FROM crm.traveler", enc("traveler", "email_enc", "lan@example.test"))
    conn.on("SELECT display_name FROM crm.tenant", "Sunshine Travel")
    conn.on(
        "WHERE conversation_id = $1 AND direction = 'in'",
        {"message_id": uuid.uuid4(), "rfc_message_id_enc": enc("message", "x", "<p@x.t>")},
    )
    conn.on("SELECT cognito_iss, cognito_sub FROM crm.member", [])
    conn.on("RETURNING channel_account_id", MAILBOX)
    return conn


def _runtime(provider: FakeProvider, *, owners: bool = False) -> tuple[MailRuntime, MemoryMailer, MemoryDirectory]:
    mailer = MemoryMailer()
    directory = MemoryDirectory()
    runtime = MailRuntime(
        keys=object(),
        providers={"gmail": provider, "smtp": provider},
        mailer=mailer,  # type: ignore[arg-type]
        directory=directory,
        web_origin="https://partner.test",
    )
    return runtime, mailer, directory


@pytest.fixture(autouse=True)
def fake_vault(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.mail import health as health_module
    from app.mail import sender as sender_module

    monkeypatch.setattr(sender_module, "Vault", lambda keys, ctx: MailVault())
    monkeypatch.setattr(health_module, "Vault", lambda keys, ctx: MailVault())


@pytest.mark.asyncio
async def test_mailbox_of_a_member_who_left_never_sends() -> None:
    """AA-1441: a member's own mailbox whose member is no longer active fails the message; nothing is sent."""
    provider = FakeProvider()
    runtime, mailer, _ = _runtime(provider)
    conn = _conn(mailbox=_mailbox(owner_ok=False))
    assert await MailSender(runtime).send(system_ctx(conn), DISPATCH, "email", MESSAGE) == "send_failed"
    assert provider.sent == [] and mailer.sent == []
    (failed,) = conn.sql("SET status = 'failed'")
    assert failed == (MESSAGE, "member_inactive")
    assert conn.sql("held_reconnect") == []


@pytest.mark.asyncio
async def test_sent_through_the_agency_mailbox() -> None:
    provider = FakeProvider()
    runtime, mailer, _ = _runtime(provider)
    conn = _conn()
    assert await MailSender(runtime).send(system_ctx(conn), DISPATCH, "email", MESSAGE) == "sent"
    ((raw, secret, rcpt),) = provider.sent
    msg = email.message_from_bytes(raw, policy=email.policy.default)
    assert rcpt == ["lan@example.test"] and secret["refresh_token"] == "rt"
    assert msg["Subject"] == "Your Hoi An plan [ref:ref000000001]" and msg["In-Reply-To"] == "<p@x.t>"
    (sent,) = conn.sql("SET status = 'sent'")
    assert sent[0] == MESSAGE and len(sent[1]) == 32 and sent[3] == "gm-1"
    assert mailer.sent == []  # nothing through AA's SES


@pytest.mark.asyncio
async def test_a_portal_code_mail_gets_its_code_only_at_send_time() -> None:
    """AA-946 review S251: the stored code mail shows the code masked (the agency's Messages tab); the sender opens the
    sealed code on its otp_challenge row, puts it into the mail and clears it. An expired code is never sent."""
    otp = uuid.uuid4()
    masked = enc("message", "body_enc", f"Your code to open your trip page is {CODE_MASK}. It is valid for 10 minutes.")
    provider = FakeProvider()
    runtime, _, _ = _runtime(provider)
    conn = _conn(_message(body_enc=masked))
    conn.on("FROM crm.otp_challenge", {"otp_id": otp, "code_enc": enc("otp_challenge", "code_enc", "482913"),
                                        "expired": False})  # fmt: skip
    assert await MailSender(runtime).send(system_ctx(conn), DISPATCH, "email", MESSAGE) == "sent"
    ((raw, _, _),) = provider.sent
    text = email.message_from_bytes(raw, policy=email.policy.default).get_body(("plain",)).get_content()
    assert "is 482913. It is valid" in text and CODE_MASK not in text
    assert conn.sql("SET code_enc = NULL WHERE otp_id") == [(otp,)]
    stale = _conn(_message(body_enc=masked))
    stale.on("FROM crm.otp_challenge", {"otp_id": otp, "code_enc": None, "expired": True})
    late = FakeProvider()
    runtime, _, _ = _runtime(late)
    assert await MailSender(runtime).send(system_ctx(stale), DISPATCH, "email", MESSAGE) == "send_failed"
    assert late.sent == [] and stale.sql("SET status = 'failed'") == [(MESSAGE, "code_expired")]


@pytest.mark.asyncio
async def test_a_rotated_refresh_token_is_sealed_again() -> None:
    """Review S250: the refresh token a provider rotates on send or on the nightly check replaces the stored one."""
    new = {"refresh_token": "rt-2", "address": "hello@sunshine.example"}
    runtime, _, _ = _runtime(FakeProvider(rotated=new))
    conn = _conn()
    assert await MailSender(runtime).send(system_ctx(conn), DISPATCH, "email", MESSAGE) == "sent"
    (rotated,) = conn.sql("UPDATE crm.integration_credential SET secret_enc")
    assert rotated[0] == CREDENTIAL and rotated[1] == secret_blob(**new)
    health_conn = ScriptedConn().on("FROM crm.channel_account a JOIN", [_health_row()])
    health_conn.on("RETURNING channel_account_id", MAILBOX)
    assert dict(await health.run_agency(tenant_ctx(health_conn), runtime)) == {"ok": 1}
    assert health_conn.sql("UPDATE crm.integration_credential SET secret_enc")[0][1] == secret_blob(**new)
    # The Test button sends with the rotated token, not the one it read before the check.
    provider = FakeProvider(rotated=new)
    runtime, _, _ = _runtime(provider)
    button = (
        ScriptedConn().on("AND a.channel_account_id = $1", _health_row()).on("RETURNING channel_account_id", MAILBOX)
    )
    assert (await health.test_mailbox(tenant_ctx(button), runtime, MAILBOX, "minh@sunshine.example"))["test_mail_sent"]
    assert provider.sent[0][1]["refresh_token"] == "rt-2"
    # Nothing rotated: no write.
    runtime, _, _ = _runtime(FakeProvider())
    plain = _conn()
    await MailSender(runtime).send(system_ctx(plain), DISPATCH, "email", MESSAGE)
    assert plain.sql("SET secret_enc") == []


@pytest.mark.asyncio
async def test_card_r_revoked_token_holds_and_never_uses_ses(monkeypatch: pytest.MonkeyPatch) -> None:
    provider = FakeProvider(error=REVOKED)
    runtime, mailer, directory = _runtime(provider)
    owner_sub = directory.add("owner@sunshine.example")
    conn = _conn()
    conn.on(
        "SELECT cognito_iss, cognito_sub FROM crm.member", [{"cognito_iss": directory.issuer, "cognito_sub": owner_sub}]
    )
    ctx = system_ctx(conn)
    assert await MailSender(runtime).send(ctx, DISPATCH, "email", MESSAGE) == "held_reconnect"
    assert conn.sql("SET status = 'held_reconnect'") == [(MESSAGE, "auth_revoked")]
    assert conn.sql("UPDATE crm.channel_account SET status = 'disconnected'") == [(MAILBOX,)]
    assert conn.sql("UPDATE crm.integration_credential SET status = 'disconnected'") == [(CREDENTIAL, "auth_revoked")]
    # The only SES mail is the owner's alert; the client's text never reaches it.
    assert [m.kind for m in mailer.sent] == ["mailbox_disconnected"] and mailer.sent[0].to == "owner@sunshine.example"
    assert all("Dear Lan" not in m.text and "lan@example.test" != m.to for m in mailer.sent)
    # Already disconnected: no second alert.
    conn.on("RETURNING channel_account_id", None)
    assert await MailSender(runtime).send(system_ctx(conn), DISPATCH, "email", MESSAGE) == "held_reconnect"
    assert len(mailer.sent) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("message", "mailbox", "expected"),
    [
        (None, {"status": "disconnected"}, "held_reconnect"),
        ({"channel_account_id": None}, None, "held_reconnect"),
        ({"status": "sent"}, None, "no_message"),
        ({"traveler_id": None}, None, "no_message"),
    ],
)
async def test_holds_and_skips(message: Any, mailbox: Any, expected: str) -> None:
    runtime, _, _ = _runtime(FakeProvider())
    conn = _conn(_message(**message) if message else None, _mailbox(**mailbox) if mailbox else None)
    assert await MailSender(runtime).send(system_ctx(conn), DISPATCH, "email", MESSAGE) == expected


@pytest.mark.asyncio
async def test_rejected_transient_and_no_message() -> None:
    runtime, _, _ = _runtime(FakeProvider(error=Rejected("provider_rejected")))
    conn = _conn()
    assert await MailSender(runtime).send(system_ctx(conn), DISPATCH, "email", MESSAGE) == "send_failed"
    assert conn.sql("SET status = 'failed'") == [(MESSAGE, "provider_rejected")]
    runtime, _, _ = _runtime(FakeProvider(error=Transient("provider_unavailable")))
    with pytest.raises(Transient):
        await MailSender(runtime).send(system_ctx(_conn()), DISPATCH, "email", MESSAGE)
    assert await MailSender(runtime).send(system_ctx(_conn()), DISPATCH, "sms", MESSAGE) == "no_message"
    assert await MailSender(runtime).send(system_ctx(_conn()), DISPATCH, "email", None) == "no_message"
    no_address = _conn().on("SELECT email_enc FROM crm.traveler", None)
    assert await MailSender(runtime).send(system_ctx(no_address), DISPATCH, "email", MESSAGE) == "send_failed"


@pytest.mark.asyncio
async def test_reconnect_requeues_held_messages_with_fresh_jobs() -> None:
    conn = ScriptedConn()
    conn.on("UPDATE crm.message SET status = 'queued'", [{"message_id": MESSAGE}])
    conn.on("SELECT dispatch_id FROM crm.dispatch_queue", [{"dispatch_id": DISPATCH}])
    conn.on("UPDATE crm.dispatch_queue SET status = 'queued'", [{"dispatch_id": DISPATCH}])
    assert await state.mark_connected(tenant_ctx(conn), MAILBOX, CREDENTIAL) == 1
    (job,) = conn.sql("INSERT INTO crm.job")
    assert job[0] == "crm_dispatch" and job[2].startswith(f"crm_dispatch:{DISPATCH}:requeue:")
    assert await state.requeue_mailbox(tenant_ctx(ScriptedConn()), MAILBOX) == 0


def _health_row(**over: Any) -> dict[str, Any]:
    return {
        "channel_account_id": MAILBOX,
        "kind": "gmail",
        "status": "connected",
        "credential_id": CREDENTIAL,
        "address_enc": enc("channel_account", "address_enc", "hello@sunshine.example"),
        "secret_enc": secret_blob(refresh_token="rt", address="hello@sunshine.example"),
    } | over


@pytest.mark.asyncio
async def test_health_check_outcomes() -> None:
    for error, outcome in ((None, "ok"), (REVOKED, "auth_revoked"), (Transient("unreachable"), "unreachable")):
        runtime, _, _ = _runtime(FakeProvider(error=error))
        conn = ScriptedConn().on("FROM crm.channel_account a JOIN", [_health_row()])
        conn.on("RETURNING channel_account_id", MAILBOX)
        assert dict(await health.run_agency(tenant_ctx(conn), runtime)) == {outcome: 1}
    runtime = MailRuntime(keys=None)
    assert await health.check_row(tenant_ctx(), runtime, _health_row()) == "not_configured"


@pytest.mark.asyncio
async def test_health_job_over_agencies(monkeypatch: pytest.MonkeyPatch) -> None:
    from contextlib import asynccontextmanager

    from app.audit_export import registry
    from app.errors import Forbidden

    agencies = [type("A", (), {"tenant_id": uuid.uuid4()})() for _ in range(3)]

    async def fake_agencies(_pool: Any) -> list[Any]:
        return agencies

    calls = {"n": 0}

    @asynccontextmanager
    async def fake_tx(_pool: Any, tenant_id: Any, *, actor: str):  # noqa: ANN202
        calls["n"] += 1
        if calls["n"] == 2:
            raise Forbidden("tenant_locked")
        if calls["n"] == 3:
            raise RuntimeError("boom")
        yield system_ctx(ScriptedConn().on("FROM crm.channel_account a JOIN", []))

    monkeypatch.setattr(registry, "agencies", fake_agencies)
    monkeypatch.setattr(health, "system_tx", fake_tx)
    runtime, _, _ = _runtime(FakeProvider())
    result = await health.build_handler(runtime)(object(), Job("j", "crm_mail_health", {}, 1, 3))  # type: ignore[arg-type]
    assert result == {"agency_count": 1, "skipped_count": 1, "failed_count": 1}


@pytest.mark.asyncio
async def test_the_test_button_sends_from_the_mailbox_to_the_member() -> None:
    provider = FakeProvider()
    runtime, mailer, _ = _runtime(provider)
    conn = ScriptedConn().on("AND a.channel_account_id = $1", _health_row()).on("RETURNING channel_account_id", MAILBOX)
    conn.on("SELECT display_name FROM crm.tenant", "Sunshine Travel")
    result = await health.test_mailbox(tenant_ctx(conn), runtime, MAILBOX, "minh@sunshine.example")
    assert result == {"result": "ok", "check": "ok", "test_mail_sent": True}
    assert provider.sent[0][2] == ["minh@sunshine.example"] and mailer.sent == []
    failing = FakeProvider(error=Rejected("provider_rejected"))
    runtime, _, _ = _runtime(failing)
    failing.error = None
    original = failing.send

    async def rejecting(*a: Any, **k: Any) -> Any:
        raise Rejected("provider_rejected")

    failing.send = rejecting  # type: ignore[method-assign]
    result = await health.test_mailbox(tenant_ctx(conn), runtime, MAILBOX, "minh@sunshine.example")
    assert result["result"] == "failed" and result["check"] == "provider_rejected"
    failing.send = original  # type: ignore[method-assign]
    with pytest.raises(Exception, match="mailbox_not_found"):
        await health.test_mailbox(tenant_ctx(ScriptedConn()), runtime, MAILBOX, None)


@pytest.mark.asyncio
async def test_the_daily_health_schedule() -> None:
    from datetime import UTC, datetime

    pool = ScriptedConn().on("INSERT INTO crm.job", "job-1")
    early = health.DailyMailHealthSchedule(19, lambda: datetime(2026, 10, 25, 3, tzinfo=UTC))
    assert await early(pool) is None
    schedule = health.DailyMailHealthSchedule(19, lambda: datetime(2026, 10, 25, 20, tzinfo=UTC))
    assert await schedule(pool) == "job-1" and await schedule(pool) is None
    assert pool.sql("INSERT INTO crm.job")[0][2] == "crm_mail_health:schedule:2026-10-25"


def test_the_sender_table_covers_every_send_path() -> None:
    kinds = {row.path for row in senders.SENDERS}
    assert {row.sender_kind for row in senders.SENDERS} <= senders.SENDER_KINDS  # errata S247: no platform kind
    tree = ast.parse((APP / "members" / "mail.py").read_text(encoding="utf-8"))
    message_kinds = {
        kw.value.value
        for node in ast.walk(tree)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "Message"
        for kw in node.keywords
        if kw.arg == "kind" and isinstance(kw.value, ast.Constant)
    }
    assert message_kinds and message_kinds <= kinds
    # Every module that calls a provider's send is a row's module.
    senders_modules = {row.module for row in senders.SENDERS}
    for path in sorted((APP / "mail").rglob("*.py")):
        source = path.read_text(encoding="utf-8")
        if ".send(built.raw" in source:
            module = "app." + ".".join(path.relative_to(APP).with_suffix("").parts)
            assert module in senders_modules, module
    assert senders.table()["senders"][0]["sender_kind"] == "agency_mailbox"


# S252 live finding: Gmail's users.messages.send replaced the Message-ID the CRM generated (the client received
# <...@mail.gmail.com>), so a reply whose In-Reply-To is the delivered id did not match the stored hash and went to
# Unmatched. The CRM's own id now ends References, which providers keep and a reply carries on.
PROVIDER_ID = "<CAKnvzAQx-Q=WQ3_providerid@mail.gmail.com>"


def _delivered(raw: bytes, *, rewrites: bool) -> EmailMessage:
    """What the client receives: Gmail / Graph may put their own Message-ID on it, SMTP keeps ours."""
    msg = email.message_from_bytes(raw, policy=email.policy.default)
    if rewrites:
        del msg["Message-ID"]
        msg["Message-ID"] = PROVIDER_ID
    assert isinstance(msg, EmailMessage)
    return msg


def _client_reply(parent: EmailMessage, *, keep_references: bool = True) -> bytes:
    """A mail program's reply (RFC 5322 §3.6.4): In-Reply-To = the parent's Message-ID, References = the parent's
    References + its Message-ID; no trip tag in the subject, from someone who is not a client."""
    parent_id = str(parent["Message-ID"])
    references = f"{parent['References']} {parent_id}" if keep_references and parent["References"] else parent_id
    return raw_mail(
        sender="Spouse <spouse@example.test>",
        subject="Re: Your Hoi An plan",
        message_id="<reply-1@example.test>",
        in_reply_to=parent_id,
        references=references,
    )


async def _sent(kind: str, *, reply_to: bool = True) -> tuple[bytes, bytes]:
    provider = FakeProvider()
    runtime, _, _ = _runtime(provider)
    runtime.providers[kind] = provider
    conn = _conn(mailbox=_mailbox(kind=kind))
    if not reply_to:
        conn.on("WHERE conversation_id = $1 AND direction = 'in'", None)
    assert await MailSender(runtime).send(system_ctx(conn), DISPATCH, "email", MESSAGE) == "sent"
    ((raw, _secret, _rcpt),) = provider.sent
    (sent,) = conn.sql("SET status = 'sent'")
    return raw, sent[1]


@pytest.mark.parametrize("kind", ["gmail", "microsoft", "smtp"])
@pytest.mark.parametrize("rewrites", [False, True], ids=["id-kept", "id-replaced"])
@pytest.mark.parametrize("reply_to", [True, False], ids=["reply", "first-mail"])
@pytest.mark.asyncio
async def test_a_reply_threads_by_header_whatever_the_provider_does_to_our_message_id(
    kind: str, rewrites: bool, reply_to: bool
) -> None:
    raw, stored_hash = await _sent(kind, reply_to=reply_to)
    ours = email.message_from_bytes(raw, policy=email.policy.default)
    own_id = str(ours["Message-ID"])
    assert stored_hash == id_hash(own_id)
    # Our id ends References (after the client's mail we answer, when there is one).
    assert str(ours["References"]).split() == (["<p@x.t>", own_id] if reply_to else [own_id])
    reply = parse(_client_reply(_delivered(raw, rewrites=rewrites)), ingest_domain=INGEST_DOMAIN)
    assert stored_hash in reply.references_hashes
    # The threading lookup (hash = ANY(...)) finds A's conversation, before the token / sender / Unmatched rules.
    a_conversation = {"conversation_id": CONV, "trip_id": None, "traveler_id": CLIENT, "unlinked": False}
    conn = ScriptedConn().on(
        "FROM crm.message m JOIN crm.conversation c", lambda hashes: a_conversation if stored_hash in hashes else None
    )
    refs = list(reply.references_hashes)
    if reply.in_reply_to_hash and reply.in_reply_to_hash not in refs:
        refs.append(reply.in_reply_to_hash)
    found = await threads.thread(
        system_ctx(conn), reference_hashes=refs, trip_token=reply.trip_token, client_bidxs=[], sender_bidx=b"s"
    )
    assert (found.conversation_id, found.match_method) == (CONV, "reply_header")


@pytest.mark.parametrize("kind", ["gmail", "microsoft", "smtp"])
@pytest.mark.asyncio
async def test_in_reply_to_alone_threads_when_the_provider_kept_our_message_id(kind: str) -> None:
    """A mail program that sets only In-Reply-To (no References) threads when the Message-ID reached the client as we
    wrote it (SMTP; Gmail / Graph when they keep it): In-Reply-To = the Message-ID the CRM put on the raw message."""
    raw, stored_hash = await _sent(kind)
    reply = parse(_client_reply(_delivered(raw, rewrites=False), keep_references=False), ingest_domain=INGEST_DOMAIN)
    assert reply.in_reply_to_hash == stored_hash


@pytest.mark.asyncio
async def test_a_supplier_request_goes_to_the_suppliers_address() -> None:
    """AA-1069: a supplier request thread (no client, a supplier) is sent to the supplier's contact e-mail."""
    supplier = uuid.uuid4()
    provider = FakeProvider()
    runtime, _, _ = _runtime(provider)
    conn = _conn(message=_message(traveler_id=None, agency_supplier_id=supplier))
    conn.on("SELECT contact_email_enc FROM crm.agency_supplier",
            enc("agency_supplier", "contact_email_enc", "desk@lantern-air.example.test"))  # fmt: skip
    assert await MailSender(runtime).send(system_ctx(conn), DISPATCH, "email", MESSAGE) == "sent"
    assert provider.sent[0][2] == ["desk@lantern-air.example.test"]
    assert not conn.sql("SELECT email_enc FROM crm.traveler")


@pytest.mark.asyncio
async def test_a_supplier_without_an_address_fails_the_message() -> None:
    provider = FakeProvider()
    runtime, _, _ = _runtime(provider)
    conn = _conn(message=_message(traveler_id=None, agency_supplier_id=uuid.uuid4()))
    assert await MailSender(runtime).send(system_ctx(conn), DISPATCH, "email", MESSAGE) == "send_failed"
    assert conn.sql("SET status = 'failed'")[0][1] == "no_supplier_address" and provider.sent == []
