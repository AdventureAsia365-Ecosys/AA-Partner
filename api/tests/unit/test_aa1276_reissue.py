"""AA-1276 (root ADR 0006f amendment A2): a new invitation to an account that never finished its first sign-in and
that nothing else needs never makes Cognito e-mail a temporary password. ``CognitoDirectory.create_or_find`` deletes
that never-signed-in account and creates it again with the first claim's ``AdminCreateUser`` SUPPRESS (both calls on
the allow-list); the new account has a new sub. An account another live invitation still needs (or a check that cannot
answer) is kept, sub and all, with RESEND. Races: gone before the delete is created anyway; made again by another claim
between the delete and the create is 503, never a second delete. Fake Cognito only.
"""

from __future__ import annotations

from typing import Any

import pytest

from app.errors import Unavailable
from app.members import invitations
from app.members.directory import Account, CognitoDirectory, MemoryDirectory
from tests.tokens import PARTNER_ISSUER
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import FakeVault, fake_tx
from tests.unit.test_members import INV, POOL, TOKEN, FakeIdp, _invitation, _system, raises


@pytest.fixture
def fake_vault(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(invitations, "Vault", lambda keys, ctx: FakeVault())


@pytest.mark.asyncio
async def test_cognito_directory_makes_a_never_signed_in_account_again_and_mails_nothing() -> None:
    """AA-1276 (root ADR 0006f amendment A2): an existing FORCE_CHANGE_PASSWORD account is deleted and created again
    with SUPPRESS and a new temporary password (both calls on the allow-list); never RESEND, which made Cognito mail
    its own temporary-password e-mail. The new account has a new sub."""
    pending = {
        "Username": "u-1",
        "UserStatus": "FORCE_CHANGE_PASSWORD",
        "Attributes": [{"Name": "sub", "Value": "s-old"}, {"Name": "email", "Value": "e@x.io"}],
    }
    idp = FakeIdp(exists=pending, sub="s-remade")
    account = await CognitoDirectory(POOL, PARTNER_ISSUER, client=idp).create_or_find("e@x.io", still_needed=_free)
    assert account.sub == "s-remade" and account.temporary_password and account.reissued
    names = [name for name, _ in idp.calls]
    assert names == ["admin_create_user", "list_users", "admin_delete_user", "admin_create_user"]
    assert idp.calls[2][1] == {"UserPoolId": POOL, "Username": "u-1"}
    name, kw = idp.calls[-1]
    assert kw == {
        "UserPoolId": POOL,
        "Username": "e@x.io",
        "UserAttributes": [{"Name": "email", "Value": "e@x.io"}, {"Name": "email_verified", "Value": "true"}],
        "TemporaryPassword": account.temporary_password,
        "MessageAction": "SUPPRESS",
    }


@pytest.mark.asyncio
async def test_cognito_directory_make_again_races() -> None:
    """Gone before the delete: created anyway. Made again by another claim between delete and create: 503, never a
    second delete."""
    sub = [{"Name": "sub", "Value": "s-old"}]
    pending = {"Username": "u-1", "UserStatus": "FORCE_CHANGE_PASSWORD", "Attributes": sub}

    class GoneFirst(FakeIdp):
        def admin_delete_user(self, **kw: Any) -> None:
            self.calls.append(("admin_delete_user", kw))
            self.exists = None
            raise self.exceptions.UserNotFoundException()

    gone = GoneFirst(exists=pending, sub="s-remade")
    remade = await CognitoDirectory(POOL, PARTNER_ISSUER, client=gone).create_or_find("e@x.io", still_needed=_free)
    assert remade.sub == "s-remade"

    class Raced(FakeIdp):
        def admin_delete_user(self, **kw: Any) -> None:
            self.calls.append(("admin_delete_user", kw))  # deleted, but another claim made it again at once

    raced = Raced(exists=pending)
    with raises(Unavailable, "directory_unavailable"):
        await CognitoDirectory(POOL, PARTNER_ISSUER, client=raced).create_or_find("e@x.io", still_needed=_free)
    assert [name for name, _ in raced.calls].count("admin_delete_user") == 1


@pytest.mark.asyncio
async def test_cognito_directory_keeps_an_account_another_invitation_still_needs() -> None:
    """AA-1276 (review): the sub of a never-signed-in account is bound to another live invitation (or the check could
    not tell): never deleted; RESEND gives it a new temporary password and keeps the sub (Cognito mails it, as
    before)."""
    pending = {
        "Username": "u-1",
        "UserStatus": "FORCE_CHANGE_PASSWORD",
        "Attributes": [{"Name": "sub", "Value": "s-old"}, {"Name": "email", "Value": "e@x.io"}],
    }
    for still_needed in (_needed, None):
        idp = FakeIdp(exists=pending)
        account = await CognitoDirectory(POOL, PARTNER_ISSUER, client=idp).create_or_find(
            "e@x.io", still_needed=still_needed
        )
        assert account.sub == "s-old" and account.temporary_password and account.reissued
        assert [name for name, _ in idp.calls] == ["admin_create_user", "list_users", "admin_create_user"]
        assert idp.calls[-1][1] == {
            "UserPoolId": POOL,
            "Username": "e@x.io",
            "TemporaryPassword": account.temporary_password,
            "MessageAction": "RESEND",
            "DesiredDeliveryMediums": ["EMAIL"],
        }


async def _free(sub: str) -> bool:
    assert sub == "s-old"
    return False


async def _needed(sub: str) -> bool:
    return True


@pytest.mark.asyncio
async def test_a_new_invitation_to_an_account_never_signed_in_gives_a_new_temporary_password(
    monkeypatch: pytest.MonkeyPatch, fake_vault: None
) -> None:
    """S263 (live, Dev): the first claim's password was never seen and the account stayed in FORCE_CHANGE_PASSWORD.
    A new invitation to that address used to answer 409 account_setup_pending; now it re-issues a password."""
    conn = ScriptedConn()
    ctx = _system(conn)
    pending_setup = MemoryDirectory(PARTNER_ISSUER)
    sub = pending_setup.add("lan@agency.example", status="FORCE_CHANGE_PASSWORD")
    monkeypatch.setattr(invitations, "invitation_tx", fake_tx(ctx, _invitation()))
    asked: list[str] = []
    recorded: list[str] = []
    claimed = await invitations.claim(
        conn,  # type: ignore[arg-type]
        object(),  # type: ignore[arg-type]
        pending_setup,
        TOKEN,
        still_needed=_free_asking(asked),
        replaced_record=_recording(recorded),
    )
    assert claimed.state == "created" and claimed.temporary_password
    assert claimed.temporary_password == pending_setup.accounts["lan@agency.example"]["password"]
    # AA-1276: nothing else needs the never-signed-in account: it is made again (a new sub, nothing mailed); the claim
    # binds the new sub.
    remade = pending_setup.accounts["lan@agency.example"]["sub"]
    assert asked == [sub] and pending_setup.reissued == [sub] and remade != sub and len(pending_setup.accounts) == 1
    assert pending_setup.resent == []
    assert conn.sql("SET status = 'claimed'") == [(INV, PARTNER_ISSUER, remade)]
    # AA-1276 (re-review): the record says the account was deleted and made again, not "password reissued", and the
    # delete of the old sub is recorded in the agencies of its invitations.
    assert ctx.audit_events[-1].reason == "account_made_again" and recorded == [sub]


@pytest.mark.asyncio
async def test_a_new_invitation_keeps_an_account_another_live_invitation_still_needs(
    monkeypatch: pytest.MonkeyPatch, fake_vault: None
) -> None:
    """AA-1276 (review): a never-signed-in account another live invitation is bound to (the same person's Content studio
    invitation, or another agency's) is never deleted: the claim keeps it and its sub (RESEND), so both invitations can
    be accepted after one sign-in. The default check (app.members.accounts.need_check) that cannot read the database
    (a scripted connection here) answers unknown and keeps it too."""
    for still_needed in (_bound_elsewhere, None):
        conn = ScriptedConn()
        ctx = _system(conn)
        directory = MemoryDirectory(PARTNER_ISSUER)
        sub = directory.add("lan@agency.example", status="FORCE_CHANGE_PASSWORD")
        monkeypatch.setattr(invitations, "invitation_tx", fake_tx(ctx, _invitation()))
        recorded: list[str] = []
        claimed = await invitations.claim(
            conn,  # type: ignore[arg-type]
            object(),  # type: ignore[arg-type]
            directory,
            TOKEN,
            still_needed=still_needed,
            replaced_record=_recording(recorded),
        )
        account = directory.accounts["lan@agency.example"]
        assert claimed.state == "created" and claimed.temporary_password == account["password"]
        assert account["sub"] == sub and directory.resent == [sub] and directory.reissued == []
        assert conn.sql("SET status = 'claimed'") == [(INV, PARTNER_ISSUER, sub)]
        assert ctx.audit_events[-1].reason == "account_password_reissued" and recorded == []  # kept: nothing deleted


def _free_asking(asked: list[str]) -> Any:
    async def check(sub: str) -> bool:
        asked.append(sub)
        return False

    return check


async def _bound_elsewhere(sub: str) -> bool:
    return True


def _recording(into: list[str]) -> Any:
    async def record(old_sub: str) -> None:
        into.append(old_sub)

    return record


@pytest.mark.asyncio
async def test_the_claim_reason_tells_a_kept_account_from_one_made_again() -> None:
    """AA-1276 (re-review, root ADR 0006b amendment A1 decision 2): a kept account (RESEND, same sub) and one deleted
    and made again (a new sub) never share an audit reason; only the made-again account names the deleted sub. Both
    directories agree."""
    for directory in (MemoryDirectory(PARTNER_ISSUER), None):
        pending = {
            "Username": "u-1",
            "UserStatus": "FORCE_CHANGE_PASSWORD",
            "Attributes": [{"Name": "sub", "Value": "s-old"}, {"Name": "email", "Value": "e@x.io"}],
        }
        if directory is not None:
            directory.accounts["e@x.io"] = {"sub": "s-old", "status": "FORCE_CHANGE_PASSWORD", "modified": None}
            kept = await directory.create_or_find("e@x.io", still_needed=_needed)
            remade = await directory.create_or_find("e@x.io", still_needed=_free)
        else:
            kept = await CognitoDirectory(POOL, PARTNER_ISSUER, client=FakeIdp(exists=pending)).create_or_find(
                "e@x.io", still_needed=_needed
            )
            remade = await CognitoDirectory(
                POOL, PARTNER_ISSUER, client=FakeIdp(exists=pending, sub="s-remade")
            ).create_or_find("e@x.io", still_needed=_free)
        assert kept.sub == "s-old" and kept.replaced is None
        assert remade.sub != "s-old" and remade.replaced == "s-old"
        assert invitations.claim_reason(kept) == "account_password_reissued"
        assert invitations.claim_reason(remade) == "account_made_again"
    created = Account(sub="s-new", temporary_password="x")
    assert invitations.claim_reason(created) == "account_created"
    assert invitations.claim_reason(Account(sub="s-own", temporary_password=None)) == "account_existing"
    assert {"account_created", "account_existing", "account_password_reissued", "account_made_again"} == set(
        invitations.CLAIM_REASONS
    )


@pytest.mark.asyncio
async def test_the_default_record_of_a_made_again_account_goes_to_the_clean_up_module(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Without a given record, the claim asks app.members.accounts.record_made_again for the deleted (iss, sub); a kept
    account records nothing."""
    from app.members import accounts

    seen: list[Any] = []

    async def fake_record(pool: Any, identity: Any) -> int:
        seen.append((pool, identity))
        return 1

    monkeypatch.setattr(accounts, "record_made_again", fake_record)
    directory = MemoryDirectory(PARTNER_ISSUER)
    pool = object()
    await invitations.record_replaced(pool, directory, Account(sub="s-k", temporary_password="x", reissued=True), None)  # type: ignore[arg-type]
    assert seen == []
    remade = Account(sub="s-new", temporary_password="x", reissued=True, replaced="s-old")
    await invitations.record_replaced(pool, directory, remade, None)  # type: ignore[arg-type]
    assert seen == [(pool, (PARTNER_ISSUER, "s-old"))]
