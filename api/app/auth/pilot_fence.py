"""The pilot fence in the CRM API (AA-1054 follow-up, S298; root ADR 0006a A15; tech lead decision S295 sec-Q11).

On the pilot day the tech lead turns on ONE switch in CIS, ``cis.platform.pilot_e2e_fence`` (Platform › Settings,
maker-checker, audited), and every Dev-only E2E staff identity stops working in CIS, Booking and here. The CRM holds no
grant on any CIS schema (root ADR 0010 decision 4), so it reads the switch over ``catalog.http.v1`` 1.6
(``GET /catalog/v1/pilot-fence``, the same M2M client and scope as the AA tour cache): ``state`` ``on`` / ``off`` /
``unknown`` as CIS itself reads it, kept for the ``cache_s`` CIS sends (the setting's own cache window).

Who: a WORKFORCE token whose ``email`` claim is an address of the E2E mailbox domain (:data:`app.auth.e2e_staff.
E2E_MAIL_DOMAIN`, any local part: A10b, A10c, A10d, A10h, A10j, a future E2E address or a look-alike). Real staff never
match, so no real staff request waits on CIS for this. Partner-pool tokens (agency members) are outside: the E2E agency
members belong to synthetic agencies only.

:func:`check` (called by the class guard, :mod:`app.auth.route_guard`, before every other E2E rule):

- ``off`` (confirmed by CIS) -> the identity goes on to its own Dev-only rules;
- ``on`` -> 403 :data:`E2E_PILOT_FENCE`;
- ``unknown`` (CIS says so, CIS cannot be read, the answer breaks the contract, or the CRM has no CIS client) ->
  403 :data:`E2E_PILOT_FENCE_UNKNOWN`: fail closed, like CIS and Booking. Only under ``ENVIRONMENT`` ``test`` /
  ``local`` without a CIS client (unit tests, a laptop) does the fence read off, the CIS default.

A failed read is retried after :data:`RETRY_S`; until then the identity is refused. The Cognito users themselves are
disabled on the same day (AA-CIS-Infra ``tools/identity/e2e_identity_fence.py``); this fence holds whatever that step
misses.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Callable
from typing import Any

from fastapi import HTTPException

from app.auth import e2e_staff
from app.catalog.client import CatalogClient, CatalogConfig, CatalogUnavailable

log = logging.getLogger(__name__)

OFF, ON, UNKNOWN = "off", "on", "unknown"
STATES = frozenset({OFF, ON, UNKNOWN})
# The 403 details: the same strings CIS and Booking answer (the BFF and the E2E helpers need no new one).
E2E_PILOT_FENCE = "e2e_pilot_fence"
E2E_PILOT_FENCE_UNKNOWN = "e2e_pilot_fence_unknown"
# technical-constant: how long a failed CIS read is not retried (the CIS reader's default cache window, CIS 407)
RETRY_S = 30.0
# Environments where no CIS client means "the CIS default" (off) rather than "cannot read" (fail closed).
NO_CIS_ENVIRONMENTS = frozenset({"test", "local"})


def is_e2e_identity(email: Any) -> bool:
    """True when ``email`` is an address of the E2E mailbox domain (after trimming and lower-casing, any local part)."""
    if not isinstance(email, str):
        return False
    _, sep, domain = email.strip().lower().rpartition("@")
    return bool(sep) and domain == e2e_staff.E2E_MAIL_DOMAIN


class PilotFence:
    """The process cache of the CIS answer (one per api task; the switch is platform-wide)."""

    def __init__(
        self, config: CatalogConfig | None, *, environment: str, clock: Callable[[], float] = time.monotonic
    ) -> None:
        self._client = CatalogClient(config) if config is not None else None
        self._environment = environment
        self._clock = clock
        self._lock = asyncio.Lock()
        self._value = UNKNOWN
        self._until = 0.0

    async def state(self) -> str:
        """:data:`ON` / :data:`OFF` / :data:`UNKNOWN`; never raises."""
        if self._client is None:
            return OFF if self._environment in NO_CIS_ENVIRONMENTS else UNKNOWN
        if self._clock() < self._until:
            return self._value
        async with self._lock:
            if self._clock() < self._until:
                return self._value
            try:
                value, cache_s = await self._client.get_pilot_fence()
            except CatalogUnavailable as exc:
                log.warning("crm_pilot_fence_unreadable error=%s", exc)
                self._value, self._until = UNKNOWN, self._clock() + RETRY_S
                return self._value
            if value != self._value:
                log.info("crm_pilot_fence_state state=%s", value)
            self._value, self._until = value, self._clock() + cache_s
            return self._value


def environment_of(state: Any) -> str:
    settings = getattr(state, "settings", None)
    value = getattr(settings, "environment", "")
    return value if isinstance(value, str) else ""


async def current(state: Any) -> str:
    """The fence state for the app (``app.state.pilot_fence``). An app without a reader (built by hand, outside the
    lifespan) reads like a CRM without a CIS client."""
    reader = getattr(state, "pilot_fence", None)
    if isinstance(reader, PilotFence):
        return await reader.state()
    return OFF if environment_of(state) in NO_CIS_ENVIRONMENTS else UNKNOWN


async def check(state: Any, *, workforce: bool, email: Any, route_class: str) -> None:
    """Refuse a WORKFORCE E2E identity while the fence is on (403 :data:`E2E_PILOT_FENCE`) or unknown (403
    :data:`E2E_PILOT_FENCE_UNKNOWN`). Any other caller returns at once, without reading the switch."""
    if not workforce or not is_e2e_identity(email):
        return
    current_state = await current(state)
    if current_state == OFF:
        return
    reason = E2E_PILOT_FENCE if current_state == ON else E2E_PILOT_FENCE_UNKNOWN
    log.warning("route_guard_e2e_pilot_fence_refused class=%s reason=%s", route_class, reason)
    raise HTTPException(status_code=403, detail=reason)
