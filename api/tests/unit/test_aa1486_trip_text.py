"""AA-1486 item 4 — the agency's own text on the hosted tour page: the CIS read (catalog.http.v1 1.8), the process cache
and the limits of ``GET /crm/public/v1/forms/{key}/tour-text``. No DB, no network; invented names only."""

from __future__ import annotations

import asyncio
import uuid
from collections import Counter
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app import platform_settings as ps
from app.catalog.client import CatalogClient, CatalogUnavailable
from app.errors import NotFound, RateLimited, Unavailable
from app.intake import trip_text
from app.intake.trip_text import AGENCY_SQL, RETRY_S, TripTexts
from app.main import create_app
from app.routers import public as public_router
from tests.aa_fakes import FakeCis, catalog_config, tenant_text
from tests.tokens import LocalPools

A = uuid.UUID("a0000000-0000-4000-8000-000000001486")
B = uuid.UUID("b0000000-0000-4000-8000-000000001486")
KEY_A, KEY_A2, KEY_B, KEY_X = "a" * 22, "c" * 22, "b" * 22, "x" * 22
TOUR = "T-1486/x"


class World:
    """The agencies behind the form keys, the CRM's tour catalogue, the clock and the calls."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, cache_s: int = 60) -> None:
        self.keys = {KEY_A: A, KEY_A2: A, KEY_B: B}
        self.names = {A: "Lantern Travel", B: "Harbour Travel"}
        self.tours = {TOUR}
        self.now = 1000.0
        self.cache_s = cache_s
        self.db = 0
        self.open = 0
        self.misses = 0
        self.exhausted = False
        self.reads: Counter[uuid.UUID] = Counter()
        self.ceilings: set[int] = set()
        self.cis = FakeCis(tenant_texts={(str(A), TOUR): tenant_text(A, TOUR, "Lantern bay")})
        monkeypatch.setattr(trip_text, "intake_tx", self.intake_tx)
        monkeypatch.setattr(ps, "get", lambda key, *a: self.cache_s if key == ps.TRIP_PAGE_TEXT_CACHE_S else 60)
        self.texts = TripTexts(catalog_config(self), clock=lambda: self.now)  # type: ignore[arg-type]

    async def __call__(self, *args: Any) -> Any:  # the CIS transport
        assert self.open == 0, "CIS is asked after the database transaction closed"
        await asyncio.sleep(0)
        return await self.cis(*args)

    @asynccontextmanager
    async def intake_tx(self, _pool: Any, key: str) -> AsyncIterator[Any]:
        self.db += 1
        if key not in self.keys:
            raise NotFound("form_not_found")
        tenant = self.keys[key]

        async def fetchrow(sql: str, *args: Any) -> Any:
            assert sql == AGENCY_SQL and args == (tenant,)
            return {"display_name": self.names[tenant], "public_price_per_minute": 25 if tenant == A else None}

        async def fetchval(_sql: str, tour: str) -> Any:
            return 1 if tour in self.tours else None

        self.open += 1
        try:
            yield SimpleNamespace(tenant_id=tenant, conn=SimpleNamespace(fetchrow=fetchrow, fetchval=fetchval)), None
        finally:
            self.open -= 1

    def _miss(self) -> None:
        self.misses += 1

    def _quota(self, tenant: uuid.UUID, ceiling: int) -> bool:
        self.reads[tenant] += 1
        self.ceilings.add(ceiling)
        return self.reads[tenant] <= ceiling

    async def read(self, key: str = KEY_A, tour: str = TOUR) -> dict[str, Any]:
        return await self.texts.read(
            None,  # type: ignore[arg-type]
            key,
            tour,
            miss_exhausted=lambda: self.exhausted,
            count_miss=self._miss,
            agency_quota=self._quota,
            quota_window_s=60,
        )


@pytest.fixture
def world(monkeypatch: pytest.MonkeyPatch) -> World:
    return World(monkeypatch)


# ── the CIS read ─────────────────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_the_client_keeps_the_public_fields_only() -> None:
    cis = FakeCis(tenant_texts={(str(A), TOUR): tenant_text(A, TOUR, "Lantern bay", status="approved")})
    client = CatalogClient(catalog_config(cis))
    text = await client.get_tenant_text(A, TOUR)
    assert text is not None and set(text) == {
        "title", "subtitle", "summary", "highlights", "itinerary_text", "seo_title", "seo_meta", "country", "duration",
        "ai",
    }  # fmt: skip
    assert text["ai"]["ai_generated"] is True and text["ai"]["human_edited"] is True
    assert await client.get_tenant_text(B, TOUR) is None


@pytest.mark.parametrize(
    "broken",
    [
        {"tenant_id": str(B)},
        {"source_id": "T-other"},
        {"title": ""},
        {"highlights": [7]},
        {"summary": 7},
        {"ai": None},
        {"ai": {"ai_generated": "yes", "generator": "x"}},
    ],
)
@pytest.mark.asyncio
async def test_an_answer_for_another_agency_or_a_broken_one_is_a_fault(broken: dict[str, Any]) -> None:
    cis = FakeCis(tenant_texts={(str(A), TOUR): tenant_text(A, TOUR, "Lantern bay") | broken})
    with pytest.raises(CatalogUnavailable) as e:
        await CatalogClient(catalog_config(cis)).get_tenant_text(A, TOUR)
    assert e.value.error_class == "cis_contract"


@pytest.mark.parametrize("body", [b"", b'{"error": "not_found"}', b'{"reason": "other"}', b"[]"])
@pytest.mark.asyncio
async def test_a_404_without_a_known_reason_is_a_fault(body: bytes) -> None:
    from app.cis.http import HttpResponse
    from tests.aa_fakes import TOKEN_URL

    cis = FakeCis()

    async def transport(method: str, url: str, headers: Any, sent: Any, timeout_s: float) -> HttpResponse:
        if url == TOKEN_URL:
            return await cis(method, url, headers, sent, timeout_s)
        return HttpResponse(404, body)

    with pytest.raises(CatalogUnavailable):
        await CatalogClient(catalog_config(transport)).get_tenant_text(A, TOUR)  # type: ignore[arg-type]


# ── agency isolation ─────────────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_a_key_opens_only_its_own_agencys_text(world: World) -> None:
    a = await world.read(KEY_A)
    b = await world.read(KEY_B)
    assert a["agency_name"] == "Lantern Travel" and a["text"]["title"] == "Lantern bay"
    assert b == {"agency_name": "Harbour Travel", "text": None}
    world.cis.tenant_texts[(str(B), TOUR)] = tenant_text(B, TOUR, "Harbour bay")
    world.now += 61
    assert (await world.read(KEY_B))["text"]["title"] == "Harbour bay"
    assert (await world.read(KEY_A))["text"]["title"] == "Lantern bay"
    assert str(A) not in str(a) and "e1000000" not in str(a) and set(a) == {"agency_name", "text"}


# ── the cache ────────────────────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_a_repeated_view_reads_nothing_and_a_withdrawn_text_leaves_within_the_window(world: World) -> None:
    await world.read()
    await world.read()
    assert (world.db, world.cis.calls["tenant_text"], world.reads[A]) == (1, 1, 1)
    await world.read(KEY_A2)  # another form of the same agency shares the text
    assert (world.db, world.cis.calls["tenant_text"]) == (2, 1)
    world.cis.tenant_texts.clear()
    world.now += 59
    assert (await world.read())["text"] is not None
    world.now += 1
    assert (await world.read())["text"] is None
    assert (await world.read())["text"] is None  # "no text" is kept too
    assert world.cis.calls["tenant_text"] == 2


@pytest.mark.asyncio
async def test_zero_keeps_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    world = World(monkeypatch, cache_s=0)
    await world.read()
    world.cis.tenant_texts.clear()
    assert (await world.read())["text"] is None


@pytest.mark.asyncio
async def test_simultaneous_first_views_share_one_read(world: World) -> None:
    answers = await asyncio.gather(*(world.read() for _ in range(20)))
    assert all(a["text"]["title"] == "Lantern bay" for a in answers)
    assert (world.db, world.cis.calls["tenant_text"], world.reads[A]) == (1, 1, 1)


@pytest.mark.asyncio
async def test_a_cis_fault_is_503_and_is_tried_again_soon(world: World) -> None:
    world.cis.down = True
    for _ in range(3):
        with pytest.raises(Unavailable) as e:
            await world.read()
        assert e.value.code == "agency_text_unavailable"
    assert world.reads[A] == 1  # answered from memory, not asked three times
    world.cis.down = False
    world.now += RETRY_S
    assert (await world.read())["text"]["title"] == "Lantern bay"


@pytest.mark.asyncio
async def test_without_a_cis_configuration_it_is_503(world: World) -> None:
    world.texts = TripTexts(None, clock=lambda: world.now)
    with pytest.raises(Unavailable):
        await world.read()


@pytest.mark.asyncio
async def test_the_memory_is_bounded(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(trip_text, "MAX_KEYS", 1)
    monkeypatch.setattr(trip_text, "MAX_TEXTS", 1)
    await world.read(KEY_A)
    await world.read(KEY_B)
    assert list(world.texts._agencies) == [KEY_B] and list(world.texts._texts) == [(B, TOUR)]
    assert not world.texts._locks


# ── the limits ───────────────────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_unknown_keys_count_against_the_address_and_known_ones_never_wait_on_it(world: World) -> None:
    await world.read(KEY_A)
    with pytest.raises(NotFound):
        await world.read(KEY_X)
    assert world.misses == 1
    world.exhausted = True
    before = world.db
    with pytest.raises(RateLimited) as e:
        await world.read(KEY_X)
    assert e.value.code == "rate_limited" and world.db == before
    world.now += 61
    assert (await world.read(KEY_A))["text"] is not None


@pytest.mark.asyncio
async def test_a_disabled_key_is_forgotten_within_the_window(world: World) -> None:
    await world.read(KEY_A)
    del world.keys[KEY_A]
    world.now += 60
    with pytest.raises(NotFound):
        await world.read(KEY_A)
    assert KEY_A not in world.texts._agencies and world.misses == 1


@pytest.mark.asyncio
async def test_an_unknown_tour_never_reaches_cis_and_random_tours_stop_at_the_agencys_ceiling(world: World) -> None:
    for i in range(25):
        assert (await world.read(KEY_A, f"random-{i}"))["text"] is None
    before = world.db
    with pytest.raises(RateLimited) as e:
        await world.read(KEY_A, "random-26")
    assert e.value.code == "agency_rate_limited" and world.db == before
    assert world.cis.calls["tenant_text"] == 0
    assert (await world.read(KEY_B, "random-1"))["text"] is None  # the other agency has its own reads
    assert world.ceilings == {25, 60}  # the agency's own value, else the platform default


# ── the route ────────────────────────────────────────────────────────────────────────────────────


def test_the_route(monkeypatch: pytest.MonkeyPatch) -> None:
    pools = LocalPools()
    settings = pools.settings()
    app = create_app(settings, verifier=pools.verifier(settings), keys=object())

    async def pool(_request: Any) -> object:
        return object()

    monkeypatch.setattr(public_router, "request_pool", pool)
    world = World(monkeypatch)
    app.state.trip_texts = world.texts
    url = f"/crm/public/v1/forms/{KEY_A}/tour-text"
    with TestClient(app, base_url="https://go.test") as client:
        res = client.get(url, params={"tour": TOUR})
        assert res.status_code == 200 and res.headers["cache-control"] == "no-store"
        assert res.json()["agency_name"] == "Lantern Travel" and str(A) not in res.text
        assert client.get(url).status_code == 422
        assert client.get(url, params={"tour": "x" * 129}).status_code == 422
        assert client.get("/crm/public/v1/forms/short/tour-text", params={"tour": TOUR}).status_code == 422
        limit = app.state.trip_text_miss_limiter._limit
        missing = f"/crm/public/v1/forms/{KEY_X}/tour-text"
        answers = [client.get(missing, params={"tour": TOUR}).status_code for _ in range(limit + 1)]
        assert answers == [404] * limit + [429]
        # The page's caller is one address for every visitor: genuine views are never refused by it.
        for _ in range(limit + 5):
            assert client.get(url, params={"tour": TOUR}).status_code == 200
