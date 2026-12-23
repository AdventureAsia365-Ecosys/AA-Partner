"""AA-1332 (S300 UI audit T5/T6): the builder's AA drawer shows the agency net, AA's RRP, the suggested selling price
and the margin before "Add AA item" (``GET .../aa-quote-preview``: the add's plan and live quote, nothing stored), and
its tour picker says which tours AA has an agency price for (``GET /aa/catalog?priced=true``)."""

from __future__ import annotations

import datetime as dt
import uuid
from decimal import Decimal
from typing import Any

import pytest

from app.booking import contract, products
from app.booking.client import BookingUnavailable
from app.proposals import aa_options, builder
from app.routers import aa as aa_router
from tests.tokens import LocalPools
from tests.unit import test_builder_routes as routes

P = routes.P
X = routes.X
PLAN = {
    "option_id": X, "proposal_id": P, "version": 1, "currency": "USD", "block_id": X, "title": "Lantern Valley Walk",
    "tour_source_id": "T-1", "component_id": "tp:1", "component_kind": "trip_plan", "departure_id": None,
    "nights": None, "service_date": "2027-03-01", "pax": {"adult": 2, "child": 0, "infant": 0}, "party": 2,
    "seq": None,
}  # fmt: skip
UNTIL = dt.datetime(2027, 1, 1, tzinfo=dt.UTC)
TODAY = dt.date(2026, 12, 1)


def _quote(b2b: str | None, rrp: str | None = None) -> aa_options.AaQuote:
    return aa_options.AaQuote("q1", Decimal(b2b) if b2b else None, "instant", UNTIL, Decimal(rrp) if rrp else None, ())


def _rctx(markups: dict[str, Decimal] | None = None) -> dict[str, Any]:
    return {"markups": markups or {}, "rules": [], "today": TODAY}


# ── The figures (pure) ──────────────────────────────────────────────────────────────────────────────────────────


def test_the_agent_sees_net_rrp_the_suggested_price_and_its_margin() -> None:
    out = builder.aa_preview(PLAN, _rctx({"trip_plan": Decimal("20")}), _quote("800", "600"), role="agent")
    assert out["priced"] is True and out["net_amount"] == "800.00"
    assert out["rrp_per_person"] == "600.00" and out["rrp_amount"] == "1200.00"
    figures = (out["suggested_sell"], out["suggested_basis"], out["margin_amount"])
    assert figures == ("960.00", "agency_markup", "160.00")
    assert out["availability"] == "instant" and out["currency"] == "USD" and out["party"] == 2


def test_without_an_agency_markup_the_suggestion_is_the_rrp_for_the_party() -> None:
    out = builder.aa_preview(PLAN, _rctx(), _quote("800", "600"), role="owner")
    assert (out["suggested_sell"], out["suggested_basis"], out["margin_amount"]) == ("1200.00", "aa_rrp", "400.00")


def test_an_unpriced_item_says_so_instead_of_failing() -> None:
    out = builder.aa_preview(PLAN, _rctx({"trip_plan": Decimal("20")}), _quote(None, "600"), role="agent")
    assert out["priced"] is False and out["net_amount"] is None
    assert out["suggested_sell"] is None and out["margin_amount"] is None
    assert out["rrp_amount"] == "1200.00"  # AA's public price is still shown


def test_the_assistant_gets_no_net_margin_or_suggestion() -> None:
    out = builder.aa_preview(PLAN, _rctx({"trip_plan": Decimal("20")}), _quote("800", "600"), role="assistant")
    assert "net_amount" not in out and "margin_amount" not in out
    assert out["suggested_sell"] is None and out["rrp_amount"] == "1200.00"


# ── The route ────────────────────────────────────────────────────────────────────────────────────────────────────


@pytest.fixture
def preview_calls(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, Any]]:
    out: list[tuple[str, Any]] = []

    async def plan(ctx: Any, proposal_id: Any, block_id: Any, body: dict[str, Any]) -> tuple[dict, dict]:
        out.append(("aa_preview_plan", body))
        return PLAN, _rctx({"trip_plan": Decimal("20")})

    async def quote(client: Any, tenant_id: Any, plan: dict[str, Any]) -> aa_options.AaQuote:
        out.append(("quote", plan["option_id"]))
        return _quote("800", "600")

    async def never(*_a: Any, **_kw: Any) -> Any:
        raise AssertionError("the preview writes nothing")

    monkeypatch.setattr(builder, "aa_preview_plan", plan)
    monkeypatch.setattr(aa_options, "quote", quote)
    monkeypatch.setattr(builder, "add_aa_option", never)
    monkeypatch.setattr(builder, "aa_plan", never)
    return out


@pytest.fixture(scope="module")
def pools() -> LocalPools:
    return LocalPools()


PATH = f"/crm/v1/proposals/{P}/blocks/{X}/aa-quote-preview"


def test_the_preview_plans_then_quotes_and_stores_nothing(
    pools: LocalPools, monkeypatch: pytest.MonkeyPatch, preview_calls: list
) -> None:
    client, h = routes._client(pools, monkeypatch, "agent", booking=object())
    r = client.get(f"{PATH}?tour_source_id=T-1&component_id=tp:1&component_kind=hotel_room&nights=2", headers=h)
    assert r.status_code == 200, r.text
    assert [c[0] for c in preview_calls] == ["aa_preview_plan", "quote"]
    assert preview_calls[0][1] == {"tour_source_id": "T-1", "component_id": "tp:1", "component_kind": "hotel_room",
                                   "departure_id": None, "nights": 2}  # fmt: skip
    assert r.json()["net_amount"] == "800.00" and r.json()["margin_amount"] == "160.00"


def test_the_assistant_preview_carries_no_margin_key(
    pools: LocalPools, monkeypatch: pytest.MonkeyPatch, preview_calls: list
) -> None:
    client, h = routes._client(pools, monkeypatch, "assistant", booking=object())
    r = client.get(f"{PATH}?tour_source_id=T-1&component_id=tp:1&component_kind=trip_plan", headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert not any(k.startswith(("net", "margin")) for k in body) and body["suggested_sell"] is None


def test_the_preview_refuses_unknown_values_and_needs_booking(
    pools: LocalPools, monkeypatch: pytest.MonkeyPatch, preview_calls: list
) -> None:
    client, h = routes._client(pools, monkeypatch, "agent", booking=object())
    assert client.get(f"{PATH}?tour_source_id=T-1&component_id=tp:1&component_kind=boat", headers=h).status_code == 422
    assert client.get(f"{PATH}?tour_source_id=T-1&component_id=a%20b&component_kind=meal", headers=h).status_code == 422
    assert preview_calls == []
    client, h = routes._client(pools, monkeypatch, "agent", booking=None)
    r = client.get(f"{PATH}?tour_source_id=T-1&component_id=tp:1&component_kind=trip_plan", headers=h)
    assert r.status_code == 503 and r.json()["detail"] == "booking_not_configured"


# ── The picker's "priced for agencies" flag ─────────────────────────────────────────────────────────────────────


class _Cache:
    def __init__(self, found: dict[str, contract.Product] | Exception) -> None:
        self.found = found

    async def products(self, tenant_id: uuid.UUID) -> dict[str, contract.Product]:
        if isinstance(self.found, Exception):
            raise self.found
        return self.found


def _product(source_id: str, price_options: Any = None) -> contract.Product:
    return contract.Product(source_id, f"tp-{source_id}", True, False, (), price_options)


@pytest.mark.asyncio
async def test_priced_ids_leaves_out_a_tour_without_agency_prices_and_survives_booking_down() -> None:
    cache = _Cache({"T-1": _product("T-1"), "T-2": _product("T-2", ())})
    assert await products.priced_ids(cache, uuid.uuid4()) == {"T-1"}  # type: ignore[arg-type]
    down = _Cache(BookingUnavailable("down"))
    assert await products.priced_ids(down, uuid.uuid4()) is None  # type: ignore[arg-type]


def test_the_catalog_search_flags_priced_tours_only_when_asked(
    pools: LocalPools, monkeypatch: pytest.MonkeyPatch
) -> None:
    from tests.unit import test_aa_supply as supply

    out: list[Any] = []
    client, headers = supply._client(pools, monkeypatch, "agent")

    async def search(ctx: Any, *_a: Any) -> list[dict[str, Any]]:
        out.append("search")
        return [{"source_id": "T-1"}, {"source_id": "T-2"}]

    monkeypatch.setattr(aa_router.catalog, "search", search)
    assert client.get("/crm/v1/aa/catalog", headers=headers).json() == {"tours": [{"source_id": "T-1"},
                                                                                 {"source_id": "T-2"}]}  # fmt: skip
    client.app.state.aa_products = _Cache({"T-1": _product("T-1")})  # type: ignore[attr-defined]
    r = client.get("/crm/v1/aa/catalog?priced=true", headers=headers)
    assert r.json() == {"tours": [{"source_id": "T-1", "aa_priced": True}, {"source_id": "T-2", "aa_priced": False}]}
    client.app.state.aa_products = _Cache(BookingUnavailable("down"))  # type: ignore[attr-defined]
    r = client.get("/crm/v1/aa/catalog?priced=true", headers=headers)
    assert [t["aa_priced"] for t in r.json()["tours"]] == [None, None]
