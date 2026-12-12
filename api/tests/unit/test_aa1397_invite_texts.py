"""AA-1397: the invitation mail and the claim answer tell the truth for a new, an existing and a claimed account, and
name the agency and the role (split from ``test_members.py``, which is at its size baseline)."""

from __future__ import annotations

from typing import Any

import pytest

from app.members import invitations
from app.members.directory import MemoryDirectory
from app.members.mail import invitation_message
from tests.tokens import PARTNER_ISSUER
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import TENANT, FakeVault, fake_tx
from tests.unit.test_members import NOW, TOKEN, _invitation, _system


@pytest.fixture
def vault(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(invitations, "Vault", lambda keys, ctx: FakeVault())


@pytest.mark.asyncio
async def test_claim_answers_name_the_agency_and_the_role(monkeypatch: pytest.MonkeyPatch, vault: None) -> None:
    """AA-1397: the join pages name the agency and the role, for a new and for an existing account."""
    conn = ScriptedConn().on("SELECT display_name FROM crm.tenant", "Harbour Test Travel")
    monkeypatch.setattr(invitations, "invitation_tx", fake_tx(_system(conn), _invitation(role="assistant")))
    directory = MemoryDirectory(PARTNER_ISSUER)
    created = await invitations.claim(conn, object(), directory, TOKEN)  # type: ignore[arg-type]
    assert created.body()["agency"] == "Harbour Test Travel" and created.body()["role"] == "assistant"
    assert conn.sql("SELECT display_name FROM crm.tenant") == [(TENANT,)]
    existing_conn = ScriptedConn()  # no label (agency renamed away): the answer leaves "agency" out
    monkeypatch.setattr(invitations, "invitation_tx", fake_tx(_system(existing_conn), _invitation()))
    known = MemoryDirectory(PARTNER_ISSUER)
    known.add("lan@agency.example")
    existing = await invitations.claim(existing_conn, object(), known, TOKEN)  # type: ignore[arg-type]
    assert existing.state == "existing" and "agency" not in existing.body() and existing.body()["role"] == "agent"
    assert "account" not in existing.body()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "expected"),
    [("CONFIRMED", "set_up"), ("FORCE_CHANGE_PASSWORD", "not_set_up"), (None, None)],
)
async def test_claim_again_says_whether_the_account_was_set_up(
    monkeypatch: pytest.MonkeyPatch, vault: None, status: str | None, expected: str | None
) -> None:
    """AA-1397: "its account is set up" was said even when the person never chose a password. The answer to a claimed
    invitation now reads the account's state; unknown (no account) leaves "account" out."""
    directory = MemoryDirectory(PARTNER_ISSUER)
    sub = directory.add("lan@agency.example", status=status) if status else "gone-sub"
    conn = ScriptedConn().on("SELECT display_name FROM crm.tenant", "Harbour Test Travel")
    monkeypatch.setattr(invitations, "invitation_tx", fake_tx(_system(conn), _invitation("claimed", sub=sub)))
    again = await invitations.claim(conn, object(), directory, TOKEN)  # type: ignore[arg-type]
    assert again.state == "already_claimed" and again.account == expected
    assert again.body().get("account") == expected and again.body()["agency"] == "Harbour Test Travel"
    assert directory.reissued == []


@pytest.mark.asyncio
async def test_claim_again_survives_a_directory_failure(monkeypatch: pytest.MonkeyPatch, vault: None) -> None:
    class Broken(MemoryDirectory):
        async def account_state(self, sub: str) -> Any:
            raise RuntimeError("directory down")

    conn = ScriptedConn()
    monkeypatch.setattr(invitations, "invitation_tx", fake_tx(_system(conn), _invitation("claimed", sub="s-1")))
    again = await invitations.claim(conn, object(), Broken(PARTNER_ISSUER), TOKEN)  # type: ignore[arg-type]
    assert again.state == "already_claimed" and again.account is None and "account" not in again.body()


def test_invitation_mail_words_both_cases_and_both_ways_back_in() -> None:
    inv = invitation_message("x@y.io", agency="Sen Vàng", role="assistant", link="https://p/join?t=abc", expires_at=NOW)
    # True for a new address and for one that already has an account (another agency, or removed earlier),
    # with both ways back in, in both languages; never "you will get a one-time password" as a promise to everyone.
    assert "New to AA Partner? That page shows a one-time sign-in password." in inv.text
    assert "Already have an AA Partner account with this address" in inv.text
    assert "That page shows no password" in inv.text
    assert 'Choose "Forgot your password?" on the sign-in page' in inv.text
    assert "Lost your authenticator app? Ask the owner of Sen Vàng or Adventure Asia support" in inv.text
    assert "You will get a one-time sign-in password" not in inv.text
    assert "Quên mật khẩu?" in inv.text and "Mất ứng dụng xác thực?" in inv.text
    assert "Trang đó sẽ không hiện mật khẩu" in inv.text
