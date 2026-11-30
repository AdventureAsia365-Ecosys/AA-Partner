"""AA-1189 D2: the agency's AA assortment (booking.b2b.v1 1.13 ``GET /assortment``) in the CRM — the contract parse, the
rule (tour > country > mode), the per-agency cache (fresh for a minute, stale-if-error, fail closed with no answer ever,
an agency AA has not activated sees the whole catalogue) and the catalogue search route, which keeps only the offered
tours before the limit. Booking's own refusal of such a tour (409 ``not_offered``) maps to ``aa_tour_not_offered``."""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app import margin
from app.booking import sync
from app.booking.assortment import OPEN, Assortment, AssortmentCache, AssortmentContractError, parse
from app.booking.client import BookingRefusal, BookingUnavailable
from app.catalog import store
from app.errors import Unavailable
from app.main import create_app
from app.proposals import aa_options
from app.routers import aa as router
from app.routers import campaigns as campaigns_router
from tests.tokens import LocalPools
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import TENANT, fake_tx, tenant_ctx

BODY = {
    "mode": "all",
    "restricted": True,
    "countries": [{"country_code": "VN", "effect": "deny"}],
    "tours": [{"source_system": "cis", "source_id": "hanoi", "effect": "allow"}],
}


class _Client:
    def __init__(self, *answers: Any) -> None:
        self.answers = list(answers)
        self.calls = 0

    async def assortment(self, tenant_id: uuid.UUID) -> Any:
        self.calls += 1
        answer = self.answers.pop(0) if len(self.answers) > 1 else self.answers[0]
        if isinstance(answer, Exception):
            raise answer
        return answer


class _Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def test_parse_and_the_rule() -> None:
    offer = parse(BODY)
    assert offer == Assortment(countries={"VN": "deny"}, tours={"hanoi": "allow"})
    assert offer.offers("hanoi", "VN") and not offer.offers("halong", "VN") and offer.offers("bkk", "TH")
    allow_list = parse({"mode": "allow_list", "countries": [{"country_code": "TH", "effect": "allow"}], "tours": []})
    assert allow_list.offers("bkk", "th") and not allow_list.offers("halong", "VN") and not allow_list.offers("x", None)
    assert parse({"mode": "all", "restricted": False, "countries": [], "tours": []}) == OPEN and not OPEN.restricted


@pytest.mark.parametrize(
    "bad",
    [None, {"mode": "some"}, {"mode": "all", "countries": [{"country_code": "vn", "effect": "deny"}]},
     {"mode": "all", "tours": [{"source_id": "", "effect": "deny"}]},
     {"mode": "all", "countries": [{"country_code": "VN", "effect": "inherit"}]}],
)  # fmt: skip
def test_a_body_outside_the_contract_is_refused(bad: Any) -> None:
    with pytest.raises(AssortmentContractError):
        parse(bad)


@pytest.mark.asyncio
async def test_cache_fresh_then_stale_if_error_then_refreshed() -> None:
    clock = _Clock()
    client = _Client(BODY, BookingUnavailable("booking_unreachable"), {**BODY, "countries": []})
    cache = AssortmentCache(client, ttl_s=60, clock=clock)  # type: ignore[arg-type]
    first = await cache.get(TENANT)
    assert first.countries == {"VN": "deny"} and await cache.get(TENANT) is first and client.calls == 1
    clock.now += 61
    assert await cache.get(TENANT) is first and client.calls == 2  # Booking down: the last answer, however old
    assert (await cache.get(TENANT)).countries == {} and client.calls == 3  # back: the new rules


@pytest.mark.asyncio
async def test_cache_fails_closed_without_any_answer_and_opens_for_a_partner_not_activated() -> None:
    down = AssortmentCache(_Client(BookingUnavailable("booking_unreachable")))  # type: ignore[arg-type]
    with pytest.raises(Unavailable):
        await down.get(TENANT)
    broken = AssortmentCache(_Client({"mode": "nope"}))  # type: ignore[arg-type]
    with pytest.raises(Unavailable):
        await broken.get(TENANT)
    inactive = AssortmentCache(_Client(BookingRefusal(403, "unknown_partner")))  # type: ignore[arg-type]
    assert await inactive.get(TENANT) is OPEN
    older = AssortmentCache(_Client(BookingRefusal(404, "not_found")))  # type: ignore[arg-type]
    with pytest.raises(Unavailable):  # a Booking before 1.13: no rules known, fail closed (ship Booking first)
        await older.get(TENANT)


def test_bookings_not_offered_refusal_is_mapped() -> None:
    err = aa_options._refusal(BookingRefusal(409, "not_offered"))
    assert getattr(err, "code", None) == "aa_tour_not_offered"
    assert sync.REFUSED_SUB["not_offered"] == "not_served"


def test_sql_params_and_the_unknown_country_rule() -> None:
    offer = parse(BODY)
    assert offer.sql_params() == (["hanoi"], [], [], ["VN"], True)
    assert not offer.offers("nowhere", None)  # a country is denied: a tour without a country fails closed
    assert offer.offers("hanoi", None)  # unless its own tour rule allows it
    assert Assortment(countries={"TH": "allow"}).offers("nowhere", None)  # no deny: the mode decides
    assert OPEN.sql_params() == ([], [], [], [], True)


@pytest.mark.asyncio
async def test_a_forbidden_answer_is_not_every_tour() -> None:
    """``forbidden`` (a client binding problem) is stale-if-error, else 503; only unknown_partner is "every tour"."""
    clock = _Clock()
    client = _Client(BODY, BookingRefusal(403, "forbidden"))
    cache = AssortmentCache(client, ttl_s=60, clock=clock)  # type: ignore[arg-type]
    first = await cache.get(TENANT)
    clock.now += 61
    assert await cache.get(TENANT) is first
    with pytest.raises(Unavailable):
        await AssortmentCache(_Client(BookingRefusal(403, "forbidden"))).get(TENANT)  # type: ignore[arg-type]


@pytest.fixture(scope="module")
def pools() -> LocalPools:
    return LocalPools()


def _app(pools: LocalPools, monkeypatch: pytest.MonkeyPatch, module: Any, role: str = "agent") -> tuple[Any, dict]:
    settings = pools.settings()
    app = create_app(settings, verifier=pools.verifier(settings), keys=object(), booking_client=None)
    app.state.aa_assortment = AssortmentCache(_Client(BODY))  # type: ignore[arg-type]
    ctx = tenant_ctx(ScriptedConn(), role=role)
    tx_calls: list[int] = []

    def tx(*a: Any, **kw: Any) -> Any:
        tx_calls.append(1)
        margin.current_member_role.set(role)
        return fake_tx(ctx)(*a, **kw)

    async def pool(_request: Any) -> object:
        return object()

    monkeypatch.setattr(module, "request_pool", pool)
    monkeypatch.setattr(module, "tenant_tx", tx)
    headers = {"Authorization": f"Bearer {pools.partner_web()}", "X-AA-Tenant-Id": str(TENANT)}
    return (TestClient(app), ctx, tx_calls), headers


def _searched(ctx: Any) -> tuple[Any, ...]:
    return ctx.conn.sql("FROM crm.aa_catalog_tour WHERE source_system = 'cis' AND served_state")[0]


def test_the_catalogue_search_applies_the_assortment_in_sql_before_the_limit(
    pools: LocalPools, monkeypatch: pytest.MonkeyPatch
) -> None:
    (client, ctx, tx_calls), headers = _app(pools, monkeypatch, router)
    r = client.get("/crm/v1/aa/catalog?limit=7", headers=headers)
    assert r.status_code == 200, r.text
    args = _searched(ctx)
    assert args[2] == 7 and args[4:] == (["hanoi"], [], [], ["VN"], True)
    assert "cardinality($8::text[]) > 0" in store.SEARCH_SQL and "LIMIT $3" in store.SEARCH_SQL
    assert len(tx_calls) == 2  # the membership check before Booking, then the search


def test_the_campaign_tour_picker_applies_the_same_assortment(
    pools: LocalPools, monkeypatch: pytest.MonkeyPatch
) -> None:
    (client, ctx, tx_calls), headers = _app(pools, monkeypatch, campaigns_router, role="owner")
    r = client.get("/crm/v1/campaigns/tours?q=river", headers=headers)
    assert r.status_code == 200, r.text
    args = _searched(ctx)
    assert args[0] == "river" and args[2] == 20 and args[4:] == (["hanoi"], [], [], ["VN"], True)
    assert len(tx_calls) == 2
