"""Role mailboxes of the AA system e-mail the CRM sends (AA-1384, business owner decision D16 of the owner meeting of
04/12/2026: technical mail answers to admin@, agency mail to sales@, supplier / DMC mail to info@).

Setting ``crm.platform.mail_role_mailboxes`` (crm-096; CIS Platform > Settings, CRM tab; maker-checker):
``{"technical", "agency", "supplier"}``, one plain e-mail address each. The CIS and Booking e-mail read their own key
(``cis.platform.mail_role_mailboxes``, CIS tab); the CRM keeps its settings in schema ``crm`` (root ADR 0008a), so the
two are set side by side on the same page.

- **Roles** (:data:`KIND_ROLES`, the table the tests and docs read). Every AA system e-mail of :mod:`app.members.mail`
  goes to agency members, so every kind is :data:`AGENCY`. ``mailbox_test`` is not here: the agency's own mailbox
  sends it, never AA's SES.
- **Reply-To.** :class:`app.members.mail.SesMailer` keeps the From of ``SES_FROM_ADDRESS`` (the verified sender; IAM
  pins it) and sets Reply-To the role's mailbox. **No copy** to the role mailbox: these e-mails carry single-use sign-in
  links (an invitation token) that must reach only the person invited.
- **Never raises.** A stored value that breaks the shape (the settings API refuses one, :func:`value_problem`), or a
  role whose address is not one plain address, serves the compiled default for that role (logged); a kind with no role
  sends without Reply-To.
"""

from __future__ import annotations

import logging
import re
from typing import Any

from app import platform_settings as ps

log = logging.getLogger(__name__)

TECHNICAL, AGENCY, SUPPLIER = "technical", "agency", "supplier"
ROLES = (TECHNICAL, AGENCY, SUPPLIER)

KIND_ROLES = {
    "invitation": AGENCY,
    "studio_invitation": AGENCY,
    "recovery_notice": AGENCY,
    "data_request_notice": AGENCY,
    "mailbox_disconnected": AGENCY,
    "messaging_disconnected": AGENCY,
    "task_digest": AGENCY,
    "breakglass_notice": AGENCY,
    "authenticator_reset_notice": AGENCY,  # AA-1397
}

# security-invariant: one plain address (no display name, no list, no header injection)
_ADDRESS_RE = re.compile(
    r"^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?"
    r"(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$"
)
ADDRESS_MAX_CHARS = 254  # technical-constant: RFC 5321 path length, a validator bound


def address_problem(value: Any) -> str | None:
    """Why ``value`` is not one plain e-mail address (None when it is)."""
    if not isinstance(value, str) or not value.strip():
        return "must be one e-mail address"
    text = value.strip()
    if len(text) > ADDRESS_MAX_CHARS or not _ADDRESS_RE.match(text):
        return f"{text!r} is not one plain e-mail address (no name, no list)"
    return None


def value_problem(value: Any) -> str | None:
    """Why ``value`` is not a valid role mailboxes setting (None when it is); the settings API answers 422 with it."""
    if not isinstance(value, dict):
        return "must be an object with technical, agency and supplier"
    unknown = sorted(set(value) - set(ROLES))
    if unknown:
        return f"unknown field(s) {', '.join(unknown)} (allowed: {', '.join(ROLES)})"
    for role in ROLES:
        if role not in value:
            return f'"{role}" is required: every role needs its mailbox'
        problem = address_problem(value[role])
        if problem:
            return f'"{role}" {problem}'
    return None


def mailbox(role: str) -> str:
    """The mailbox of ``role`` in force (the last settings snapshot; never raises)."""
    default = ps.definition(ps.MAIL_ROLE_MAILBOXES).default_value
    try:
        value = ps.get(ps.MAIL_ROLE_MAILBOXES)
    except Exception as exc:  # noqa: BLE001 — a mail must never fail because its Reply-To could not be read
        log.warning("mail_roles_unreadable error_class=%s", type(exc).__name__)
        value = default
    candidate = value.get(role) if isinstance(value, dict) else None
    if address_problem(candidate):
        log.warning("mail_roles_bad_address role=%s", role)
        candidate = default[role]
    return str(candidate).strip()


def reply_to(kind: str) -> list[str]:
    """The SES ``ReplyToAddresses`` of a mail ``kind`` (empty for a kind with no role)."""
    role = KIND_ROLES.get(kind)
    return [mailbox(role)] if role else []
