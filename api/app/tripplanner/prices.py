"""``crm_tp_price_publish`` (AA-1152; S285 decision B2 option C, contract ``tripplanner.agency_prices.v1``): the
agency's own "from" prices on its TripPlanner pages.

The CRM owns the agency's pricing (its markup per AA product type, its rounding step, its show-prices switch), so the
CRM computes every number and hands TripPlanner the result; TripPlanner never sees AA's B2B price, the markup or a
supplier (root ADR 0019 b5 as amended by AA-1152, ADR 0008a: no AA app reads ``crm``, hence HTTP).

One price (:func:`app.proposals.rounding.from_price`, the function behind every suggestion of the builder): AA's B2B
"from" price per traveller x (1 + the agency's markup of that product type), else AA's RRP, rounded up to the agency's
step of its base currency. No date rule (the page shows the lowest, "from"):

- a tour: the lowest ``price_per_person`` of the agency's current tariff (booking.b2b.v1 ``GET /tariff``) among the
  bands that hold 2 travellers (else among all bands), and the lowest RRP the same way. A tour sold with price options
  (tariff rows with a ``price_option_ref``) uses the rows of its default option only, the price a quote that names no
  option gets (AA-1486; the default is in ``GET /products``, read only when a row has a ref, fresh in every run); the
  lowest of all options only when AA marks none as default;
- an add-on: ``GET /add-ons`` for 2 adults (each offer once, its first sellable day).

A tour or add-on AA cannot price gets no row (never a guess), nor does a tour whose default option has no tariff row
(never another option's price). With the switch off the lists are empty and TripPlanner
hides every price of the agency at once.

When: once per hour slot for every agency whose TripPlanner leads come to this CRM (:func:`app.tripplanner.leads.
routed_here`: the agency has a planner and the CRM add-on), and once at once for one agency after its owner changes the
markups, the rounding steps or the switch (:func:`enqueue_agency`). A run logs one summary line (counts and error
classes only) and never fails for one agency; Booking or TripPlanner down is counted and retried by the next slot.

Never an out-of-date price (contract rule "never a guess"): an agency this CRM no longer serves on its planner (its
leads not routed here, its CRM locked or deleted) or that Booking refuses (``unknown_partner`` / ``forbidden``: AA
stopped selling to it) gets an empty hidden list (``show_prices`` false), once per worker process (the handler keeps
the agencies it hid; a later publish clears the mark). An agency TripPlanner does not know (``unknown_tenant``: no
planner) is marked the same way, so the hourly sweep does not call TripPlanner for it again. TripPlanner also hides a
list older than its own window (setting ``tripplanner.prices.agency_stale_hours``) for a CRM that cannot publish at all.
"""

from __future__ import annotations

import datetime as dt
import logging
import uuid
from collections import Counter
from collections.abc import Callable, Mapping
from decimal import Decimal
from typing import Any

import asyncpg

from app import plan_lapse
from app.audit_export import registry
from app.booking import addons as booking_addons
from app.booking import contract
from app.booking.client import BookingClient, BookingRefusal, BookingUnavailable
from app.booking.products import ProductCache
from app.errors import Forbidden, NotFound
from app.jobs import queue
from app.jobs.kinds import TP_PRICE_PUBLISH
from app.jobs.queue import Job
from app.proposals import retail, rounding
from app.tenancy import SystemContext, system_tx
from app.tripplanner import leads, planner

log = logging.getLogger(__name__)

SLOT_SECONDS = 3600  # technical-constant: the hourly slot of the sweep (AA prices move with tariffs and FX)
MAX_ATTEMPTS = 1  # technical-constant: the next slot is the retry
HISTORY_DAYS = 7  # technical-constant: finished rows of this kind kept for the job page
SCHEDULER = "scheduler:crm_tp_price_publish"
ACTOR = "job:crm_tp_price_publish"
TWO = 2  # technical-constant: the "from" party of AA's prices (price.from.v1: per person for 2 travellers)


def _covers_two(item: contract.TariffItem) -> bool:
    return item.pax_min <= TWO and (item.pax_max is None or item.pax_max >= TWO)


def _option_rows(items: list[contract.TariffItem], product: contract.Product | None) -> list[contract.TariffItem]:
    """The rows that price a tour sold with price options: those of the default option, all of them when none is marked
    default. Empty (no price) when AA lists the tour no more, offers this agency no option of it, or has no row of the
    default one."""
    if product is None or product.price_options == ():
        return []
    default = next((o.price_option_ref for o in product.price_options or () if o.default), None)
    return items if default is None else [i for i in items if i.price_option_ref == default]


def tour_bases(
    tariff: contract.Tariff, products: Mapping[str, contract.Product] | None = None
) -> dict[str, tuple[Decimal | None, Decimal | None]]:
    """``{source_id: (lowest B2B per person, lowest RRP per person)}`` of the tariff, bands holding 2 first.

    ``products``: the agency's products by source id, needed when a row has a ``price_option_ref``. Such a tour is
    priced (B2B and RRP) from its default option's rows only, and left out when that option has none
    (:func:`_option_rows`)."""
    out: dict[str, tuple[Decimal | None, Decimal | None]] = {}
    by_tour: dict[str, list[contract.TariffItem]] = {}
    for item in tariff.items:
        by_tour.setdefault(item.source_id, []).append(item)
    for source_id, items in by_tour.items():
        if any(i.price_option_ref is not None for i in items):
            items = _option_rows(items, (products or {}).get(source_id))
            if not items:
                continue
        pick = [i for i in items if _covers_two(i)] or items
        rrps = [i.rrp_per_person for i in pick if i.rrp_per_person is not None and i.rrp_currency == tariff.currency]
        out[source_id] = (min(i.price_per_person for i in pick), min(rrps) if rrps else None)
    return out


async def _load_tour_bases(
    client: BookingClient, tenant_id: uuid.UUID, tariff: contract.Tariff
) -> dict[str, tuple[Decimal | None, Decimal | None]]:
    """:func:`tour_bases` with the agency's products, read from Booking only when a tariff row has a price option (a
    new cache each time: the default may have changed since the last run). Raises the Booking errors."""
    products = None
    if any(i.price_option_ref is not None for i in tariff.items):
        products = await ProductCache(client).products(tenant_id)
    tours = tour_bases(tariff, products)
    left_out = len({i.source_id for i in tariff.items}) - len(tours)
    if left_out:
        log.info("tp_price_publish_no_default_price tour_count=%d", left_out)
    return tours


def _text(value: Decimal, currency: str) -> str:
    whole = currency in ("VND", "JPY", "KRW") or value == value.to_integral_value()
    return format(value.quantize(rounding.ONE), "f") if whole else format(value.quantize(rounding.CENT), "f")


def price_list(
    settings: rounding.PriceSettings,
    markups: dict[str, Decimal],
    tours: dict[str, tuple[Decimal | None, Decimal | None]],
    addons: list[booking_addons.Addon],
    now: dt.datetime,
) -> dict[str, Any]:
    """The contract ``AgencyPrices`` body (no B2B price, no markup, no RRP in it: the final numbers only)."""
    currency = settings.base_currency
    step = settings.step(currency)
    body: dict[str, Any] = {"show_prices": settings.show_planner_prices, "currency": currency,
                            "computed_at": now.isoformat(), "tours": [], "addons": []}  # fmt: skip
    if not settings.show_planner_prices:
        return body
    for source_id, (b2b, rrp) in sorted(tours.items()):
        price = rounding.from_price(b2b, rrp, markups.get("trip_plan"), step)
        if price is not None:
            body["tours"].append({"source_id": source_id, "from_per_person": _text(price[0], currency)})
    for addon in sorted(addons, key=lambda a: a.component_id):
        price = rounding.from_price(addon.b2b_per_person, addon.rrp_per_person, markups.get(addon.kind), step)
        if price is not None:
            body["addons"].append({"component_id": addon.component_id, "from_per_person": _text(price[0], currency)})
    return body


def hidden_list(currency: str, now: dt.datetime) -> dict[str, Any]:
    """The contract body that hides every price of an agency (switch off, empty lists)."""
    return {"show_prices": False, "currency": currency, "computed_at": now.isoformat(), "tours": [], "addons": []}


async def _agency_inputs(ctx: SystemContext) -> tuple[bool, rounding.PriceSettings, dict[str, Decimal]]:
    """Whether the agency's TripPlanner leads come to this CRM, its settings and its markups."""
    return await leads.routed_here(ctx), await rounding.settings(ctx), await retail.markups(ctx)


async def _hide(config: Any, tenant_id: uuid.UUID, currency: str, now: dt.datetime, hidden: set[uuid.UUID],
                outcome: str) -> str:  # fmt: skip
    """Hide every price of the agency on its planner, once per process (``hidden``). An agency without a planner
    (``unknown_tenant``) shows nothing already: marked, not an error."""
    if tenant_id in hidden:
        return "skipped_hidden"
    try:
        await planner._call(config, "PUT", tenant_id, "prices", hidden_list(currency, now))  # noqa: SLF001
    except planner.PlannerRefused as exc:
        if exc.code != "unknown_tenant":
            raise
        outcome = "skipped_no_planner"
    hidden.add(tenant_id)
    return outcome


async def publish_agency(
    pool: asyncpg.Pool, client: BookingClient, config: Any, tenant_id: uuid.UUID, now: dt.datetime,
    hidden: set[uuid.UUID] | None = None,
) -> str:  # fmt: skip
    """One agency: ``published``, ``hidden_not_routed`` / ``hidden_not_partner`` (an empty hidden list sent), or
    ``skipped_hidden`` / ``skipped_no_planner``. ``hidden``: the agencies already hidden by this process. Raises the
    Booking / TripPlanner errors (a Booking refusal other than unknown_partner / forbidden included)."""
    hidden = set() if hidden is None else hidden
    async with system_tx(pool, tenant_id, actor=ACTOR) as ctx:
        await plan_lapse.guard_job(ctx, TP_PRICE_PUBLISH)  # AA-1189 D6: Forbidden -> the agency's prices are hidden
        routed, settings, markups = await _agency_inputs(ctx)
    currency = settings.base_currency
    if not routed:
        return await _hide(config, tenant_id, currency, now, hidden, "hidden_not_routed")
    tours: dict[str, tuple[Decimal | None, Decimal | None]] = {}
    addons: list[booking_addons.Addon] = []
    if settings.show_planner_prices:
        try:
            tariff = contract.tariff(await client.tariff(tenant_id, currency=currency), currency)
            if tariff.skipped and not tariff.items:
                # AA-1477: AA left every tour out (its side failed); an empty list would wipe the agency's published
                # prices for the hour. Count an error and keep the last good list (a 1.27 Booking answers 503 here).
                raise BookingUnavailable("tariff_all_skipped")
            tours = await _load_tour_bases(client, tenant_id, tariff)
            addons = await booking_addons.load(client, tenant_id, currency=currency, pax=TWO)
        except BookingRefusal as exc:
            if exc.code not in ("unknown_partner", "forbidden"):
                raise
            return await _hide(config, tenant_id, currency, now, hidden, "hidden_not_partner")
    body = price_list(settings, markups, tours, addons, now)
    await planner._call(config, "PUT", tenant_id, "prices", body)  # noqa: SLF001 — the planner module's M2M call
    hidden.discard(tenant_id)
    return "published"


class PricePublish:
    """The ``crm_tp_price_publish`` handler (``config`` / ``client`` None = not configured). A row's payload may name
    one agency (``tenant_id``, an owner's change); a slot row runs every agency."""

    def __init__(
        self,
        config: Any,
        client: BookingClient | None,
        now: Callable[[], dt.datetime] = lambda: dt.datetime.now(dt.UTC),
    ) -> None:
        self._config = config
        self._client = client
        self._now = now
        self._hidden: set[uuid.UUID] = set()  # the agencies whose prices this process hid (one PUT each)

    async def _hide_gone(self, tenant_id: uuid.UUID) -> str:
        """A locked or deleted CRM agency: hide its prices (base currency unknown: USD, the lists are empty)."""
        hide = _hide(self._config, tenant_id, "USD", self._now(), self._hidden, "hidden_agency_gone")
        return await _never_raises(hide, "skipped_agency")

    async def __call__(self, pool: asyncpg.Pool, job: Job) -> dict[str, Any]:
        if self._config is None or self._client is None:
            log.info("tp_price_publish not_configured")
            return {"status": "not_configured"}
        one = (job.payload or {}).get("tenant_id")
        tenants = [uuid.UUID(one)] if one else [a.tenant_id for a in await registry.agencies(pool)]
        counts: Counter[str] = Counter()
        errors: Counter[str] = Counter()
        for tenant_id in tenants:
            try:
                counts[await publish_agency(pool, self._client, self._config, tenant_id, self._now(),
                                            self._hidden)] += 1  # fmt: skip
            except (Forbidden, NotFound):  # the agency's CRM is locked or deleted: its prices must not stay up
                counts[await self._hide_gone(tenant_id)] += 1
            except planner.PlannerRefused as exc:
                counts[f"refused_{exc.code}"] += 1
            except (planner.PlannerUnavailable, BookingUnavailable) as exc:
                errors[getattr(exc, "error_class", None) or str(exc) or type(exc).__name__] += 1
            except (BookingRefusal, contract.ContractError) as exc:
                errors[getattr(exc, "code", None) or type(exc).__name__] += 1
            except Exception as exc:  # noqa: BLE001 — one agency's error must not hold every later agency
                errors[type(exc).__name__] += 1
                log.error("tp_price_publish_failed tenant_id=%s error_class=%s", tenant_id, type(exc).__name__)
        log.info("tp_price_publish_summary agencies=%d %s errors=%d", len(tenants),
                 " ".join(f"{k}={v}" for k, v in sorted(counts.items())), sum(errors.values()))  # fmt: skip
        return {
            "status": "ok" if not errors else "partial",
            "agency_count": len(tenants),
            **{f"{k}_count": v for k, v in sorted(counts.items())},
            "error_count": sum(errors.values()),
            "reason_code": errors.most_common(1)[0][0][:64] if errors else None,
        }


async def _never_raises(coro: Any, fallback: str) -> str:
    try:
        return await coro
    except Exception:  # noqa: BLE001 — a failed hide is counted; the next slot or TripPlanner's window hides it
        return fallback


async def enqueue_agency(conn: Any, tenant_id: uuid.UUID) -> None:
    """One run for one agency now (an owner changed its markups, rounding steps or switch), in the caller's
    transaction; a second change before it runs is the same row."""
    stamp = int(dt.datetime.now(dt.UTC).timestamp()) // 60
    await queue.enqueue(conn, TP_PRICE_PUBLISH, {"tenant_id": str(tenant_id)},
                        idempotency_key=f"{TP_PRICE_PUBLISH}:{tenant_id}:{stamp}", max_attempts=MAX_ATTEMPTS,
                        created_by=SCHEDULER)  # fmt: skip


def schedule_key(now: dt.datetime) -> str:
    return f"{TP_PRICE_PUBLISH}:slot:{int(now.timestamp()) // SLOT_SECONDS}"


class PricePublishSchedule:
    """Worker maintenance hook: one ``crm_tp_price_publish`` run per hour slot, due now, never ahead."""

    def __init__(self, now: Callable[[], dt.datetime] = lambda: dt.datetime.now(dt.UTC)) -> None:
        self._now = now
        self._done_slot: str | None = None

    async def __call__(self, pool: asyncpg.Pool) -> str | None:
        key = schedule_key(self._now())
        if self._done_slot == key:
            return None
        job_id = await queue.enqueue(pool, TP_PRICE_PUBLISH, {"purpose": "slot_schedule"}, idempotency_key=key,
                                     max_attempts=MAX_ATTEMPTS, created_by=SCHEDULER)  # fmt: skip
        await queue.prune(pool, TP_PRICE_PUBLISH, HISTORY_DAYS)
        self._done_slot = key
        return job_id
