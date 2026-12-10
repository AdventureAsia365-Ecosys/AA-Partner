"""AA-1397 (root ADR 0006b amendment A2): the authenticator reset of an agency member.

- :func:`app.members.authenticator.reset`: the owner's and AA support's reset (checks, Cognito call, sign-out, notice
  mail, one audit row per decided attempt); never oneself; a member of another agency is not found (the row is read
  in the agency's own transaction; the RLS side runs on PostgreSQL in
  tests/integration/test_aa1397_authenticator_reset.py).
- :meth:`app.members.directory.CognitoDirectory.reset_authenticator`: ``AdminDeleteSoftwareToken`` on the account
  found by ``sub`` (Cognito refuses TOTP off with ``AdminSetUserMFAPreference`` while the pool requires MFA), and its
  error mapping.
- the member's own replacement record (``POST /crm/v1/audit/authenticator-reset``) and the notice mail.
"""

from __future__ import annotations

import uuid
from typing import Any

import pytest

from app import audit_log
from app.errors import Conflict, Forbidden, Invalid, NotFound, Unavailable
from app.mail_roles import KIND_ROLES
from app.members import authenticator, recovery
from app.members.directory import GONE, RESET, CognitoDirectory, MemoryDirectory, ResetFailed
from app.members.mail import MemoryMailer, authenticator_reset_message
from tests.tokens import PARTNER_ISSUER
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import MEMBER, OTHER_MEMBER, tenant_ctx

POOL = "us-west-1_TESTPARTN"
TICKET_IDS = ("ticket:SUP-7",)


def _member(status: str = "active", iss: str = PARTNER_ISSUER, sub: str | None = "s-1") -> dict[str, Any]:
    return {"member_id": OTHER_MEMBER, "status": status, "cognito_iss": iss, "cognito_sub": sub}


def _conn(row: dict[str, Any] | None = None) -> ScriptedConn:
    conn = ScriptedConn().on("SELECT display_name FROM crm.tenant", "Juniper Coast Tours")
    if row is not None:
        conn.on("FROM crm.member WHERE member_id = $1", row)
    return conn


def _directory() -> MemoryDirectory:
    directory = MemoryDirectory(PARTNER_ISSUER)
    directory.accounts["mai@juniper.example"] = {"sub": "s-1", "status": "CONFIRMED"}
    return directory


def _last(ctx: Any) -> tuple[str, str, str | None]:
    event = ctx.audit_events[-1]
    return event.action, event.outcome, event.reason


def _rows(ctx: Any) -> list[tuple[str, str, str | None]]:
    return [(e.action, e.outcome, e.reason) for e in ctx.audit_events]


@pytest.mark.asyncio
async def test_the_owner_resets_a_member_signs_them_out_and_tells_them() -> None:
    ctx = tenant_ctx(_conn(_member()))
    directory, mailer = _directory(), MemoryMailer()
    out = await authenticator.reset(ctx, directory, mailer, OTHER_MEMBER, by="by_owner", actor_member_id=MEMBER)
    assert out == {"member_id": str(OTHER_MEMBER), "authenticator": "reset", "signed_out": True, "notified": True}
    assert directory.mfa_reset == ["s-1"] and directory.signed_out == ["s-1"]
    assert directory.accounts["mai@juniper.example"]["status"] == "CONFIRMED"  # the password is never touched
    # AA-1399: the CRM revocation of the person (every agency), then the sign-out outcome on its own row.
    assert ctx.conn.sql("INSERT INTO crm.session_revocation") == [(PARTNER_ISSUER, "s-1")]
    assert _rows(ctx) == [
        ("member_mfa_reset", "allowed", "by_owner"),
        ("member_sessions_end", "allowed", "signed_out_everywhere"),
    ]
    [mail] = mailer.sent
    assert mail.to == "mai@juniper.example" and mail.kind == "authenticator_reset_notice"
    assert "the owner of Juniper Coast Tours" in mail.text and "chủ đại lý Juniper Coast Tours" in mail.text


@pytest.mark.asyncio
async def test_an_owner_never_resets_their_own_authenticator() -> None:
    ctx = tenant_ctx(_conn({**_member(), "member_id": MEMBER}))
    directory = _directory()
    with pytest.raises(Forbidden) as exc:
        await authenticator.reset(ctx, directory, None, MEMBER, by="by_owner", actor_member_id=MEMBER)
    assert exc.value.code == "self_reset" and directory.mfa_reset == []
    assert _last(ctx) == ("member_mfa_reset", "denied", "self_reset")


@pytest.mark.asyncio
async def test_a_member_of_another_agency_is_not_found() -> None:
    """The member row is read in the caller's agency (RLS): another agency's member id finds no row."""
    ctx = tenant_ctx(_conn(None))
    directory = _directory()
    with pytest.raises(NotFound) as exc:
        await authenticator.reset(ctx, directory, None, uuid.UUID(int=7), by="by_owner", actor_member_id=MEMBER)
    assert exc.value.code == "member_not_found" and directory.mfa_reset == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("row", "directory_on", "error", "code"),
    [
        ({"status": "disabled"}, True, Conflict, "member_not_active"),  # the owner: an active member only
        ({"status": "invited"}, True, Conflict, "member_not_active"),
        ({"iss": "https://cognito-idp.example.test/other"}, True, Conflict, "not_partner_account"),
        ({"sub": None}, True, Conflict, "not_partner_account"),
        ({}, False, Unavailable, "directory_not_configured"),
    ],
)
async def test_refusals_leave_a_denied_row_and_call_nothing(
    row: dict[str, Any], directory_on: bool, error: type, code: str
) -> None:
    ctx = tenant_ctx(_conn(_member(**row)))
    directory = _directory()
    with pytest.raises(error) as exc:
        await authenticator.reset(
            ctx, directory if directory_on else None, None, OTHER_MEMBER, by="by_owner", actor_member_id=MEMBER
        )
    assert exc.value.code == code and directory.mfa_reset == []
    assert _last(ctx) == ("member_mfa_reset", "denied", code)
    assert ctx.conn.sql("crm.session_revocation") == []  # a refused reset ends no session


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("raised", "code", "status"),
    [
        (Unavailable("reset_not_configured"), "reset_not_configured", 503),
        (ResetFailed("reset_failed"), "reset_failed", 502),
    ],
)
async def test_cognito_refusals_are_recorded(raised: Exception, code: str, status: int) -> None:
    class Refusing(MemoryDirectory):
        async def reset_authenticator(self, sub: str) -> str:
            raise raised

    ctx = tenant_ctx(_conn(_member()))
    with pytest.raises(type(raised)) as exc:
        await authenticator.reset(
            ctx, Refusing(PARTNER_ISSUER), None, OTHER_MEMBER, by="by_owner", actor_member_id=MEMBER
        )
    assert exc.value.code == code and exc.value.status_code == status
    assert _last(ctx) == ("member_mfa_reset", "denied", code)


@pytest.mark.asyncio
async def test_a_gone_account_and_a_failed_notice() -> None:
    gone_ctx = tenant_ctx(_conn(_member(sub="s-gone")))
    with pytest.raises(NotFound) as exc:
        await authenticator.reset(gone_ctx, _directory(), None, OTHER_MEMBER, by="by_owner", actor_member_id=MEMBER)
    assert exc.value.code == "account_not_found"
    assert _last(gone_ctx) == ("member_mfa_reset", "denied", "account_gone")

    class BrokenMailer(MemoryMailer):
        async def send(self, message: Any) -> str:
            raise RuntimeError("ses down")

    class NoSignOut(MemoryDirectory):
        async def global_sign_out(self, sub: str) -> None:
            raise RuntimeError("cognito down")

    directory = NoSignOut(PARTNER_ISSUER)
    directory.accounts["mai@juniper.example"] = {"sub": "s-1", "status": "CONFIRMED"}
    ctx = tenant_ctx(_conn(_member()))
    out = await authenticator.reset(ctx, directory, BrokenMailer(), OTHER_MEMBER, by="by_owner", actor_member_id=MEMBER)
    assert out["authenticator"] == "reset" and out["signed_out"] is False and out["notified"] is False
    # AA-1399: Cognito did not sign the person out, but the CRM revocation holds: the row says so.
    assert ctx.conn.sql("INSERT INTO crm.session_revocation") == [(PARTNER_ISSUER, "s-1")]
    assert _rows(ctx)[-2:] == [
        ("member_mfa_reset", "allowed", "by_owner"),
        ("member_sessions_end", "allowed", "crm_sessions_only"),
    ]


@pytest.mark.asyncio
async def test_aa_support_resets_with_the_ticket_on_the_row(monkeypatch: pytest.MonkeyPatch) -> None:
    from contextlib import asynccontextmanager

    from app.tenancy import SystemContext

    ctx = SystemContext(conn=_conn(_member()), tenant_id=uuid.UUID(int=1), actor="platform:staff-1")

    @asynccontextmanager
    async def fake_platform_tx(pool: Any, tenant_id: Any, **_: Any):
        yield ctx

    monkeypatch.setattr(recovery, "platform_tx", fake_platform_tx)
    directory, mailer = _directory(), MemoryMailer()
    out = await recovery.reset_member_authenticator(
        object(),  # type: ignore[arg-type]
        uuid.UUID(int=1),
        OTHER_MEMBER,
        staff_sub="staff-1",
        directory=directory,
        mailer=mailer,
        ticket_ref="SUP-7",
    )
    assert out["authenticator"] == "reset" and directory.mfa_reset == ["s-1"]
    reset_row, end_row = ctx.audit_events
    assert (reset_row.action, reset_row.outcome, reset_row.reason) == ("member_mfa_reset", "allowed", "by_aa_support")
    assert tuple(reset_row.object_ids) == TICKET_IDS
    assert (end_row.action, end_row.reason, tuple(end_row.object_ids)) == (
        "member_sessions_end",
        "signed_out_everywhere",
        TICKET_IDS,
    )
    assert "Adventure Asia support" in mailer.sent[0].text


@pytest.mark.asyncio
@pytest.mark.parametrize(("status", "reset"), [("disabled", True), ("invited", False)])
async def test_aa_support_also_resets_a_removed_member(status: str, reset: bool) -> None:
    """AA-1399: a removed member who lost the phone is helped by AA support (the owner cannot: not on the team any
    more); a member who never joined has no account to reset."""
    from app.tenancy import SystemContext

    ctx = SystemContext(conn=_conn(_member(status=status)), tenant_id=uuid.UUID(int=1), actor="platform:staff-1")
    directory = _directory()
    if reset:
        out = await authenticator.reset(ctx, directory, None, OTHER_MEMBER, by="by_aa_support")
        assert out["authenticator"] == "reset" and directory.mfa_reset == ["s-1"] and directory.signed_out == ["s-1"]
        assert _rows(ctx)[0] == ("member_mfa_reset", "allowed", "by_aa_support")
        return
    with pytest.raises(Conflict) as exc:
        await authenticator.reset(ctx, directory, None, OTHER_MEMBER, by="by_aa_support")
    assert exc.value.code == "member_not_active" and directory.mfa_reset == []


@pytest.mark.asyncio
async def test_self_is_never_a_reset_origin() -> None:
    with pytest.raises(ValueError, match="unknown reset origin"):
        await authenticator.reset(tenant_ctx(_conn(_member())), _directory(), None, OTHER_MEMBER, by="self")


@pytest.mark.asyncio
async def test_unknown_origin_is_a_programming_error() -> None:
    with pytest.raises(ValueError):
        await authenticator.reset(tenant_ctx(_conn(_member())), _directory(), None, OTHER_MEMBER, by="by_magic")


class FakeIdp:
    def __init__(self, users: list[dict[str, Any]], error: Exception | None = None) -> None:
        self.users = users
        self.error = error
        self.calls: list[tuple[str, dict[str, Any]]] = []

    def list_users(self, **kw: Any) -> dict[str, Any]:
        self.calls.append(("list_users", kw))
        return {"Users": self.users}

    def admin_delete_software_token(self, **kw: Any) -> None:
        self.calls.append(("admin_delete_software_token", kw))
        if self.error is not None:
            raise self.error


class ClientError(Exception):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.response = {"Error": {"Code": code, "Message": "do not log me"}}


@pytest.mark.asyncio
async def test_cognito_reset_deletes_the_software_token_of_the_account_of_the_sub() -> None:
    idp = FakeIdp([{"Username": "internal-name", "Attributes": [{"Name": "sub", "Value": "s-1"}]}])
    directory = CognitoDirectory(POOL, PARTNER_ISSUER, client=idp)
    assert await directory.reset_authenticator("s-1") == RESET
    assert idp.calls[0] == ("list_users", {"UserPoolId": POOL, "Filter": 'sub = "s-1"', "Limit": 2})
    assert idp.calls[1] == ("admin_delete_software_token", {"UserPoolId": POOL, "Username": "internal-name"})
    assert await CognitoDirectory(POOL, PARTNER_ISSUER, client=FakeIdp([])).reset_authenticator("s-1") == GONE


@pytest.mark.asyncio
async def test_cognito_reset_error_mapping() -> None:
    user = [{"Username": "internal-name"}]
    denied = CognitoDirectory(POOL, PARTNER_ISSUER, client=FakeIdp(user, ClientError("AccessDeniedException")))
    with pytest.raises(Unavailable) as exc:
        await denied.reset_authenticator("s-1")
    assert exc.value.code == "reset_not_configured" and "do not log me" not in str(exc.value.body())
    other = CognitoDirectory(POOL, PARTNER_ISSUER, client=FakeIdp(user, ClientError("InternalErrorException")))
    with pytest.raises(ResetFailed) as failed:
        await other.reset_authenticator("s-1")
    assert failed.value.code == "reset_failed" and failed.value.status_code == 502
    gone = CognitoDirectory(POOL, PARTNER_ISSUER, client=FakeIdp(user, ClientError("UserNotFoundException")))
    assert await gone.reset_authenticator("s-1") == GONE
    # No authenticator registered (never enrolled, or reset already): the next sign-in enrols one anyway.
    none = CognitoDirectory(POOL, PARTNER_ISSUER, client=FakeIdp(user, ClientError("ResourceNotFoundException")))
    assert await none.reset_authenticator("s-1") == RESET


@pytest.mark.asyncio
async def test_memory_directory_reset() -> None:
    directory = _directory()
    assert await directory.reset_authenticator("s-1") == RESET and directory.mfa_reset == ["s-1"]
    assert await directory.reset_authenticator("nobody") == GONE


def test_a_member_s_own_reset_is_recorded_on_their_own_row() -> None:
    ctx = tenant_ctx(ScriptedConn())
    assert audit_log.record_authenticator_reset(ctx, "reset") == {"recorded": True}
    assert _last(ctx) == ("member_mfa_reset", "allowed", "self")
    assert ctx.audit_events[-1].object_id == str(MEMBER)
    audit_log.record_authenticator_reset(ctx, "confirm_again")
    assert _last(ctx) == ("member_mfa_reset", "denied", "confirm_again")
    audit_log.record_authenticator_reset(ctx, "wrong_code")
    assert _last(ctx) == ("member_mfa_reset", "denied", "wrong_code")
    with pytest.raises(Invalid):
        audit_log.record_authenticator_reset(ctx, "changed")


def test_the_notice_mail_is_bilingual_names_who_and_carries_no_link() -> None:
    owner = authenticator_reset_message("mai@juniper.example", agency="Juniper Coast Tours", by="by_owner")
    support = authenticator_reset_message("mai@juniper.example", agency="Juniper Coast Tours", by="by_aa_support")
    assert owner.kind == support.kind == "authenticator_reset_notice"
    assert "reset by the owner of Juniper Coast Tours" in owner.text and "Adventure Asia support" in support.text
    assert "Ứng dụng xác thực" in owner.text and "http" not in owner.text
    assert KIND_ROLES["authenticator_reset_notice"] == "agency"
    assert set(authenticator.RESET_REASONS) == {"by_owner", "by_aa_support", "self"}
