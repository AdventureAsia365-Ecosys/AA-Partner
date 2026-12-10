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

The route guard reads ``auth_time`` with :func:`token_auth_time` from the token the verifier has just accepted (the
pattern of ``admin_mfa.token_amr``): ``app/auth/identity_verifier.py`` is a byte copy of the AA-CIS-App verifier (root
ADR 0006 §8 rule 9, ``scripts/check_vendored_copies.py``) and is never edited here.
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


def token_auth_time(token: Any) -> int | None:
    """The ``auth_time`` of an ALREADY VERIFIED access token: a non-negative whole number of epoch seconds, else None
    (absent, malformed, a bool, a string). Call it only after ``MultiIssuerVerifier.verify`` accepted the same token."""
    if not isinstance(token, str) or not token:
        return None
    try:
        claims = jwt.decode(token, options={"verify_signature": False})
    except jwt.PyJWTError:
        return None
    value = claims.get("auth_time") if isinstance(claims, dict) else None
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        return None
    return value


def refuse_revoked(caller: Caller, revoked_after: int | None) -> None:
    """401 ``session_revoked`` when the person's last revocation (``revoked_after``) is after the token's sign-in."""
    if revoked_after is None:
        return
    if caller.auth_time is None or caller.auth_time < revoked_after:
        log.info("crm_session_revoked issuer_kind=%s", caller.issuer_kind)
        raise Unauthorized(SESSION_REVOKED, "your sessions were ended; sign in again")
