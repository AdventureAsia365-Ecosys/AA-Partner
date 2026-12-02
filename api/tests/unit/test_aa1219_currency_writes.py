"""AA-1219 — every remaining CRM write that bills or shows a client amount refuses a currency that is not enabled (422
``currency_not_enabled``; USD only by default) and keeps a stored one unchanged: a typed client invoice, an AA line, a
per-traveller partner commission, a cancellation policy, a visa template fee and a ledger line's sell price. The cost
and the expected commission of a line stay supplier-side. No DB, no network; invented names only."""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app import margin
from app.cancel_policy import service as cancel_policy
from app.errors import Invalid
from app.ledger import lines
from app.main import create_app
from app.travel_ops import visas
from tests.tokens import LocalPools
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import TENANT, tenant_ctx

TRIP = uuid.UUID("a0000000-0000-4000-8000-000000001219")
ITEM = uuid.UUID("b0000000-0000-4000-8000-000000001219")
USD = ("USD",)


@pytest.fixture(scope="module")
def pools() -> LocalPools:
    return LocalPools()


def _client(pools: LocalPools) -> tuple[TestClient, dict[str, str]]:
    settings = pools.settings()
    app = create_app(settings, verifier=pools.verifier(settings), keys=object())
    margin.current_member_role.set("owner")
    headers = {"Authorization": f"Bearer {pools.partner_web()}", "X-AA-Tenant-Id": str(TENANT)}
    return TestClient(app), headers


# ── routes: refused before any database work ─────────────────────────────────────────────────────────────────────


def test_a_typed_invoice_in_vnd_is_refused(pools: LocalPools) -> None:
    client, headers = _client(pools)
    body = {"kind": "adjustment", "currency": "VND", "lines": [{"description": "Zz invented fee", "unit_amount": "10"}]}
    r = client.post(f"/crm/v1/trips/{TRIP}/invoices", json=body, headers=headers)
    assert r.status_code == 422 and r.json()["detail"] == "currency_not_enabled"


def test_an_aa_line_in_vnd_is_refused(pools: LocalPools) -> None:
    client, headers = _client(pools)
    body = {
        "tour_source_id": "zz-invented-tour", "component_id": "c1", "component_kind": "trip_plan",
        "service_date": "2027-01-10", "pax": {"adult": 2}, "currency": "VND",
    }  # fmt: skip
    r = client.post(f"/crm/v1/trips/{TRIP}/aa-lines", json=body, headers=headers)
    assert r.status_code == 422 and r.json()["detail"] == "currency_not_enabled"


def test_a_per_traveller_partner_commission_in_vnd_is_refused(pools: LocalPools) -> None:
    client, headers = _client(pools)
    body = {"kind": "referrer", "name": "Zz Invented Desk", "commission_type": "fixed_per_pax", "rate": "5",
            "currency": "VND"}  # fmt: skip
    r = client.post("/crm/v1/sales-partners", json=body, headers=headers)
    assert r.status_code == 422 and r.json()["detail"] == "currency_not_enabled"


# ── services: refused, or the stored value kept ──────────────────────────────────────────────────────────────────

TIERS = [
    {"days_before_min": 30, "charge_pct": "10", "min_charge_amount": "50"},
    {"days_before_min": 0, "charge_pct": "100", "min_charge_amount": None},
]


@pytest.mark.asyncio
async def test_a_cancellation_policy_in_vnd_is_refused() -> None:
    conn = ScriptedConn().on("SELECT count(*) FROM crm.cancellation_policy", 0)
    with pytest.raises(Invalid) as e:
        await cancel_policy.create(tenant_ctx(conn), {"name": "Zz policy", "currency": "VND", "tiers": TIERS}, USD)
    assert e.value.code == "currency_not_enabled" and not conn.sql("INSERT INTO crm.cancellation_policy")


@pytest.mark.asyncio
async def test_a_policy_draft_keeps_its_stored_currency_but_never_moves_into_a_closed_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def _get(ctx: Any, policy_id: uuid.UUID) -> dict[str, Any]:
        return {"policy_id": str(policy_id)}

    monkeypatch.setattr(cancel_policy, "get", _get)
    row = {"policy_id": ITEM, "name": "Zz policy", "currency": "VND", "published_at": None}
    kept = ScriptedConn().on("FROM crm.cancellation_policy WHERE policy_id = $1", row)
    await cancel_policy.update_draft(
        tenant_ctx(kept), ITEM, {"name": "Zz renamed", "currency": "VND", "tiers": TIERS}, USD
    )
    assert kept.sql("UPDATE crm.cancellation_policy SET name")[0][2] == "VND"
    moved = ScriptedConn().on("FROM crm.cancellation_policy WHERE policy_id = $1", row | {"currency": "USD"})
    with pytest.raises(Invalid) as e:
        await cancel_policy.update_draft(tenant_ctx(moved), ITEM, {"currency": "THB", "tiers": TIERS}, USD)
    assert e.value.code == "currency_not_enabled" and not moved.sql("UPDATE crm.cancellation_policy SET name")


@pytest.mark.asyncio
async def test_a_visa_fee_in_thb_is_refused() -> None:
    conn = ScriptedConn()
    body = {"country": "TH", "visa_type": "evisa", "fee": "40", "fee_currency": "THB", "documents": []}
    with pytest.raises(Invalid) as e:
        await visas.create_template(tenant_ctx(conn), body, USD)
    assert e.value.code == "currency_not_enabled" and not conn.sql("INSERT INTO crm.visa_template")


@pytest.mark.asyncio
async def test_a_sell_price_in_a_closed_currency_is_refused_unless_it_keeps_the_stored_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def _line(ctx: Any, line_id: uuid.UUID, **_: Any) -> dict[str, Any]:
        return {"booking_line_id": str(line_id), "money": {"sell": {"amount": "100", "currency": "VND"}}}

    monkeypatch.setattr(lines, "line", _line)
    trip = {"trip_id": TRIP, "status": "planning", "supplier_kind": "agency"}
    moved = ScriptedConn().on("FROM crm.booking_line WHERE booking_line_id = $1", trip)
    with pytest.raises(Invalid) as e:
        await lines.put_money(tenant_ctx(moved), ITEM, {"sell": {"amount": "5", "currency": "THB"}}, USD)
    assert e.value.code == "currency_not_enabled" and not moved.sql("crm.booking_line_money")
    # the stored VND sell price keeps its currency; a supplier cost in VND is outside the rule
    kept = ScriptedConn().on("FROM crm.booking_line WHERE booking_line_id = $1", trip)
    body = {"sell": {"amount": "120", "currency": "VND"}, "cost": {"amount": "90", "currency": "VND"}}
    await lines.put_money(tenant_ctx(kept), ITEM, body, USD)
    cost_only = ScriptedConn().on("FROM crm.booking_line WHERE booking_line_id = $1", trip)
    await lines.put_money(tenant_ctx(cost_only), ITEM, {"cost": {"amount": "90", "currency": "LAK"}}, USD)
