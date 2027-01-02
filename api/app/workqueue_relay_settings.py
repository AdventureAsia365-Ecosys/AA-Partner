"""The switch and the limits of the CRM relay (AA-1390, root ADR 0025 decision 6.7): the staff console asking CIS and
Booking what waits for the signed-in person there. Five admin settings, ``crm.ops.workqueue.relay_*`` (crm-NEXT_crm, CIS
Platform > Settings, CRM tab), with the bounds and values of the CIS (591) and Booking (bk-113) relays. The serve side
has its own (:mod:`app.auth.workqueue_guard`).

- **Off when in doubt.** The switch reads as off when its value is not a real ``true``, while this process never read
  the settings from the database (the compiled default is then a guess, not what an administrator stored) and when the
  last read failed. Outside dev / test / local it is off until root ADR 0025 Phase B, like the serve side.
- **Clamped.** A limit outside its bounds is moved to the nearest bound, an unreadable one is its seeded value.
- An administrator's change applies here at once and within the 30 s cache window in the other API tasks.
"""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass
from typing import Any

from app import platform_settings as ps
from app.auth import workqueue_guard as wg

log = logging.getLogger(__name__)

# technical-constant: (low, high, seeded value) of each limit, the bounds of crm-NEXT_crm (root ADR 0025 6.7)
FRESH_S = (10, 300, 60)
STALE_MAX_S = (0, 900, 900)
TIMEOUT_MS = (500, 3000, 2000)
MAX_PARALLEL = (1, 32, 8)
TIMEOUT_MS_HIGH = TIMEOUT_MS[1]


@dataclass(frozen=True)
class RelayValues:
    enabled: bool
    fresh_s: int
    stale_max_s: int
    timeout_ms: int
    max_parallel: int


def _clamped(value: Any, bounds: tuple[int, int, int]) -> int:
    low, high, seed = bounds
    if isinstance(value, bool):
        return seed
    try:
        return max(low, min(high, int(value)))
    except (TypeError, ValueError, OverflowError):
        return seed


async def _read(key: str) -> Any:
    try:
        return await ps.aget(key)
    except Exception as exc:  # noqa: BLE001 — an unknown key or a reader fault never opens the relay
        log.warning("workqueue_relay_setting_unreadable key=%s error=%s", key, type(exc).__name__)
        return None


def _refused(key: str) -> bool:
    """A stored value that breaks its definition was dropped and the default served: not what was stored, so off."""
    return ps.resolve(key).refused is not None


def _confirmed() -> bool:
    """The settings came from the database (tests have none: no process of a real environment runs as ``test``)."""
    return os.environ.get("ENVIRONMENT") == "test" or ps.confirmed()


async def current(environment: str) -> RelayValues:
    """The values in force. Never raises: a fault is the switch off."""
    dev = (environment or "").strip().lower() in wg.DEV_ENVIRONMENTS
    on = await _read(ps.WORKQUEUE_RELAY_ENABLED) is True and not _refused(ps.WORKQUEUE_RELAY_ENABLED)
    return RelayValues(
        enabled=on and _confirmed() and (dev or wg.PHASE_B_LIVE),
        fresh_s=_clamped(await _read(ps.WORKQUEUE_RELAY_FRESH_S), FRESH_S),
        stale_max_s=_clamped(await _read(ps.WORKQUEUE_RELAY_STALE_MAX_S), STALE_MAX_S),
        timeout_ms=_clamped(await _read(ps.WORKQUEUE_RELAY_TIMEOUT_MS), TIMEOUT_MS),
        max_parallel=_clamped(await _read(ps.WORKQUEUE_RELAY_MAX_PARALLEL), MAX_PARALLEL),
    )
