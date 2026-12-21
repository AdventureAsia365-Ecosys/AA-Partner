"""AA-1456 (booking.b2b.v1 1.24, AA's several DMCs per tour): the CRM reads a tour's ``price_options``, shows them on
the "Add AA item" form, and keeps the agency's pick on the AA line, which every quote and re-quote of the line sends.

- The reader (:func:`app.booking.contract.price_options`): absent / null -> None, [] -> (), a malformed option is a
  :class:`ContractError` (a half-read choice is never shown); a tariff row carries its ``price_option_ref``.
- The look-up answers the options as opaque refs only, and nothing else Booking might add to an option: no DMC name
  reaches a CRM answer, whatever Booking sends.
- :func:`app.booking.products.check_price_option` refuses a ref AA does not offer the agency (422) and leaves the check
  to Booking when Booking cannot be read; the route checks the membership first and refuses a ref off a trip plan.
- The request parameters, the 14-argument SQL call, the quote body and the line view.
- Contract test against the vendored byte copy of the root ``docs/contracts/booking.b2b.v1.openapi.yaml`` (1.24,
  pinned by hash): the CRM's quote body validates against ``QuoteRequest``, a Booking product with options validates
  against ``Product`` and reads, and ``PriceOption`` holds a ref and a default only.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import uuid
from pathlib import Path
from typing import Any

import pytest
import yaml
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator

from app import margin
from app.booking import aa_lines, contract, products, sync, tariff, views
from app.errors import Invalid
from app.main import create_app
from app.routers import aa as router
from tests.aa_fakes import FakeBooking, booking_client, tariff_body, tariff_item
from tests.tokens import LocalPools
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import TENANT, fake_tx, tenant_ctx

SPEC = Path(__file__).resolve().parents[3] / "docs" / "contracts" / "booking.b2b.v1.openapi.yaml"
# sha256 of the root file docs/contracts/booking.b2b.v1.openapi.yaml 1.24 (AA-1447, root #1365).
ROOT_CONTRACT_SHA256 = "c29dbe32a5426f0b22fcab087705ea8e0a64466321f4cbcd01666fa3df1578f6"
DEFAULT = "opt_1a2b3c4d5e6f7a8b9c0d"
SECOND = "opt_9f8e7d6c5b4a39281706"
OPTIONS = [{"price_option_ref": DEFAULT, "default": True}, {"price_option_ref": SECOND, "default": False}]
LINE_ID = uuid.UUID("5d0f6a3e-1c2b-4f7a-9e8d-7c6b5a4f3e2d")
TODAY = dt.date(2026, 12, 21)
# Words a DMC's identity would show as in an answer (the fake option below carries them; none may come out).
DMC_WORDS = ("Invented Delta Travel", "supplier", "dmc")


def _schema(name: str) -> Draft202012Validator:
    doc = yaml.safe_load(SPEC.read_text(encoding="utf-8"))
    schemas = doc["components"]["schemas"]
    text = json.dumps({"$defs": schemas, **schemas[name]}).replace("#/components/schemas/", "#/$defs/")
    return Draft202012Validator(json.loads(text))


def _product(**over: Any) -> dict[str, Any]:
    item = {
        "tour": {"source_system": "cis", "source_id": "T-100"}, "trip_plan_id": "p1", "sellable": True,
        "has_fixed_departures": False, "updated_at": "2026-12-20T00:00:00Z",
        "components": [{"component_id": "tp:1", "kind": "trip_plan", "day_no": None}],
    }  # fmt: skip
    item.update(over)
    return item


def _line(**over: Any) -> dict[str, Any]:
    line = {
        "booking_line_id": LINE_ID, "aa_component_id": "tp:1", "aa_component_kind": "trip_plan",
        "aa_currency": "USD", "aa_pax": json.dumps({"adult": 2, "child": 0, "price_option_ref": SECOND}),
        "departure_id": None, "service_from": dt.date(2027, 3, 1),
    }  # fmt: skip
    return {**line, **over}


# ── the contract copy ────────────────────────────────────────────────────────────────────────────


def test_the_contract_copy_is_the_root_file() -> None:
    assert hashlib.sha256(SPEC.read_bytes()).hexdigest() == ROOT_CONTRACT_SHA256


def test_price_option_holds_a_ref_and_a_default_only() -> None:
    schema = yaml.safe_load(SPEC.read_text(encoding="utf-8"))["components"]["schemas"]["PriceOption"]
    assert schema["additionalProperties"] is False
    assert set(schema["properties"]) == {"price_option_ref", "default"}


def test_a_booking_product_with_options_validates_and_reads() -> None:
    product = _product(price_options=OPTIONS)
    assert not list(_schema("Product").iter_errors(product))
    items, _ = contract.products_page({"items": [product], "next_cursor": None})
    assert items[0].price_options == (
        contract.PriceOption(DEFAULT, True),
        contract.PriceOption(SECOND, False),
    )


def test_the_crm_quote_body_validates_against_quote_request() -> None:
    body = sync.quote_body(_line(), 1)
    assert body["lines"][0]["price_option_ref"] == SECOND
    assert not list(_schema("QuoteRequest").iter_errors(body))
    plain = sync.quote_body(_line(aa_pax=json.dumps({"adult": 2})), 1)
    assert "price_option_ref" not in plain["lines"][0]
    assert not list(_schema("QuoteRequest").iter_errors(plain))


def test_a_tariff_row_validates_and_carries_its_option() -> None:
    row = tariff_item(price_option_ref=SECOND, rrp_per_person=None)
    assert not list(_schema("TariffItem").iter_errors(row))
    body = {**tariff_body(), "items": [row, tariff_item()]}
    view = tariff.view(contract.tariff(body, "USD"))
    assert [i["price_option_ref"] for i in view["items"]] == [SECOND, None]


# ── the reader ───────────────────────────────────────────────────────────────────────────────────


def test_absent_null_and_empty_options() -> None:
    assert contract.price_options(None) is None
    assert contract.price_options([]) == ()
    items, _ = contract.products_page({"items": [_product()]})
    assert items[0].price_options is None
    items, _ = contract.products_page({"items": [_product(price_options=None)]})
    assert items[0].price_options is None


@pytest.mark.parametrize(
    "bad",
    [
        "opt_1",
        [{"price_option_ref": DEFAULT}],
        [{"price_option_ref": DEFAULT, "default": "yes"}],
        [{"price_option_ref": "opt bad", "default": True}],
        [{"price_option_ref": "", "default": True}],
        [{"default": True}],
        ["opt_1"],
        [{"price_option_ref": DEFAULT, "default": True}, {"price_option_ref": DEFAULT, "default": False}],
        [{"price_option_ref": DEFAULT, "default": True}, {"price_option_ref": SECOND, "default": True}],
        [{"price_option_ref": f"opt_{n:04d}", "default": False} for n in range(51)],
    ],
)
def test_a_malformed_choice_is_a_contract_error(bad: Any) -> None:
    with pytest.raises(contract.ContractError):
        contract.price_options(bad)


# ── the look-up and the check ────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_the_lookup_answers_opaque_refs_and_no_dmc_identity() -> None:
    fake = FakeBooking()
    # A Booking that (wrongly) added who runs the option: the tolerant reader keeps the ref and the default only.
    fake.price_options = [
        {**OPTIONS[0], "supplier_name": "Invented Delta Travel", "dmc_code": "IDT"},
        {**OPTIONS[1], "supplier_id": "sup-1"},
    ]
    client = booking_client(fake)
    out = await products.lookup(products.ProductCache(client), client, TENANT, "T-100", None, today=TODAY)
    assert out["price_options"] == OPTIONS
    text = json.dumps(out).lower()
    assert not [word for word in DMC_WORDS if word.lower() in text]


@pytest.mark.asyncio
async def test_a_tour_without_a_choice_answers_none() -> None:
    client = booking_client(FakeBooking())
    out = await products.lookup(products.ProductCache(client), client, TENANT, "T-100", None, today=TODAY)
    assert out["price_options"] is None


@pytest.mark.asyncio
async def test_check_price_option() -> None:
    fake = FakeBooking(price_options=OPTIONS)
    cache = products.ProductCache(booking_client(fake))
    await products.check_price_option(cache, TENANT, "T-100", SECOND)
    for source_id, ref in (("T-100", "opt_notoffered"), ("T-404", SECOND)):
        with pytest.raises(Invalid) as err:
            await products.check_price_option(cache, TENANT, source_id, ref)
        assert err.value.code == "invalid_price_option_ref"
    no_choice = products.ProductCache(booking_client(FakeBooking()))
    with pytest.raises(Invalid):
        await products.check_price_option(no_choice, TENANT, "T-100", SECOND)
    down = FakeBooking(price_options=OPTIONS)
    down.down = True
    await products.check_price_option(products.ProductCache(booking_client(down)), TENANT, "T-100", "opt_any")


# ── the request, the SQL call and the line view ──────────────────────────────────────────────────


def _req(**over: Any) -> dict[str, Any]:
    body = {"tour_source_id": "T-100", "component_id": "tp:1", "component_kind": "trip_plan",
            "service_date": "2027-03-01", "pax": {"adult": 2}, "currency": "USD"}  # fmt: skip
    return {**body, **over}


def test_request_parameters_take_a_price_option() -> None:
    assert aa_lines.parse_request(_req(price_option_ref=SECOND))["price_option_ref"] == SECOND
    assert aa_lines.parse_request(_req())["price_option_ref"] is None
    for bad in (
        {"price_option_ref": "opt bad"},
        {"price_option_ref": 7},
        {"price_option_ref": SECOND, "component_kind": "hotel_room", "component_id": "rt:2", "nights": 2},
    ):
        with pytest.raises(Invalid) as err:
            aa_lines.parse_request(_req(**bad))
        assert err.value.code == "invalid_price_option_ref", bad


class _Conn(ScriptedConn):
    def __init__(self) -> None:
        super().__init__()
        self.sql: list[tuple[str, tuple[Any, ...]]] = []

    async def fetchval(self, sql: str, *args: Any) -> Any:
        self.sql.append((sql, args))
        return LINE_ID


@pytest.mark.asyncio
@pytest.mark.parametrize(("ref", "arity"), [(SECOND, 14), (None, 13)])
async def test_request_line_calls_the_overload_only_with_a_pick(
    monkeypatch: pytest.MonkeyPatch, ref: str | None, arity: int
) -> None:
    conn = _Conn()
    ctx = tenant_ctx(conn, role="agent")

    async def nothing(*_a: Any, **_kw: Any) -> None:
        return None

    async def line(_ctx: Any, line_id: Any) -> dict[str, Any]:
        return {"booking_line_id": str(line_id)}

    monkeypatch.setattr(aa_lines.cancellation, "ensure_not_cancelled", nothing)
    monkeypatch.setattr(aa_lines, "nudge", nothing)
    monkeypatch.setattr(aa_lines.ledger_lines, "line", line)
    await aa_lines.request_line(ctx, uuid.uuid4(), _req(price_option_ref=ref))
    sql, args = conn.sql[0]
    assert sql == (aa_lines.REQUEST_OPTION_SQL if ref else aa_lines.REQUEST_SQL)
    assert len(args) == arity and (args[-1] == ref if ref else True)
    assert f"${arity})" in sql


def test_the_line_view_names_the_pick() -> None:
    row = {
        "supplier_kind": "aa", "aa_sub_status": "quoted", "aa_tour_source_id": "T-100",
        "aa_component_kind": "trip_plan", "aa_currency": "USD",
        "aa_pax": json.dumps({"adult": 2, "price_option_ref": SECOND}), "quote_valid_until": None,
        "hold_expires_at": None, "bk_hold_id": None, "bk_booking_id": None, "from_price": None,
        "below_from_price": None, "aa_decline_code": None, "aa_result_code": None, "status": "planning",
    }  # fmt: skip
    assert views.aa_block(row, "planning")["price_option_ref"] == SECOND
    assert views.aa_block({**row, "aa_pax": json.dumps({"adult": 2})}, "planning")["price_option_ref"] is None
    assert views.aa_block({**row, "aa_pax": None}, "planning")["price_option_ref"] is None


def test_a_hotel_line_never_sends_a_price_option() -> None:
    pax = json.dumps({"adult": 2, "nights": 2, "price_option_ref": SECOND})
    body = sync.quote_body(_line(aa_component_kind="hotel_room", aa_pax=pax), 1)
    assert "price_option_ref" not in body["lines"][0]


# ── the route ────────────────────────────────────────────────────────────────────────────────────


@pytest.fixture(scope="module")
def pools() -> LocalPools:
    return LocalPools()


async def _pool(_request: Any) -> object:
    return object()


def _client(pools: LocalPools, monkeypatch: pytest.MonkeyPatch, fake: FakeBooking, calls: list) -> tuple:
    settings = pools.settings()
    app = create_app(settings, verifier=pools.verifier(settings), keys=object(), booking_client=booking_client(fake))
    ctx = tenant_ctx(ScriptedConn(), role="agent")

    def tx(*a: Any, **kw: Any) -> Any:
        calls.append(("tx", kw.get("action")))
        margin.current_member_role.set("agent")
        return fake_tx(ctx)(*a, **kw)

    async def request_line(_ctx: Any, _trip: Any, body: Any) -> dict[str, Any]:
        calls.append(("request_line", body["price_option_ref"]))
        return {"booking_line_id": str(LINE_ID)}

    monkeypatch.setattr(router, "request_pool", _pool)
    monkeypatch.setattr(router, "tenant_tx", tx)
    monkeypatch.setattr(aa_lines, "request_line", request_line)
    headers = {"Authorization": f"Bearer {pools.partner_web()}", "X-AA-Tenant-Id": str(TENANT)}
    return TestClient(app), headers


BODY = {"tour_source_id": "T-100", "component_id": "tp:1", "component_kind": "trip_plan",
        "service_date": "2027-03-01", "pax": {"adult": 2}, "currency": "USD"}  # fmt: skip


def test_the_route_checks_the_pick(pools: LocalPools, monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[str, Any]] = []
    fake = FakeBooking(price_options=OPTIONS)
    client, headers = _client(pools, monkeypatch, fake, calls)
    path = f"/crm/v1/trips/{uuid.uuid4()}/aa-lines"
    r = client.post(path, headers=headers, json={**BODY, "price_option_ref": SECOND})
    assert r.status_code == 201, r.text
    assert calls[-1] == ("request_line", SECOND) and calls[0][0] == "tx"  # the membership check before Booking
    r = client.post(path, headers=headers, json={**BODY, "price_option_ref": "opt_notoffered"})
    assert r.status_code == 422 and r.json()["detail"] == "invalid_price_option_ref"
    hotel = {**BODY, "component_id": "rt:2", "component_kind": "hotel_room", "nights": 2, "price_option_ref": SECOND}
    r = client.post(path, headers=headers, json=hotel)
    assert r.status_code == 422 and r.json()["detail"] == "invalid_price_option_ref"
    assert client.post(path, headers=headers, json={**BODY, "price_option_ref": "opt bad"}).status_code == 422
    calls.clear()
    assert client.post(path, headers=headers, json=BODY).status_code == 201
    assert calls[-1] == ("request_line", None) and fake.calls["GET products"] == 1  # no pick: Booking not asked


def test_the_product_route_answers_the_options(pools: LocalPools, monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[str, Any]] = []
    client, headers = _client(pools, monkeypatch, FakeBooking(price_options=OPTIONS), calls)

    async def tour(_ctx: Any, source_id: str) -> dict[str, Any]:
        return {"source_id": source_id}

    monkeypatch.setattr(router.catalog, "tour", tour)
    r = client.get("/crm/v1/aa/products/T-100", headers=headers)
    assert r.status_code == 200 and r.json()["price_options"] == OPTIONS
