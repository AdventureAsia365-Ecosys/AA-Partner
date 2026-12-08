"""The guard of the route class ``workqueue`` (AA-1389, root ADR 0025 decision 6; ADR 0006 §8 rule 6 as amended).

``GET /crm/workqueue/v1/counts`` answers another app's Today relay: CIS and Booking forward the person's own WORKFORCE
access token, verified by them for that request, and the CRM says what waits for that person here, counts only
(contract ``workqueue.counts.v1``). :func:`app.auth.route_guard.class_router` puts this guard on every router of the
class (never :func:`app.auth.route_guard.guard_for`), so a route added later keeps the same rules.

Steps, in order (the refusals are fixed codes; a refusal is logged ``workqueue_counts_refused``):

1. a query string -> **400** ``no_params``;
2. the serve switch off -> **503** ``workqueue_disabled`` (:class:`Limits`);
3. no Bearer -> **401** ``missing_bearer_token``; a view-as header (any ``*-view-as``) -> **403** ``view_as_refused``;
4. the token on the app's verifier: **401** ``invalid_token`` unless it verifies (an unknown issuer, the EXTERNAL pool,
   an ID token, a bad signature, an expired token, an unknown client); **503** ``auth_unavailable`` without a key set;
5. a verified token whose ``(issuer kind, client kind)`` is not WORKFORCE x {``cis-admin``, ``booking-staff``}
   -> **403** ``wrong_audience`` (the CRM's own ``crm-staff``, ``breakglass``, ``partner-web``);
6. the Cognito self-service scope ``aws.cognito.signin.user.admin`` in ``scope`` -> **403** ``scope_refused`` (T1b);
7. per person ``(iss, sub)`` and per peer client and minute -> **429** ``rate_limited`` with Retry-After.

Then the person, read only (:func:`person_access`), never a refusal: no Partner group -> ``none``; the Dev-only E2E
lock or the pilot fence refuses the identity -> ``none``; the administrator MFA rule -> ``mfa_required``; else
``granted``. The result is kept on ``request.state.workqueue_access`` next to the :class:`Caller`.

The guard and the handler make no outbound call for a real staff member (the pilot fence reads CIS's switch over the
existing M2M client only for an E2E mailbox address, cached; it never forwards the token), ignore ``x-admin-*`` and
forwarding headers (identity from the token only) and never log a token, e-mail or name.
"""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass
from typing import Annotated, Any

import jwt
from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials

from app.auth import admin_mfa, pilot_fence
from app.auth import route_guard as rg
from app.auth.identity_config import (
    GROUP_CIS_ADMIN,
    GROUP_CIS_CUSTOMER_SUCCESS,
    GROUP_CIS_SUPPORT,
    GROUP_CRM_OPS,
    GROUP_CRM_PLATFORM_ADMIN,
    GROUP_CRM_SUPPORT,
    WORKFORCE,
    WORKQUEUE,
)
from app.auth.identity_verifier import AuthUnavailable, InvalidToken, MultiIssuerVerifier
from app.settings import DEV_ONLY_ENVIRONMENTS

log = logging.getLogger(__name__)

GRANTED, NONE, MFA_REQUIRED = "granted", "none", "mfa_required"
SELF_SERVICE_SCOPE = "aws.cognito.signin.user.admin"
# The groups that open a CRM staff surface (OPS and STAFF classes): any one of them is "a Partner group".
PARTNER_GROUPS = frozenset(
    {
        GROUP_CIS_ADMIN,
        GROUP_CRM_PLATFORM_ADMIN,
        GROUP_CIS_CUSTOMER_SUCCESS,
        GROUP_CIS_SUPPORT,
        GROUP_CRM_OPS,
        GROUP_CRM_SUPPORT,
    }
)
NO_STORE = {"Cache-Control": "no-store"}


@dataclass(frozen=True)
class Limits:
    """The serve switch and the per-minute ceilings. Until the ``crm.ops.workqueue.*`` settings exist (a later slice,
    root ADR 0025 6.7) the switch is on in dev / test / local only and the ceilings are the ADR's values."""

    serve_enabled: bool
    per_person: int
    per_client: int

    @classmethod
    def current(cls, environment: str) -> Limits:
        return cls(serve_enabled=environment in DEV_ONLY_ENVIRONMENTS, per_person=30, per_client=300)


class MinuteWindow:
    """Fixed one-minute windows per key, in memory per task (bounded: cleared past ``max_keys``)."""

    def __init__(self, max_keys: int = 10_000, clock: Any = time.time) -> None:
        self._counts: dict[str, tuple[int, int]] = {}
        self._max = max_keys
        self._clock = clock

    def hit(self, key: str, limit: int) -> int | None:
        """None when allowed, else the seconds until the window ends (Retry-After)."""
        now = self._clock()
        minute = int(now // 60)
        window, count = self._counts.get(key, (minute, 0))
        if window != minute:
            window, count = minute, 0
        if count >= limit:
            return max(1, 60 - int(now) % 60)
        if len(self._counts) >= self._max and key not in self._counts:
            self._counts.clear()
        self._counts[key] = (window, count + 1)
        return None

    def clear(self) -> None:
        self._counts.clear()


LIMITER = MinuteWindow()


def refuse(status: int, reason: str, client: str = "-", headers: dict[str, str] | None = None) -> HTTPException:
    """A logged refusal (fixed code; never a token, e-mail or name)."""
    log.warning("workqueue_counts_refused app=partner status=%s reason=%s client=%s", status, reason, client)
    extra = {"WWW-Authenticate": "Bearer"} if status == 401 else {}
    return HTTPException(status_code=status, detail=reason, headers={**NO_STORE, **extra, **(headers or {})})


def self_service_scope(token: str) -> bool:
    """True when the (already verified) token's ``scope`` holds the Cognito self-service scope."""
    try:
        claims = jwt.decode(token, options={"verify_signature": False})
    except jwt.PyJWTError:
        return True
    scope = claims.get("scope") if isinstance(claims, dict) else None
    if scope is None:
        return False
    return not isinstance(scope, str) or SELF_SERVICE_SCOPE in scope.split()


def _precheck(request: Request, credentials: HTTPAuthorizationCredentials | None) -> tuple[str, Limits]:
    if request.url.query:
        raise refuse(400, "no_params")
    limits = Limits.current(rg._environment(request))
    if not limits.serve_enabled:
        raise refuse(503, "workqueue_disabled")
    if credentials is None or credentials.scheme.lower() != "bearer" or not credentials.credentials:
        raise refuse(401, "missing_bearer_token")
    if any(name.lower().endswith("-view-as") for name in request.headers.keys()):
        raise refuse(403, "view_as_refused")
    return credentials.credentials, limits


async def _verify(request: Request, token: str) -> tuple[Any, str, str]:
    """(principal, issuer kind, client kind) of a token this class accepts, else a refusal."""
    verifier: MultiIssuerVerifier | None = request.app.state.verifier
    if verifier is None:
        raise refuse(401, "invalid_token")
    try:
        principal = await verifier.verify(token)
    except InvalidToken as exc:
        raise refuse(401, "invalid_token") from exc
    except AuthUnavailable as exc:
        raise refuse(503, "auth_unavailable") from exc
    identity = request.app.state.identity
    issuer_kind = identity.issuer_kind(principal.iss)
    client_kind = identity.client_kind(issuer_kind or "", principal.client_id)
    if (issuer_kind, client_kind) not in WORKQUEUE.accepts:
        raise refuse(403, "wrong_audience", client_kind or "-")
    return principal, issuer_kind, client_kind


async def person_access(request: Request, principal: Any, token: str) -> tuple[str, str, tuple[bool, bool, bool]]:
    """(access, reason, (e2e synthetic only, e2e no write, e2e read only)) of the person, read only, never a refusal.
    The group check comes first, so a person with no Partner group never reaches the fence or the MFA rule."""
    if not PARTNER_GROUPS.intersection(principal.groups):
        return NONE, "no_partner_group", (False, False, False)
    try:
        crm_staff, cis_cs, cis_admin, owner = rg._e2e_identities(request, WORKQUEUE, WORKFORCE, principal)
        await pilot_fence.check(request.app.state, workforce=True, email=principal.email, route_class=WORKQUEUE.name)
        e2e = crm_staff or cis_cs or cis_admin or owner
        admin_mfa.check(WORKFORCE, principal.iss, principal.sub, principal.groups, token, e2e=e2e)
    except HTTPException as exc:
        detail = str(exc.detail)
        return (MFA_REQUIRED if detail == admin_mfa.MFA_REQUIRED else NONE), detail, (False, False, False)
    return GRANTED, "ok", (crm_staff, cis_cs, cis_admin)


async def workqueue_guard(
    request: Request, credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(rg.bearer)]
) -> rg.Caller:
    token, limits = _precheck(request, credentials)
    principal, issuer_kind, client_kind = await _verify(request, token)
    if self_service_scope(token):
        raise refuse(403, "scope_refused", client_kind)
    retry = LIMITER.hit(f"client|{principal.client_id}", limits.per_client) or LIMITER.hit(
        f"person|{principal.iss}|{principal.sub}", limits.per_person
    )
    if retry is not None:
        raise refuse(429, "rate_limited", client_kind, {"Retry-After": str(retry)})
    access, reason, (synthetic_only, no_write, read_only) = await person_access(request, principal, token)
    caller = rg.Caller(
        route_class=WORKQUEUE.name,
        issuer_kind=issuer_kind,
        client_kind=client_kind,
        iss=principal.iss,
        sub=principal.sub,
        groups=principal.groups,
        e2e_read_only=read_only,
        e2e_synthetic_only=synthetic_only,
        e2e_no_write=no_write,
    )
    request.state.caller = caller
    request.state.workqueue_access = (access, reason)
    return caller


workqueue_guard.route_class = WORKQUEUE  # type: ignore[attr-defined] — read by the route-coverage test
