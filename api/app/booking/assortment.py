"""The agency's AA assortment (AA-1189 D2; booking.b2b.v1 1.13 ``GET /assortment``): which AA tours it sees and sells.

AA-Booking owns the rules (root ADR 0019 b15 as amended S299) and already applies them to everything it answers this
CRM: ``GET /products`` (so the add form's product look-up, :mod:`app.booking.products`), the tariff, quotes and holds
(409 ``not_offered``). The one CRM read Booking cannot filter is the catalogue cache ``crm.aa_catalog_tour``: a
platform table, the same for every agency, that ``GET /crm/v1/aa/catalog`` searches. :class:`AssortmentCache` reads the
agency's rules from Booking and the route keeps only the tours they offer.

**Rule** (the contract's): a tour rule beats a country rule, a country rule beats the mode (``all``: every tour not
denied; ``allow_list``: only allowed countries and tours).

**Freshness**: kept :data:`TTL_S` per agency (a rule approved in Booking shows here within a minute). Booking down or
any refusal but the two below (``forbidden`` included: a client binding problem is not "no rules"): the last answer
is used however old (stale-if-error); with no answer ever, 503 ``booking_unavailable`` (fail closed: no search ever
shows a tour the agency may not be offered). An agency AA has not activated (``unknown_partner``) and an environment
without Booking see the whole catalogue: they cannot quote anything anyway.

**Where**: :func:`member_offer` (the membership check first, then Booking, outside any transaction) feeds
:func:`app.catalog.store.search`, the one catalogue search of the CRM (``GET /crm/v1/aa/catalog`` and the campaign
editor's AA tour picker), which applies the rule in SQL before the LIMIT. A tour without a known country is not
offered while any country is denied (fail closed), unless its own tour rule allows it.
"""

from __future__ import annotations

import re
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from app.booking.client import BookingClient, BookingRefusal, BookingUnavailable
from app.errors import Unavailable
from app.permissions import Action
from app.tenancy import tenant_tx

TTL_S = 60  # technical-constant: cache life of one agency's rules, not a business value
MODES = ("all", "allow_list")
EFFECTS = ("allow", "deny")
_ISO2 = re.compile(r"^[A-Z]{2}$")


class AssortmentContractError(ValueError):
    pass


@dataclass(frozen=True)
class Assortment:
    mode: str = "all"
    countries: dict[str, str] = field(default_factory=dict)
    tours: dict[str, str] = field(default_factory=dict)

    @property
    def restricted(self) -> bool:
        return self.mode != "all" or bool(self.countries) or bool(self.tours)

    def offers(self, source_id: str | None, country_code: str | None) -> bool:
        tour = self.tours.get(source_id) if source_id else None
        if tour is not None:
            return tour == "allow"
        if not country_code and "deny" in self.countries.values():
            return False  # a country deny cannot be checked on a tour without a known country (fail closed)
        place = self.countries.get(country_code.upper()) if country_code else None
        if place is not None:
            return place == "allow"
        return self.mode == "all"

    def sql_params(self) -> tuple[list[str], list[str], list[str], list[str], bool]:
        """``(allowed tours, denied tours, allowed countries, denied countries, mode default)`` for
        :data:`app.catalog.store.OFFERED_SQL` (the same rule in SQL, applied before the LIMIT)."""
        return (
            sorted(k for k, v in self.tours.items() if v == "allow"),
            sorted(k for k, v in self.tours.items() if v == "deny"),
            sorted(k for k, v in self.countries.items() if v == "allow"),
            sorted(k for k, v in self.countries.items() if v == "deny"),
            self.mode == "all",
        )


OPEN = Assortment()


def parse(data: Any) -> Assortment:
    """The contract ``Assortment`` body; :class:`AssortmentContractError` on any other shape."""
    if not isinstance(data, dict) or data.get("mode") not in MODES:
        raise AssortmentContractError("assortment: mode")
    countries: dict[str, str] = {}
    for item in data.get("countries") or []:
        code, effect = (item or {}).get("country_code"), (item or {}).get("effect")
        if not isinstance(code, str) or not _ISO2.match(code) or effect not in EFFECTS:
            raise AssortmentContractError("assortment: countries")
        countries[code] = effect
    tours: dict[str, str] = {}
    for item in data.get("tours") or []:
        source_id, effect = (item or {}).get("source_id"), (item or {}).get("effect")
        if not isinstance(source_id, str) or not 1 <= len(source_id) <= 128 or effect not in EFFECTS:
            raise AssortmentContractError("assortment: tours")
        tours[source_id] = effect
    return Assortment(mode=data["mode"], countries=countries, tours=tours)


class AssortmentCache:
    def __init__(self, client: BookingClient, *, ttl_s: float = TTL_S, clock: Callable[[], float] = time.monotonic):
        self._client = client
        self._ttl_s = ttl_s
        self._clock = clock
        self._cache: dict[uuid.UUID, tuple[float, Assortment]] = {}

    async def get(self, tenant_id: uuid.UUID) -> Assortment:
        cached = self._cache.get(tenant_id)
        if cached is not None and self._clock() < cached[0]:
            return cached[1]
        try:
            offer = parse(await self._client.assortment(tenant_id))
        except BookingRefusal as exc:
            if exc.code == "unknown_partner":
                return OPEN  # not an activated AA partner: nothing to quote, the catalogue stays browsable
            return self._stale(cached)
        except (BookingUnavailable, AssortmentContractError):
            return self._stale(cached)
        self._cache[tenant_id] = (self._clock() + self._ttl_s, offer)
        return offer

    @staticmethod
    def _stale(cached: tuple[float, Assortment] | None) -> Assortment:
        if cached is not None:
            return cached[1]
        raise Unavailable("booking_unavailable", "AA cannot be reached right now; try again in a minute")


async def member_offer(
    request: Any, pool: Any, caller: Any, tenant_id: uuid.UUID, action: Action, *, tx: Any = tenant_tx
) -> Assortment:
    """The calling member's agency assortment: the membership check first (its own short transaction, so Booking is
    never asked for an agency the caller is not a member of), then Booking through the app's cache, with no
    connection held while it answers. No Booking client on this environment: every tour."""
    async with tx(pool, caller, tenant_id, action=action):  # the route's own tenant_tx
        pass
    cache = getattr(request.app.state, "aa_assortment", None)
    return await cache.get(tenant_id) if cache is not None else OPEN
