"""App-level rate limit on the unauthenticated routes (ADR 0010 decision 2).

CloudFront -> VPC origin -> ALB skips the API Gateway throttling CIS and Booking get, and WAF arrives only with the
first real agency, so the API limits its public routes itself: a fixed one-minute window per client key, in process
memory (one small task on Dev; each task counts on its own, which is fine for a ceiling).

The client address, in order:

1. ``CloudFront-Viewer-Address`` (``<ip>:<port>``; IPv6 without brackets): CloudFront sets it from the TCP connection
   and a viewer cannot set it (AA-931 ``crm_edge_spike.tf`` forwards it with the managed origin request policy
   ``AllViewerAndCloudFrontHeaders``). Only CloudFront reaches the app: the ALB rule ``crm_api`` also requires the
   CloudFront origin-verify header. The port is stripped.
2. Fallback when that header is absent or not an address: the ``X-Forwarded-For`` entry ``RATE_LIMIT_XFF_HOPS`` from
   the right (entries further left are whatever the viewer sent and are never trusted).
3. Without either (local runs, tests): the socket peer.

The key is the IPv4 address, or the **/64** of an IPv6 address: one IPv6 subscriber usually holds a whole /64 and could
otherwise rotate addresses inside it to get a fresh count per request.

At most :data:`MAX_TRACKED_KEYS` keys are tracked per window. When the table is full, the least recently seen key is
evicted (an idle one), instead of resetting every count, so a flood of new keys cannot clear the counts of the
addresses that are busy right now.

A caller can take a slot and give it back (:meth:`FixedWindowLimiter.release`): the client pages reserve a slot of the
"unproven session" bucket before a session-gated write and return it once the session proved valid
(``app.routers.client_pages``), so only refused sessions use it up, and a burst of parallel requests cannot pass
before the first refusal is counted.

The limiter's own limit may be a callable read at each call (AA-1096 L4): the limits that are admin-editable
settings (``app.platform_settings``, crm-064: public, intake, form quota, member, AI) pass ``ps.limit(key)``.

A caller can pass its own ``limit`` per key (:meth:`FixedWindowLimiter.allow`): the "Book now" price checks per
agency (AA-1092) read the agency's own ceiling (``tenant_settings.public_price_per_minute``) on each call.

A caller can also look before it charges (:meth:`FixedWindowLimiter.exhausted`): the Twilio webhooks (AA-958,
``app.routers.public``) of a hook id the task does not know are refused only once an address has run out of *misses*
(unknown hook ids), so the shared Twilio egress addresses that carry every agency's genuine callbacks are never
counted.
"""

from __future__ import annotations

import ipaddress
import time
from collections import OrderedDict
from collections.abc import Callable
from typing import Annotated

from fastapi import Depends, HTTPException, Request

WINDOW_S = 60.0
MAX_TRACKED_KEYS = 10_000
# AA-958: unknown-hook-id requests (404) per client address per minute on the Twilio webhook routes. AA-969 round 3:
# 600 -> 120, now that a hook id this task knows skips this check (app.routers.public), so a Twilio address that also
# carries misses (a deleted connection Twilio still calls) never stops known hooks' callbacks.
HOOK_MISSES_PER_MINUTE = 120
# AA-1092: VNPay IPNs with a well-formed but wrong signature, per (client address, merchant reference) per minute.
# Past it that address is answered 429 for that reference before the database for the rest of the minute, so a flood
# of forged notices for one known reference cannot keep the webhook slot busy. Never per reference alone (anyone who
# knows a live reference could then keep VNPay's genuine notice out with a sustained flood) and never per address alone
# (VNPay posts every agency's notices from shared addresses).
IPN_REF_REFUSALS_PER_MINUTE = 10
# AA-1486: unknown form keys per client address per minute on the tour page's text read. The web server asks for every
# visitor from one address, so a ceiling near the public limit would let a few visitors with random keys refuse the
# first view of every genuine key this task has not resolved yet. The web stops each visitor at 20 before it asks;
# this one only bounds the database work of a direct caller. Technical constant (security invariant).
TRIP_KEY_MISSES_PER_MINUTE = 600
IPV6_PREFIX = 64
VIEWER_ADDRESS_HEADER = "cloudfront-viewer-address"


class FixedWindowLimiter:
    def __init__(
        self,
        limit_per_window: int | Callable[[], int],
        *,
        clock: Callable[[], float] = time.monotonic,
        max_keys: int = MAX_TRACKED_KEYS,
        window_s: float = WINDOW_S,
    ) -> None:
        # AA-1096 L4: a callable is read at each call, so an administrator's change of the setting (crm-064, read by
        # app.platform_settings within its 30 s cache) takes effect without a restart.
        self._limit_source = limit_per_window
        self.window_s = window_s
        self._clock = clock
        self._max_keys = max_keys
        self._window_start = clock()
        self._window = 0  # bumped at every new window, so a late release never frees a slot of the next one
        self._counts: OrderedDict[str, int] = OrderedDict()

    @property
    def _limit(self) -> int:
        source = self._limit_source
        return int(source()) if callable(source) else source

    @property
    def window(self) -> int:
        """The current window's number (read it right after :meth:`allow` to :meth:`release` that slot later)."""
        return self._window

    def allow(self, key: str, limit: int | None = None) -> bool:
        """Take a slot of ``key``; ``limit`` (when given) replaces the limiter's own for this key (0 = no limit)."""
        ceiling = self._limit if limit is None else limit
        if ceiling <= 0:
            return True
        self._roll()
        count = self._counts.pop(key, 0) + 1
        self._counts[key] = count  # re-inserted last: the most recently seen key
        while len(self._counts) > self._max_keys:
            self._counts.popitem(last=False)  # evict the least recently seen key only
        return count <= ceiling

    def _roll(self) -> None:
        now = self._clock()
        if now - self._window_start >= self.window_s:
            self._window_start = now
            self._window += 1
            self._counts.clear()

    def exhausted(self, key: str, limit: int | None = None) -> bool:
        """Whether ``key`` has used its window already, without taking a slot (charge with :meth:`allow` later);
        ``limit`` as in :meth:`allow`."""
        ceiling = self._limit if limit is None else limit
        if ceiling <= 0:
            return False
        self._roll()
        return self._counts.get(key, 0) >= ceiling

    def release(self, key: str, window: int) -> None:
        """Give back one slot ``key`` took in ``window`` (no-op once that window ended or the key was evicted)."""
        if self._limit <= 0 or window != self._window:
            return
        count = self._counts.get(key, 0)
        if count > 0:
            self._counts[key] = count - 1

    def tracked(self) -> int:
        return len(self._counts)


def _ip(text: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    try:
        return ipaddress.ip_address(text.strip().strip("[]"))
    except ValueError:
        return None


def _viewer_address(value: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    """``203.0.113.7:46532`` or ``2001:db8::1:46532`` (CloudFront appends ``:<port>``, IPv6 without brackets)."""
    host, sep, port = value.strip().rpartition(":")
    if not sep or not port.isdigit():
        return None
    return _ip(host)


def address_key(addr: ipaddress.IPv4Address | ipaddress.IPv6Address) -> str:
    """The limiter key: the IPv4 address, or the /64 network of an IPv6 address (an IPv4-mapped one counts as IPv4)."""
    if isinstance(addr, ipaddress.IPv6Address):
        if addr.ipv4_mapped is not None:
            return str(addr.ipv4_mapped)
        return str(ipaddress.IPv6Network(f"{addr}/{IPV6_PREFIX}", strict=False))
    return str(addr)


def client_address(request: Request, hops: int) -> str:
    """The limiter key of the caller (see the module docstring for the order of sources)."""
    viewer = _viewer_address(request.headers.get(VIEWER_ADDRESS_HEADER, ""))
    if viewer is not None:
        return address_key(viewer)
    forwarded = request.headers.get("x-forwarded-for", "")
    entries = [e.strip() for e in forwarded.split(",") if e.strip()]
    if entries:
        chosen = entries[-hops] if len(entries) >= hops else entries[0]
        addr = _ip(chosen)
        return address_key(addr) if addr is not None else chosen
    peer = request.client.host if request.client else ""
    addr = _ip(peer)
    return address_key(addr) if addr is not None else (peer or "unknown")


def public_rate_limit(request: Request) -> None:
    """Dependency for the public routes: 429 once the caller's address has used its minute."""
    limiter: FixedWindowLimiter = request.app.state.public_limiter
    hops: int = request.app.state.settings.rate_limit_xff_hops
    if not limiter.allow(client_address(request, hops)):
        raise HTTPException(status_code=429, detail="rate_limited", headers={"Retry-After": str(int(WINDOW_S))})


PublicRateLimit = Annotated[None, Depends(public_rate_limit)]
