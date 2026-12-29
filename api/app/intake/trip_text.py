"""The agency's own text of one tour, for the hosted tour page (AA-1486 item 4, root ADR 0019 d10).

``GET /crm/public/v1/forms/{public_key}/tour-text?tour=<catalogue key>``: the page ``/trip/<tour id>?f=<form key>``
asks for the text of the agency whose form key its link carries. The agency is resolved from the key inside
:func:`app.tenancy.intake_tx` (never from the request), the text is read from CIS (``catalog.http.v1`` 1.8
``getTenantTourText``) after that transaction closed, and the answer holds the agency's name and text only: no tenant
id, version, status or price. ``text`` None = no publishable text (the page shows AA's page under AA's name).

What bounds the work of this anonymous route (its usual caller is the web server, so every visitor shares one address
and a per-address limit on every call would stop genuine page views):

- answers are kept in process per agency and tour for ``crm.trip_page.agency_text_cache_s`` seconds, "no text"
  included, and the key's agency for the same time, so a withdrawn text or a disabled key counts within that window; 0
  keeps nothing. A repeated view costs neither a database nor a CIS read, and simultaneous first views share one read;
- a key this process never resolved is refused 429 once its caller's address has used up its minute of unknown keys
  (``miss_exhausted`` / ``count_miss``, the pattern of the Twilio hooks), so random keys stay cheap and the keys
  already in use are not affected. The ceiling is high (``TRIP_KEY_MISSES_PER_MINUTE``) because that address is the web
  server's. A miss is counted after its lookup, so requests in flight at once can pass the ceiling by their own number,
  which the connection gate of the public routes bounds;
- CIS is asked only for a tour of the AA catalogue the CRM knows (``crm.aa_catalog_tour``). An unknown tour counts
  against the caller's address the same way, in a bucket of its own, and never against the agency: the form key is
  public, so one caller could otherwise use up the agency's reads. A tour this process has seen in the catalogue does
  not wait on that bucket. A value the database refuses counts as an unknown tour;
- a CIS read takes one of the agency's reads a minute (``agency_quota``: the agency's ``public_price_per_minute``
  value as for the "Book now" widget, in its own bucket, and never under the platform's default): 429
  ``agency_rate_limited``. One address may take half of them (:func:`address_share`), so a direct caller who cycles
  real tours leaves the other half to the page. Reading again a text the page already shows is not charged (at most
  one read per window and text; with a window of 0 it is), so nobody can take a shown text off the page by using up
  the agency's reads with other tours; "no text" answers are kept apart from the texts, so they cannot push a shown
  one out of memory either.

Not closed: callers on several addresses together can still use up one agency's reads. New texts of that agency then
show AA's page until a genuine view gets a read; texts already shown stay. The bucket of unknown keys is shared by all
visitors of the web as well: 30 addresses at the web's stop of 20 fill it, and then the first view of a key this process
has not resolved yet shows AA's page for the rest of that minute.
"""

from __future__ import annotations

import asyncio
import logging
import time
import uuid
import weakref
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass, replace
from typing import Any, Literal

import asyncpg

from app import platform_settings as ps
from app.catalog.client import CatalogClient, CatalogConfig, CatalogUnavailable
from app.errors import NotFound, RateLimited, Unavailable
from app.intake.booking_settings import default_price_checks
from app.tenancy import intake_tx

log = logging.getLogger(__name__)

# Per-process memory bounds (the least recently used entry is dropped).
MAX_KEYS = 2000  # technical-constant: memory bound of the key cache
MAX_TEXTS = 1000  # technical-constant: memory bound of the text cache, and of the "no text" answers beside it
MAX_TOURS = 5000  # technical-constant: memory bound of the known and of the unknown tour keys
# technical-constant: how long a failed CIS read is answered from memory, so waiting views do not queue on a dead CIS
# (also the least time an unknown tour is remembered)
RETRY_S = 5.0

AGENCY_SQL = """
SELECT t.display_name, s.public_price_per_minute
  FROM crm.tenant t LEFT JOIN crm.tenant_settings s ON s.tenant_id = t.tenant_id
 WHERE t.tenant_id = $1
"""
KNOWN_TOUR_SQL = "SELECT 1 FROM crm.aa_catalog_tour WHERE source_system = 'cis' AND source_id = $1"

AgencyQuota = Callable[[uuid.UUID, int], bool]
# What an anonymous caller can miss, each counted on its own per address.
MissKind = Literal["key", "tour"]


@dataclass(frozen=True)
class _Agency:
    tenant_id: uuid.UUID
    name: str
    ceiling: int
    read_at: float


@dataclass(frozen=True)
class _Text:
    text: dict[str, Any] | None
    read_at: float
    failed: bool = False
    shown: bool = False  # CIS's last answer held a text (kept through a failed read)


def address_share(ceiling: int) -> int:
    """How many of an agency's reads a minute one address may take: half, rounded up."""
    return (ceiling + 1) // 2


def _keep(store: OrderedDict[Any, Any], key: Any, value: Any, limit: int) -> None:
    store[key] = value
    store.move_to_end(key)
    while len(store) > limit:
        store.popitem(last=False)


class TripTexts:
    """The reader and its process cache (one per API task)."""

    def __init__(self, config: CatalogConfig | None, *, clock: Callable[[], float] = time.monotonic) -> None:
        self._client = CatalogClient(config) if config is not None else None
        self._clock = clock
        self._agencies: OrderedDict[str, _Agency] = OrderedDict()
        self._texts: OrderedDict[tuple[uuid.UUID, str], _Text] = OrderedDict()  # shown texts only
        self._blanks: OrderedDict[tuple[uuid.UUID, str], _Text] = OrderedDict()  # "no text" and failed first reads
        self._known_tours: OrderedDict[str, None] = OrderedDict()
        self._unknown_tours: OrderedDict[str, float] = OrderedDict()  # tour -> read_at
        self._locks: weakref.WeakValueDictionary[tuple[str, str], asyncio.Lock] = weakref.WeakValueDictionary()

    def _cached(self, public_key: str, tour: str) -> dict[str, Any] | None:
        now = self._clock()
        agency = self._agencies.get(public_key)
        if agency is None or not self._live(agency.read_at, self._window()):
            return None
        self._agencies.move_to_end(public_key)
        if self._live(self._unknown_tours.get(tour), max(self._window(), RETRY_S)):
            return _answer(agency, _Text(None, now))
        found = self._fresh((agency.tenant_id, tour))
        return _answer(agency, found) if found is not None else None

    def _live(self, read_at: float | None, window: float) -> bool:
        """Whether an entry still counts, by its age under the window in force now: a shorter setting (a withdrawal in
        a hurry) also takes effect on what is already in memory."""
        return read_at is not None and self._clock() - read_at < window

    def _found(self, slot: tuple[uuid.UUID, str]) -> _Text | None:
        return self._texts.get(slot) or self._blanks.get(slot)

    def _fresh(self, slot: tuple[uuid.UUID, str]) -> _Text | None:
        found = self._found(slot)
        if found is None or not self._live(found.read_at, RETRY_S if found.failed else self._window()):
            return None
        (self._texts if found.shown else self._blanks).move_to_end(slot)
        return found

    def _store(self, slot: tuple[uuid.UUID, str], found: _Text) -> None:
        self._texts.pop(slot, None)
        self._blanks.pop(slot, None)
        _keep(self._texts if found.shown else self._blanks, slot, found, MAX_TEXTS)

    def _charged(self, slot: tuple[uuid.UUID, str]) -> bool:
        """Whether a read of this slot takes one of the agency's reads: it asks CIS, for a text not shown already
        (with a window of 0 nothing is kept, so every read counts)."""
        if self._fresh(slot) is not None:
            return False
        found = self._found(slot)
        return found is None or not found.shown or self._window() <= 0

    async def read(
        self,
        pool: asyncpg.Pool,
        public_key: str,
        tour: str,
        *,
        miss_exhausted: Callable[[MissKind], bool],
        count_miss: Callable[[MissKind], object],
        agency_quota: AgencyQuota,
        quota_window_s: int,
    ) -> dict[str, Any]:
        """``{agency_name, text}``. 404 ``form_not_found``; 429; 503 ``agency_text_unavailable`` when CIS cannot
        answer (the page then shows AA's page)."""
        hit = self._cached(public_key, tour)
        if hit is not None:
            return hit
        lock = self._locks.setdefault((public_key, tour), asyncio.Lock())
        async with lock:
            hit = self._cached(public_key, tour)
            if hit is not None:
                return hit
            known = self._agencies.get(public_key)
            if self._refused(known, tour, miss_exhausted):
                raise RateLimited("rate_limited", quota_window_s)

            def charge(agency: _Agency) -> None:
                if self._charged((agency.tenant_id, tour)) and not agency_quota(agency.tenant_id, agency.ceiling):
                    raise RateLimited("agency_rate_limited", quota_window_s)

            first = known if tour in self._known_tours else None
            if first is not None:
                charge(first)  # before the database: once the agency's reads are used up, a refusal stays cheap
            agency, in_catalogue = await self._resolve_counted(pool, public_key, tour, count_miss)
            if not in_catalogue:
                count_miss("tour")
                return _answer(agency, _Text(None, self._clock()))
            if first is None:
                charge(agency)
            return _answer(agency, await self._text(agency.tenant_id, tour))

    def _refused(self, known: _Agency | None, tour: str, miss_exhausted: Callable[[MissKind], bool]) -> bool:
        """Whether the caller's address has used up its misses for what this process does not know of the request."""
        if known is None and miss_exhausted("key"):
            return True
        return tour not in self._known_tours and miss_exhausted("tour")

    async def _text(self, tenant_id: uuid.UUID, tour: str) -> _Text:
        slot = (tenant_id, tour)
        cached = self._fresh(slot)  # another form key of the same agency may have read it
        if cached is not None:
            return cached
        found = await self._fetch(tenant_id, tour)
        last = self._found(slot)
        if found.failed and last is not None:
            found = replace(found, shown=last.shown)
        self._store(slot, found)
        return found

    def _remember_tour(self, tour: str, in_catalogue: bool) -> None:
        if in_catalogue:
            self._unknown_tours.pop(tour, None)
            _keep(self._known_tours, tour, None, MAX_TOURS)
        else:
            self._known_tours.pop(tour, None)
            _keep(self._unknown_tours, tour, self._clock(), MAX_TOURS)

    def _window(self) -> int:
        return int(ps.get(ps.TRIP_PAGE_TEXT_CACHE_S))

    async def _resolve_counted(
        self, pool: asyncpg.Pool, public_key: str, tour: str, count_miss: Callable[[MissKind], object]
    ) -> tuple[_Agency, bool]:
        """:meth:`_resolve`, with an unknown key or a value the database refuses counted against the address."""
        try:
            return await self._resolve(pool, public_key, tour)
        except NotFound:
            self._agencies.pop(public_key, None)
            count_miss("key")
            raise
        except asyncpg.DataError:
            count_miss("tour")
            raise

    async def _resolve(self, pool: asyncpg.Pool, public_key: str, tour: str) -> tuple[_Agency, bool]:
        async with intake_tx(pool, public_key) as (ctx, _form):
            row = await ctx.conn.fetchrow(AGENCY_SQL, ctx.tenant_id)
            in_catalogue = await ctx.conn.fetchval(KNOWN_TOUR_SQL, tour) is not None
            tenant_id = ctx.tenant_id
        # Never under the platform's default: an agency lowers its number against price scraping, and half of a low one
        # would leave all visitors of its tour pages (one address, the web server) a handful of new texts a minute.
        ceiling = max(int(row["public_price_per_minute"] or 0), default_price_checks())
        agency = _Agency(tenant_id, row["display_name"], ceiling, self._clock())
        _keep(self._agencies, public_key, agency, MAX_KEYS)
        self._remember_tour(tour, in_catalogue)
        return agency, in_catalogue

    async def _fetch(self, tenant_id: uuid.UUID, tour: str) -> _Text:
        if self._client is None:
            return _Text(None, self._clock(), failed=True)
        try:
            text = await self._client.get_tenant_text(tenant_id, tour)
        except CatalogUnavailable as exc:
            log.warning("crm_trip_text_unavailable error=%s", exc.error_class)
            return _Text(None, self._clock(), failed=True)
        return _Text(text, self._clock(), shown=text is not None)


def _answer(agency: _Agency, found: _Text) -> dict[str, Any]:
    if found.failed:
        raise Unavailable("agency_text_unavailable", "the agency's text cannot be read right now")
    return {"agency_name": agency.name, "text": found.text}
