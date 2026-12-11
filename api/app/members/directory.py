"""The partner pool admin calls of the CRM API (root ADR 0006b decisions 1 and 5; AA-939).

The IAM allow-list of the API's task role on the partner pool is exactly ``AdminCreateUser``, ``ListUsers``,
``AdminDisableUser``, ``AdminUserGlobalSignOut``, (S263, root ADR 0006b amendment A1) ``AdminDeleteUser`` and
(AA-1397, amendment A2) ``AdminDeleteSoftwareToken`` (AA-CIS-Infra ``identity_partner.tf``). This module uses:

- :meth:`PartnerDirectory.create_or_find` (claim step): ``AdminCreateUser`` with ``MessageAction=SUPPRESS`` (Cognito
  never mails anything), ``email_verified=true`` and a random temporary password that the claim page shows once; the
  person must set their own password and enrol an authenticator at the first sign-in (the pool requires MFA). An
  address that already has an account (a member of another agency) is found with ``ListUsers`` (exact e-mail
  filter; the pool's usernames are case-insensitive e-mails, so one address is one account) and gets no password.
  An existing account that never finished its first sign-in (``FORCE_CHANGE_PASSWORD``: the person never saw or
  never used the temporary password, or it lapsed after the pool's 1 day, ``temporary_password_validity_days``) gets
  a new temporary password in one of two ways (AA-1276, root ADR 0006f amendment A2):

  * **made again** when nothing else needs that account (the claim's ``still_needed`` check,
    :func:`app.members.accounts.still_needed`: no member row, no other live or accepted CRM invitation in any agency,
    no live Content studio invitation bound to its ``sub``): ``AdminDeleteUser`` of the never-signed-in account, then
    the same ``AdminCreateUser`` with ``MessageAction=SUPPRESS`` the first claim uses, with a new random temporary
    password. Cognito mails nothing: the person reached this claim through the CRM's own invitation link, and the join
    page has them choose their first password (common passwords refused). The new account has a new ``sub``; the
    claim binds that one. This is the usual case: the earlier invitation was withdrawn, expired or replaced. The
    returned :class:`Account` names the deleted ``sub`` (``replaced``): the claim audits it as ``account_made_again``
    and records ``partner_account_delete`` in every agency whose ended invitation was bound to the deleted ``sub``
    (:func:`app.members.accounts.record_made_again`; root ADR 0006b amendment A1 decision 2);
  * **resent**, the S263 way, when another live invitation is still bound to the account's ``sub`` (an agency owner
    who opened a CRM invitation and a Content studio invitation, or two agencies' invitations, before signing in), or
    when the check could not tell: ``AdminCreateUser`` with ``MessageAction=RESEND`` keeps the account and its ``sub``,
    so every invitation it claimed can still be accepted after one sign-in; Cognito also mails the new temporary
    password to the address (the one the invitation link went to). Deleting the account there would orphan the other
    invitation: both accept paths compare the caller's ``sub`` with the bound one.

  No new action: every call is on the allow-list (root ADR 0006b decision 5 and amendment A1), and the delete matches
  the allow-list's contract (an account no member, live invitation or Content studio invitation needs). Only the first
  claim of an invitation calls this: a claimed invitation is never claimed again (``already_claimed``), so a second
  tab or a double submit cannot replace the password the first claim is showing.
- :meth:`PartnerDirectory.global_sign_out` (member removed): ``AdminUserGlobalSignOut`` revokes the person's refresh
  tokens; their access token still lives up to its lifetime, but every request re-checks ``crm.member`` anyway.
- :meth:`PartnerDirectory.email_for` (owner recovery notice): ``ListUsers`` filtered by ``sub``.
- :meth:`PartnerDirectory.account_state` and :meth:`PartnerDirectory.delete_never_signed_in` (S263, the partner-account
  clean-up, :mod:`app.members.accounts`): ``ListUsers`` filtered by ``sub`` for the status and the last change, then
  ``AdminDeleteUser``, only for an account that never finished its first sign-in (``FORCE_CHANGE_PASSWORD``) and was
  not changed after ``untouched_since``. The state is read again right before the delete, here, so whatever the caller
  decided, an account with its own password (``CONFIRMED`` or any other status) is never deleted by this code.

- :meth:`PartnerDirectory.reset_authenticator` (AA-1397, the agency owner or AA support resets a lost authenticator):
  ``ListUsers`` by ``sub``, then ``AdminDeleteSoftwareToken``. The pool requires MFA and no other factor is on, so the
  person's next sign-in (own password first) makes them enrol a new authenticator (Cognito's ``MFA_SETUP``). The
  password is never touched. (``AdminSetUserMFAPreference`` with TOTP off is refused by Cognito while the pool requires
  MFA.) No token registered (``ResourceNotFoundException``: never enrolled, or already reset) is a done reset too.
  Before the Infra grant is applied Cognito answers ``AccessDeniedException``: 503 ``reset_not_configured``; any other
  Cognito failure is 502 ``reset_failed`` (the call is idempotent: press again).

``AdminDisableUser`` is not called by the app: a person may belong to several agencies, and removal from one is a
membership change, not an account change.

Configuration: ``COGNITO_PARTNER_POOL_ID`` (from Terraform; never a code constant, public repo). Without it, outside
test / local, the invitation routes answer 503 ``directory_not_configured``; test / local use
:class:`MemoryDirectory`.
"""

from __future__ import annotations

import asyncio
import datetime as dt
import secrets
import string
import threading
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any, Protocol

from app.errors import Conflict, ServiceError, Unavailable

# The partner pool's password policy (identity_partner.tf): >= 14 characters, no character-class rules. The temporary
# password is 24 characters with each class present (harmless, and still valid if classes come back).
TEMP_PASSWORD_LENGTH = 24
_SYMBOLS = "!#$%&*+-=?@^_"
# The Cognito status of an account created by AdminCreateUser until its first sign-in sets the person's own password.
FORCE_CHANGE_PASSWORD = "FORCE_CHANGE_PASSWORD"  # noqa: S105 — a Cognito UserStatus, not a password


def temporary_password() -> str:
    classes = (string.ascii_lowercase, string.ascii_uppercase, string.digits, _SYMBOLS)
    alphabet = "".join(classes)
    while True:
        value = "".join(secrets.choice(alphabet) for _ in range(TEMP_PASSWORD_LENGTH))
        if all(any(c in cls for c in value) for cls in classes):
            return value


@dataclass(frozen=True)
class AccountState:
    """What the clean-up needs to know about a partner-pool account: its Cognito ``UserStatus`` and when it last
    changed (``UserLastModifiedDate``)."""

    status: str
    last_modified: dt.datetime | None


# The outcomes of :meth:`PartnerDirectory.delete_never_signed_in` (and GONE for reset_authenticator).
DELETED = "deleted"
GONE = "gone"
SIGNED_IN = "signed_in"
CHANGED_SINCE = "changed_since"


# AA-1397: the outcome of :meth:`PartnerDirectory.reset_authenticator` when the authenticator was deleted.
RESET = "reset"


class ResetFailed(ServiceError):
    """AA-1397: Cognito refused the authenticator reset for another reason than a missing grant (502)."""

    status_code = 502


def delete_verdict(state: AccountState | None, untouched_since: dt.datetime) -> str | None:
    """None when the account may be deleted, else the outcome code that keeps it."""
    if state is None:
        return GONE
    if state.status != FORCE_CHANGE_PASSWORD:
        return SIGNED_IN
    if state.last_modified is None or state.last_modified > untouched_since:
        return CHANGED_SINCE
    return None


@dataclass(frozen=True)
class Account:
    """The partner-pool account of an invited address. ``temporary_password`` when the claim created the account or
    gave an account that never finished its first sign-in a new one (``reissued``). ``replaced``: the ``sub`` of the
    never-signed-in account this claim deleted (``AdminDeleteUser``) before making it again (AA-1276), so the claim
    records that delete (root ADR 0006b amendment A1 decision 2); None when the account was kept."""

    sub: str
    temporary_password: str | None
    reissued: bool = False
    replaced: str | None = None


# AA-1276: "is this never-signed-in account (its sub) still bound to another member or live invitation?" The claims pass
# :func:`app.members.accounts.need_check`. Not given, or an answer that could not be read: keep the account (resend).
NeedCheck = Callable[[str], Awaitable[bool]]


@dataclass(frozen=True)
class _Unfinished:
    """An existing account that never finished its first sign-in (``FORCE_CHANGE_PASSWORD``), as ``ListUsers`` read
    it."""

    sub: str
    username: str


async def _needed(still_needed: NeedCheck | None, sub: str) -> bool:
    """Keep the account unless the check says, for sure, that nothing else needs it."""
    return still_needed is None or await still_needed(sub)


class PartnerDirectory(Protocol):
    issuer: str

    async def create_or_find(self, email: str, *, still_needed: NeedCheck | None = None) -> Account: ...

    async def global_sign_out(self, sub: str) -> None: ...

    async def email_for(self, sub: str) -> str | None: ...

    async def account_state(self, sub: str) -> AccountState | None: ...

    async def delete_never_signed_in(self, sub: str, *, untouched_since: dt.datetime) -> str: ...

    async def reset_authenticator(self, sub: str) -> str: ...


def _attr(user: dict[str, Any], name: str) -> str | None:
    for a in user.get("Attributes") or user.get("UserAttributes") or []:
        if a.get("Name") == name:
            return a.get("Value")
    return None


def _quoted(value: str) -> str:
    """A value for a ListUsers filter (double quotes and backslashes are not valid in an e-mail or a sub here)."""
    if '"' in value or "\\" in value:
        raise ValueError("unsafe filter value")
    return f'"{value}"'


class CognitoDirectory:
    """The partner pool through boto3 (blocking calls run in a worker thread)."""

    def __init__(self, pool_id: str, issuer: str, client: Any = None) -> None:
        self.pool_id = pool_id
        self.issuer = issuer
        self._region = pool_id.split("_", 1)[0]
        self._client = client
        self._lock = threading.Lock()

    def _idp(self) -> Any:
        with self._lock:
            if self._client is None:
                import boto3

                self._client = boto3.client("cognito-idp", region_name=self._region)
            return self._client

    def _find(self, email: str) -> dict[str, Any] | None:
        users = self._idp().list_users(UserPoolId=self.pool_id, Filter=f"email = {_quoted(email)}", Limit=2)["Users"]
        if len(users) > 1:  # cannot happen with e-mail usernames; refuse rather than pick one
            raise Conflict("account_ambiguous", "more than one account has this address")
        return users[0] if users else None

    def _create_suppressed(self, email: str, password: str) -> dict[str, Any]:
        """``AdminCreateUser`` with ``SUPPRESS`` (Cognito mails nothing), a verified address, this temporary one."""
        return self._idp().admin_create_user(
            UserPoolId=self.pool_id,
            Username=email,
            UserAttributes=[{"Name": "email", "Value": email}, {"Name": "email_verified", "Value": "true"}],
            TemporaryPassword=password,
            MessageAction="SUPPRESS",
        )["User"]

    def _create_or_find(self, email: str) -> Account | _Unfinished:
        idp = self._idp()
        password = temporary_password()
        try:
            created = self._create_suppressed(email, password)
        except idp.exceptions.UsernameExistsException:
            found = self._find(email)
            if found is None:
                raise Unavailable("directory_unavailable", "the account could not be read") from None
            sub = _attr(found, "sub")
            if not sub:
                raise Unavailable("directory_unavailable", "the account has no subject") from None
            if found.get("UserStatus") == FORCE_CHANGE_PASSWORD:
                return _Unfinished(sub=sub, username=found.get("Username") or email)
            return Account(sub=sub, temporary_password=None)
        sub = _attr(created, "sub")
        if not sub:
            raise Unavailable("directory_unavailable", "the new account has no subject")
        return Account(sub=sub, temporary_password=password)

    def _make_again(self, email: str, found: _Unfinished) -> Account:
        """AA-1276: an account that never finished its first sign-in and that nothing else needs is deleted and created
        again, SUPPRESS, with a new temporary password, so Cognito mails nothing. ``found`` is this claim's
        ``ListUsers`` answer, read just before. The new account has a new ``sub``."""
        idp = self._idp()
        try:
            idp.admin_delete_user(UserPoolId=self.pool_id, Username=found.username)
        except idp.exceptions.UserNotFoundException:
            pass  # gone already: create it below
        password = temporary_password()
        try:
            created = self._create_suppressed(email, password)
        except idp.exceptions.UsernameExistsException:
            # Another claim made it again between the delete and this create: never a second delete here.
            raise Unavailable("directory_unavailable", "the account changed; open the invitation again") from None
        sub = _attr(created, "sub")
        if not sub:
            raise Unavailable("directory_unavailable", "the new account has no subject")
        return Account(sub=sub, temporary_password=password, reissued=True, replaced=found.sub)

    def _resend(self, email: str, found: _Unfinished) -> Account:
        """A new temporary password for an account another live invitation still needs: ``AdminCreateUser`` with
        ``MessageAction=RESEND`` keeps the account and its ``sub`` (Cognito also mails the password to the address;
        ``EMAIL``, never the SMS default)."""
        password = temporary_password()
        # The partner pool uses e-mail usernames: AdminCreateUser takes the address, never the internal username (the
        # sub), or Cognito answers "Username should be an email" (S263 live).
        self._idp().admin_create_user(
            UserPoolId=self.pool_id,
            Username=email,
            TemporaryPassword=password,
            MessageAction="RESEND",
            DesiredDeliveryMediums=["EMAIL"],
        )
        return Account(sub=found.sub, temporary_password=password, reissued=True)

    async def create_or_find(self, email: str, *, still_needed: NeedCheck | None = None) -> Account:
        """The claim step (module docstring). ``still_needed``: see :data:`NeedCheck`."""
        found = await asyncio.to_thread(self._create_or_find, email)
        if isinstance(found, Account):
            return found
        if await _needed(still_needed, found.sub):
            return await asyncio.to_thread(self._resend, email, found)
        return await asyncio.to_thread(self._make_again, email, found)

    async def global_sign_out(self, sub: str) -> None:
        # E-mail-username pools: the internal username is the sub.
        await asyncio.to_thread(self._idp().admin_user_global_sign_out, UserPoolId=self.pool_id, Username=sub)

    async def email_for(self, sub: str) -> str | None:
        def read() -> str | None:
            users = self._idp().list_users(UserPoolId=self.pool_id, Filter=f"sub = {_quoted(sub)}", Limit=1)["Users"]
            return _attr(users[0], "email") if users else None

        return await asyncio.to_thread(read)

    def _by_sub(self, sub: str) -> dict[str, Any] | None:
        users = self._idp().list_users(UserPoolId=self.pool_id, Filter=f"sub = {_quoted(sub)}", Limit=2)["Users"]
        if len(users) > 1:  # a sub is unique in a pool; refuse rather than pick one
            raise Conflict("account_ambiguous", "more than one account has this subject")
        return users[0] if users else None

    @staticmethod
    def _state(user: dict[str, Any] | None) -> AccountState | None:
        if user is None:
            return None
        modified = user.get("UserLastModifiedDate")
        return AccountState(
            status=str(user.get("UserStatus") or ""),
            last_modified=modified if isinstance(modified, dt.datetime) else None,
        )

    async def account_state(self, sub: str) -> AccountState | None:
        return await asyncio.to_thread(lambda: self._state(self._by_sub(sub)))

    def _delete_never_signed_in(self, sub: str, untouched_since: dt.datetime) -> str:
        user = self._by_sub(sub)
        refused = delete_verdict(self._state(user), untouched_since)
        if refused is not None:
            return refused
        idp = self._idp()
        try:
            idp.admin_delete_user(UserPoolId=self.pool_id, Username=user["Username"])  # type: ignore[index]
        except idp.exceptions.UserNotFoundException:
            return GONE
        return DELETED

    def _reset_authenticator(self, sub: str) -> str:
        user = self._by_sub(sub)
        if user is None:
            return GONE
        idp = self._idp()
        try:
            idp.admin_delete_software_token(UserPoolId=self.pool_id, Username=user["Username"])
        except Exception as exc:  # noqa: BLE001 — mapped to a stable code; the class name only, never the message
            code = getattr(exc, "response", {}).get("Error", {}).get("Code", "")
            if code == "UserNotFoundException":
                return GONE
            if code == "ResourceNotFoundException":  # no authenticator registered: nothing left to reset
                return RESET
            if code == "AccessDeniedException":
                raise Unavailable("reset_not_configured", "the authenticator reset is not set up yet") from None
            raise ResetFailed("reset_failed", "the authenticator could not be reset; try again") from None
        return RESET

    async def reset_authenticator(self, sub: str) -> str:
        """AA-1397: delete the registered authenticator (TOTP software token) of the account with this ``sub``, so the
        next sign-in enrols a new one. Returns :data:`RESET` or :data:`GONE` (no such account); 503
        ``reset_not_configured`` before the Infra grant, 502 ``reset_failed`` otherwise."""
        return await asyncio.to_thread(self._reset_authenticator, sub)

    async def delete_never_signed_in(self, sub: str, *, untouched_since: dt.datetime) -> str:
        """``AdminDeleteUser`` of the account with this ``sub`` only when it is still ``FORCE_CHANGE_PASSWORD`` and
        unchanged since ``untouched_since`` (read again here, right before the delete). Returns :data:`DELETED`,
        :data:`GONE` (no such account), :data:`SIGNED_IN` or :data:`CHANGED_SINCE`."""
        return await asyncio.to_thread(self._delete_never_signed_in, sub, untouched_since)


class MemoryDirectory:
    """In-process stand-in for tests and local runs (never configured on dev / stg / prod)."""

    def __init__(self, issuer: str = "https://cognito-idp.local.test/local_partner") -> None:
        self.issuer = issuer
        self.accounts: dict[str, dict[str, Any]] = {}
        self.signed_out: list[str] = []
        # AA-1276: the subs of never-signed-in accounts a claim deleted and made again (nothing else needed them), and
        # of those it gave a new temporary password the RESEND way (kept: another live invitation still needed them).
        self.reissued: list[str] = []
        self.resent: list[str] = []
        self.deleted: list[str] = []
        self.mfa_reset: list[str] = []

    def add(self, email: str, *, status: str = "CONFIRMED", modified: dt.datetime | None = None) -> str:
        sub = str(uuid.uuid4())
        self.accounts[email.lower()] = {"sub": sub, "status": status, "modified": modified or _now()}
        return sub

    async def create_or_find(self, email: str, *, still_needed: NeedCheck | None = None) -> Account:
        found = self.accounts.get(email.lower())
        if found is not None:
            if found["status"] == FORCE_CHANGE_PASSWORD:
                if await _needed(still_needed, found["sub"]):
                    return self._resend(found)
                return self._make_again(email, found)
            return Account(sub=found["sub"], temporary_password=None)
        sub = self.add(email, status=FORCE_CHANGE_PASSWORD)
        account = self.accounts[email.lower()]
        account["password"] = temporary_password()
        return Account(sub=sub, temporary_password=account["password"])

    def _make_again(self, email: str, account: dict[str, Any]) -> Account:
        """AA-1276: delete and create again (a new sub, a new temporary password, nothing mailed), as Cognito does."""
        old_sub = account["sub"]
        self.reissued.append(old_sub)  # `deleted` stays the clean-up's own deletes
        sub = self.add(email, status=FORCE_CHANGE_PASSWORD)
        fresh = self.accounts[email.lower()]
        fresh["password"] = temporary_password()
        return Account(sub=sub, temporary_password=fresh["password"], reissued=True, replaced=old_sub)

    def _resend(self, account: dict[str, Any]) -> Account:
        """The RESEND way: the same account and sub, a new temporary password (Cognito would also mail it)."""
        account["password"] = temporary_password()
        account["modified"] = _now()
        self.resent.append(account["sub"])
        return Account(sub=account["sub"], temporary_password=account["password"], reissued=True)

    async def global_sign_out(self, sub: str) -> None:
        self.signed_out.append(sub)

    async def email_for(self, sub: str) -> str | None:
        return next((e for e, a in self.accounts.items() if a["sub"] == sub), None)

    async def account_state(self, sub: str) -> AccountState | None:
        found = next((a for a in self.accounts.values() if a["sub"] == sub), None)
        return None if found is None else AccountState(status=found["status"], last_modified=found.get("modified"))

    async def reset_authenticator(self, sub: str) -> str:
        found = next((a for a in self.accounts.values() if a["sub"] == sub), None)
        if found is None:
            return GONE
        found["mfa"] = False
        self.mfa_reset.append(sub)
        return RESET

    async def delete_never_signed_in(self, sub: str, *, untouched_since: dt.datetime) -> str:
        refused = delete_verdict(await self.account_state(sub), untouched_since)
        if refused is not None:
            return refused
        email = next(e for e, a in self.accounts.items() if a["sub"] == sub)
        del self.accounts[email]
        self.deleted.append(sub)
        return DELETED


def _now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


def require_directory(directory: PartnerDirectory | None) -> PartnerDirectory:
    if directory is None:
        raise Unavailable("directory_not_configured", "the partner pool is not configured")
    return directory
