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
from app.members.directory import CognitoDirectory
from tests.tokens import PARTNER_ISSUER
from tests.unit.test_members import POOL, FakeIdp, raises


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
