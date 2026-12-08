"""AA-1384 (S308; business owner decision D16) — role mailboxes of the AA system e-mail the CRM sends (setting
crm.platform.mail_role_mailboxes, crm-096): the shape check of the settings API, the fallback to the compiled default,
the kind -> role table, and Reply-To on the SES request of every kind (no copy). Invented values only."""

from __future__ import annotations

import ast
import datetime as dt
from pathlib import Path
from typing import Any

import pytest

from app import mail_roles
from app import platform_settings as ps
from app.members import mail
from app.platform_settings import service

DEFAULT = {"technical": "admin@adventure.asia", "agency": "sales@adventure.asia", "supplier": "info@adventure.asia"}
NOW = dt.datetime(2026, 12, 8, 9, 0, tzinfo=dt.UTC)


@pytest.fixture
def stored(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """Serve a stored value for the key (None = the compiled default)."""
    holder: dict[str, Any] = {"v": None}
    real_get = ps.get

    def fake_get(key: str, tenant_id: Any = None) -> Any:
        if key == ps.MAIL_ROLE_MAILBOXES and holder["v"] is not None:
            if isinstance(holder["v"], BaseException):
                raise holder["v"]
            return holder["v"]
        return real_get(key, tenant_id)

    monkeypatch.setattr(ps, "get", fake_get)
    return holder


class FakeSes:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    def send_email(self, **kw: Any) -> dict[str, Any]:
        self.calls.append(kw)
        return {"MessageId": "m-1"}


def test_the_compiled_default_is_the_d16_decision() -> None:
    d = ps.definition(ps.MAIL_ROLE_MAILBOXES)
    assert d.default_value == DEFAULT and d.value_type == "json" and d.approval == "maker_checker"
    assert d.scope_kind == "platform" and mail_roles.value_problem(d.default_value) is None


@pytest.mark.parametrize(
    ("bad", "needle"),
    [
        ([], "object"),
        ({**DEFAULT, "copy_roles": ["agency"]}, "unknown field"),
        ({k: v for k, v in DEFAULT.items() if k != "agency"}, '"agency" is required'),
        ({**DEFAULT, "agency": "Sales <sales@adventure.asia>"}, "plain e-mail address"),
        ({**DEFAULT, "agency": "a@x.test, b@x.test"}, "plain e-mail address"),
        ({**DEFAULT, "technical": "admin@adventure.asia\r\nBcc: x@evil.test"}, "plain e-mail address"),
        ({**DEFAULT, "supplier": ""}, "one e-mail address"),
    ],
)
def test_value_problem_refuses_a_broken_shape(bad: Any, needle: str) -> None:
    assert needle in (mail_roles.value_problem(bad) or "")


def test_the_settings_api_runs_the_shape_check() -> None:
    d = ps.definition(ps.MAIL_ROLE_MAILBOXES)
    service.check_value(d, DEFAULT)
    with pytest.raises(Exception) as info:
        service.check_value(d, {"agency": "x"})
    assert "technical" in str(info.value) or "required" in str(info.value)


def test_every_system_mail_kind_has_a_role_and_mailbox_test_has_none() -> None:
    source = Path(mail.__file__).read_text(encoding="utf-8")
    kinds = {
        node.value.value
        for node in ast.walk(ast.parse(source))
        if isinstance(node, ast.keyword) and node.arg == "kind" and isinstance(node.value, ast.Constant)
    }
    assert kinds - {"mailbox_test"} == set(mail_roles.KIND_ROLES)
    assert set(mail_roles.KIND_ROLES.values()) == {"agency"}
    assert mail_roles.reply_to("mailbox_test") == []


def test_mailbox_default_and_an_approved_value(stored: dict[str, Any]) -> None:
    assert mail_roles.mailbox("agency") == "sales@adventure.asia"
    stored["v"] = {"technical": "ops@example.test", "agency": "agencies@example.test", "supplier": "dmc@example.test"}
    assert mail_roles.mailbox("agency") == "agencies@example.test"


def test_a_broken_value_falls_back_to_the_default(stored: dict[str, Any]) -> None:
    stored["v"] = {**DEFAULT, "agency": "not an address"}
    assert mail_roles.mailbox("agency") == "sales@adventure.asia"
    stored["v"] = ["x@example.test"]
    assert mail_roles.mailbox("agency") == "sales@adventure.asia"
    stored["v"] = RuntimeError("snapshot broken")
    assert mail_roles.mailbox("agency") == "sales@adventure.asia"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "message",
    [
        mail.invitation_message("x@y.io", agency="A", role="agent", link="https://p", expires_at=NOW),
        mail.recovery_message("x@y.io", agency="A", eligible_at=NOW, link="https://p"),
        mail.mailbox_disconnected_message("x@y.io", agency="A", link="https://p"),
    ],
)
async def test_ses_mailer_sets_reply_to_sales_and_no_copy(stored: dict[str, Any], message: mail.Message) -> None:
    ses = FakeSes()
    await mail.SesMailer("no-reply@example.test", "aa-email-dev-transactional", client=ses).send(message)
    [kw] = ses.calls
    assert kw["FromEmailAddress"] == "no-reply@example.test"
    assert kw["ReplyToAddresses"] == ["sales@adventure.asia"]
    assert kw["Destination"] == {"ToAddresses": ["x@y.io"]}  # never a Bcc: the e-mail carries a sign-in link


@pytest.mark.asyncio
async def test_ses_mailer_follows_a_changed_agency_mailbox(stored: dict[str, Any]) -> None:
    stored["v"] = {**DEFAULT, "agency": "agencies@example.test"}
    ses = FakeSes()
    message = mail.task_digest_message("x@y.io", agency="A", counts={"due": 1}, link="https://p")
    await mail.SesMailer("no-reply@example.test", "set", client=ses).send(message)
    assert ses.calls[0]["ReplyToAddresses"] == ["agencies@example.test"]
