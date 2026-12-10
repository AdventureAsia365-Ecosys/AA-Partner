"""Send-as connectors (AA-945; errata S247 §1: Gmail, Microsoft 365 and SMTP, send only, no IMAP).

Each provider turns the agency's stored credential (the decrypted JSON of ``crm.integration_credential.secret_enc``)
into one sent message, or a typed failure the sender maps:

- :class:`AuthRevoked`: the token is dead or revoked, the app password was changed -> ``held_reconnect`` (R24);
- :class:`Rejected`: the provider refused this message for good (bad recipient, too large) -> ``failed``;
- anything else (network, 5xx, throttling): the dispatcher job is retried.

The credential JSON per kind: Gmail / Microsoft ``{"refresh_token", "address"}``; SMTP ``{"host", "port", "security"
("starttls" | "tls"), "username", "password", "address"}``. Nothing here logs a value.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Protocol

# AA-1011 S310: a provider's error reason worth keeping (job result, log): a code of letters and underscores
# (invalid_grant, insufficientPermissions, ErrorAccessDenied, PERMISSION_DENIED). A message, a token, an address or an
# id never fits (no digit, dot, dash, '@' or space). The job payload guard holds ``provider_reason`` to the same rule.
REASON_TOKEN = re.compile(r"^[A-Za-z][A-Za-z_]{1,63}$")
UNKNOWN_REASON = "unknown"  # the answer carried no reason that passes REASON_TOKEN


def safe_reasons(candidates: list[Any]) -> list[str]:
    """The candidates that are reason codes (:data:`REASON_TOKEN`), in order; anything else is dropped unread."""
    return [c for c in candidates if isinstance(c, str) and REASON_TOKEN.match(c)]


class ProviderError(Exception):
    """Base of the typed failures (a code, never a provider message: it may echo an address).

    ``provider_reason`` / ``provider_status`` (AA-1011, S310): the provider's own error reason code (a short token such
    as ``insufficientPermissions``, checked by the raiser, never free text) and the HTTP status, for the job result and
    the log; None when the raiser has none."""

    def __init__(self, code: str, *, provider_reason: str | None = None, provider_status: int | None = None) -> None:
        super().__init__(code)
        self.code = code
        self.provider_reason = provider_reason
        self.provider_status = provider_status


class AuthRevoked(ProviderError):
    pass


class Rejected(ProviderError):
    pass


class Transient(ProviderError):
    pass


@dataclass(frozen=True)
class SendResult:
    external_id: str | None  # the provider's message id when it returns one (Gmail), else None
    # The credential JSON to store instead of the one used, when the provider rotated it (Microsoft returns a new
    # refresh token on every refresh; Google sometimes does). None: keep the stored credential.
    rotated_secret: dict[str, Any] | None = None


class MailProvider(Protocol):
    async def send(self, raw: bytes, secret: dict[str, Any], recipients: list[str]) -> SendResult:
        """Send the message; ``recipients`` = the envelope (SMTP; the HTTP APIs read the headers)."""
        ...

    async def check(self, secret: dict[str, Any]) -> dict[str, Any] | None:
        """A cheap call that proves the credential still works (token refresh, SMTP login + NOOP). Returns the rotated
        credential JSON to store, or None."""
        ...
