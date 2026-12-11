"""AA-1399: a token signed in before the person's sessions were ended is refused (401 ``session_revoked``).

An authenticator reset by the agency owner or AA support records the person in ``crm.session_revocation`` (crm-102,
per ``(iss, sub)``: every agency; :func:`app.members.authenticator.end_sessions`). ``tenant_tx()`` and the memberships
lookup read it in their membership query (``revoked_after``: the revocation in epoch seconds, rounded UP, because a
token's ``auth_time`` is whole seconds: a sign-in in the same second as the revocation is refused too and the person
signs in once more) and call :func:`refuse_revoked`.

Cognito's global sign-out of the reset revokes refresh tokens only: an access token already issued would live until it
expires (the API checks tokens locally), and an older browser was seen renewing (S310). ``auth_time`` is the sign-in
time and survives a refresh, so a renewed token of an old sign-in is refused too. A token without ``auth_time`` is
refused once a revocation exists (fail closed). The web clears its cookies and asks for a full sign-in
(``prompt=login``, web ``lib/reauth.ts``).

S311 (the live two-browser test, step 6): a browser that kept the managed-login session cookie got a token SILENTLY
after the reset, and Cognito stamped it with a fresh ``auth_time``, so ``auth_time`` alone did not prove a real sign-in.
AA-CIS-Infra now turns on Cognito session management on the partner pool: the reset's global sign-out also ends every
managed-login session, and the ``partner-web`` client never answers silently from one (SSO reuse 0 minutes), so every
token's ``auth_time`` is a real sign-in. With session tracking on, Cognito puts a ``sid`` claim in every token; once a
revocation exists, a token WITHOUT ``sid`` is refused too: it cannot come from the tracked pool this check relies on
(session tracking turned off would bring silent sign-ins back), so the check fails closed instead of trusting it.

The route guard reads ``auth_time`` and ``sid`` with :func:`token_session` from the token the verifier has just
accepted (the pattern of ``admin_mfa.token_amr``): ``app/auth/identity_verifier.py`` is a byte copy of the AA-CIS-App
verifier (root ADR 0006 §8 rule 9, ``scripts/check_vendored_copies.py``) and is never edited here.
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

import jwt

from app.errors import Unauthorized

if TYPE_CHECKING:
    from app.auth.route_guard import Caller

log = logging.getLogger(__name__)

SESSION_REVOKED = "session_revoked"


# technical-constant: the longest ``sid`` accepted (Cognito session ids are 28 characters).
MAX_SESSION_ID = 128


def _claims(token: Any) -> dict[str, Any]:
    """The payload of an ALREADY VERIFIED access token without a second signature check, or {} when unreadable."""
    if not isinstance(token, str) or not token:
        return {}
    try:
        claims = jwt.decode(token, options={"verify_signature": False})
    except jwt.PyJWTError:
        return {}
    return claims if isinstance(claims, dict) else {}


def _auth_time(claims: dict[str, Any]) -> int | None:
    value = claims.get("auth_time")
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        return None
    return value


def _session_id(claims: dict[str, Any]) -> str | None:
    value = claims.get("sid")
    if not isinstance(value, str) or not value.strip() or len(value) > MAX_SESSION_ID:
        return None
    return value


def token_session(token: Any) -> tuple[int | None, str | None]:
    """``(auth_time, sid)`` of an ALREADY VERIFIED access token (one decode). Call it only after
    ``MultiIssuerVerifier.verify`` accepted the same token; see :func:`token_auth_time` and :func:`token_session_id`."""
    claims = _claims(token)
    return _auth_time(claims), _session_id(claims)


def token_auth_time(token: Any) -> int | None:
    """The ``auth_time`` of an ALREADY VERIFIED access token: a non-negative whole number of epoch seconds, else None
    (absent, malformed, a bool, a string). Call it only after ``MultiIssuerVerifier.verify`` accepted the same token."""
    return _auth_time(_claims(token))


def token_session_id(token: Any) -> str | None:
    """The Cognito session id (``sid``, present when session tracking is on) of an ALREADY VERIFIED access token: a
    non-blank string of at most :data:`MAX_SESSION_ID` characters, else None."""
    return _session_id(_claims(token))


def refuse_revoked(caller: Caller, revoked_after: int | None) -> None:
    """401 ``session_revoked`` when the person's last revocation (``revoked_after``) is after the token's sign-in, or
    when the token carries no Cognito session id (``sid``) once a revocation exists (S311, module docstring)."""
    if revoked_after is None:
        return
    if caller.auth_time is None or caller.auth_time < revoked_after:
        log.info("crm_session_revoked issuer_kind=%s why=signed_in_before", caller.issuer_kind)
        raise Unauthorized(SESSION_REVOKED, "your sessions were ended; sign in again")
    if caller.session_id is None:
        log.warning("crm_session_revoked issuer_kind=%s why=untracked_session", caller.issuer_kind)
        raise Unauthorized(SESSION_REVOKED, "your sessions were ended; sign in again")
