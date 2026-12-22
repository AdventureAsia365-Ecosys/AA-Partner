"""AA-1471 (booking.b2b.v1 1.25): AA's "simulated - rehearsal" label of an invented price reaches every CRM answer that
shows an AA price: the product look-up, the tariff (CRM JSON and the studio's names), a quote (the builder's add answer)
and ``GET /aa/simulated-labels`` for the lists and trip lines that keep a tour id only. Read tolerantly: never fails a
price. The fakes carry invented tours only."""

from __future__ import annotations

import datetime as dt
import json
import uuid
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
import yaml
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator

from app import margin
from app.booking import contract, products, simulated_label, tariff
from app.main import create_app
from app.proposals import aa_options
from app.routers import aa as router
from app.routers import builder as builder_router
from tests.aa_fakes import FakeBooking, booking_client, tariff_body, tariff_item
from tests.tokens import LocalPools
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import TENANT, fake_tx, tenant_ctx

SPEC = Path(__file__).resolve().parents[3] / "docs" / "contracts" / "booking.b2b.v1.openapi.yaml"
LABEL = "simulated - rehearsal"
TODAY = dt.date(2026, 12, 22)
PLAN = {
    "option_id": "opt-line-1", "component_id": "tp:1", "component_kind": "trip_plan", "service_date": "2031-01-05",
    "pax": {"adult": 2, "child": 0, "infant": 0}, "proposal_id": "p-1", "version": 1, "currency": "USD",
    "tour_source_id": "T-100",
}  # fmt: skip


def _schema(name: str) -> Draft202012Validator:
    schemas = yaml.safe_load(SPEC.read_text(encoding="utf-8"))["components"]["schemas"]
    text = json.dumps({"$defs": schemas, **schemas[name]}).replace("#/components/schemas/", "#/$defs/")
    return Draft202012Validator(json.loads(text))


@pytest.mark.parametrize(
    ("raw", "read"),
    [
        (LABEL, LABEL),
        (None, None),
        ("", None),
        ("  \n ", None),
        (7, None),
        (["x"], None),
        ("another word\nof AA", "another word of AA"),
        ("<b>x</b>", "<b>x</b>"),  # text as sent: the web shows it as text
        ("y" * 200, "y" * 64),
    ],
)
def test_the_label_reads_tolerantly(raw: Any, read: str | None) -> None:
    assert simulated_label.read(raw) == read


def test_the_length_is_the_contracts() -> None:
    schemas = yaml.safe_load(SPEC.read_text(encoding="utf-8"))["components"]["schemas"]
    for name in ("Product", "TariffItem", "QuoteLine"):
        assert schemas[name]["properties"]["simulated_label"]["maxLength"] == simulated_label.MAX_LENGTH


def test_tariff_rows_carry_the_label_and_the_studio_view_keeps_it() -> None:
    rows = [tariff_item(simulated_label=LABEL), tariff_item(simulated_label=None), tariff_item()]
    assert not [e for row in rows for e in _schema("TariffItem").iter_errors(row)]
    view = tariff.view(contract.tariff({**tariff_body(), "items": rows}, "USD"))
    assert [i["simulated_label"] for i in view["items"]] == [LABEL, None, None]
    assert [i["simulated_label"] for i in tariff.studio_view(tariff.encode(view))["items"]] == [LABEL, None, None]


@pytest.mark.asyncio
@pytest.mark.parametrize("label", [LABEL, None])
async def test_lookup_and_quote_carry_the_label(label: str | None) -> None:
    client = booking_client(FakeBooking(simulated_label=label))
    out = await products.lookup(products.ProductCache(client), client, TENANT, "T-100", None, today=TODAY)
    assert out["simulated_label"] == label
    quote = await aa_options.quote(client, TENANT, PLAN)
    assert quote.simulated_label == label and quote.b2b_price == Decimal("1000.00")


@pytest.mark.asyncio
async def test_labels_of_tours() -> None:
    cache = products.ProductCache(booking_client(FakeBooking(simulated_label=LABEL)))
    out = await products.simulated_labels(cache, TENANT, ["T-100", "T-unknown"])
    assert out == {"labels": {"T-100": LABEL}, "checked": True}
    real = products.ProductCache(booking_client(FakeBooking()))
    assert await products.simulated_labels(real, TENANT, ["T-100"]) == {"labels": {}, "checked": True}
    unread = {"labels": {}, "checked": False}
    down = products.ProductCache(booking_client(FakeBooking(simulated_label=LABEL, down=True)))
    assert await products.simulated_labels(down, TENANT, ["T-100"]) == unread
    assert await products.simulated_labels(None, TENANT, ["T-100"]) == unread


@pytest.fixture(scope="module")
def pools() -> LocalPools:
    return LocalPools()


def _client(pools: LocalPools, monkeypatch: pytest.MonkeyPatch, fake: FakeBooking, module: Any) -> tuple:
    settings = pools.settings()
    app = create_app(settings, verifier=pools.verifier(settings), keys=object(), booking_client=booking_client(fake))
    ctx = tenant_ctx(ScriptedConn(), role="assistant")
    actions: list[Any] = []

    async def pool(_request: Any) -> object:
        return object()

    def tx(*a: Any, **kw: Any) -> Any:
        actions.append(kw.get("action"))
        margin.current_member_role.set("assistant")
        return fake_tx(ctx)(*a, **kw)

    monkeypatch.setattr(module, "request_pool", pool)
    monkeypatch.setattr(module, "tenant_tx", tx)
    headers = {"Authorization": f"Bearer {pools.partner_web()}", "X-AA-Tenant-Id": str(TENANT)}
    return TestClient(app), headers, actions


def test_the_labels_route(pools: LocalPools, monkeypatch: pytest.MonkeyPatch) -> None:
    fake = FakeBooking(simulated_label=LABEL)
    client, headers, actions = _client(pools, monkeypatch, fake, router)
    path = "/crm/v1/aa/simulated-labels"
    r = client.get(f"{path}?source_id=T-100&source_id=T-2", headers=headers)
    assert r.status_code == 200 and r.json() == {"labels": {"T-100": LABEL}, "checked": True}
    assert actions == [router.Action.TRIP_VIEW]  # the membership is checked
    assert client.get(path, headers=headers).status_code == 422
    assert client.get(path, headers=headers, params={"source_id": ["T"] * 51}).status_code == 422
    assert client.get(f"{path}?source_id=T-100").status_code == 401


def test_the_builder_add_answers_the_label(pools: LocalPools, monkeypatch: pytest.MonkeyPatch) -> None:
    client, headers, _ = _client(pools, monkeypatch, FakeBooking(simulated_label=LABEL), builder_router)

    async def plan(*_a: Any, **_kw: Any) -> dict[str, Any]:
        return PLAN

    async def add(*_a: Any, **_kw: Any) -> dict[str, Any]:
        return {"proposal_id": "p-1"}

    monkeypatch.setattr(builder_router.builder, "aa_plan", plan)
    monkeypatch.setattr(builder_router.builder, "add_aa_option", add)
    monkeypatch.setattr(builder_router, "Vault", lambda *_a: None)
    monkeypatch.setattr(builder_router, "require_keys", lambda keys: keys)
    proposal, block = uuid.UUID(int=1), uuid.UUID(int=2)
    body = {"seq": 1, "tour_source_id": "T-100", "component_id": "tp:1", "component_kind": "trip_plan"}
    r = client.post(f"/crm/v1/proposals/{proposal}/blocks/{block}/aa-options", headers=headers, json=body)
    assert r.status_code == 201, r.text
    assert r.json()["aa_simulated_label"] == LABEL and r.json()["aa_warnings"] == []
