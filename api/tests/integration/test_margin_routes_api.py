"""Milestone C-M2 "field-filter test on every route" on real data (AA-939 card R, design v3 §4.6 Fix B12 / B13).

``tests/unit/test_margin_filter.py`` proves the margin serializer is on every ``/crm/v1`` route with synthetic bodies;
the cards that added money (AA-944 ledger, AA-947 AA lines, AA-949 builder) re-assert it on their own services. This
test closes the gap between the two: ONE agency on PostgreSQL holds every kind of margin-bearing money the CRM stores
today, each with a value that appears nowhere else, and EVERY ``GET /crm/v1`` route of the live app is called over
HTTP (real verifier, real ``tenant_tx()``, real serializers, real route class) as the owner and as the assistant:

- an agency supplier with a default commission (``agency_supplier.default_commission_pct``);
- a confirmed agency line with cost, sell and expected commission (``booking_line_money``; margin derived);
- an AA line quoted by Booking (cost = the quote's b2b price at the quote lock, written by the sync job);
- a day-by-day proposal with an agency option (typed net) and an AA option (net = the live quote's b2b price);
- an issued invoice of the trip (AA-952: sell amounts only), so the invoice routes are called too.

Card R: the assistant's bodies carry no margin-family key (``app.margin.MARGIN_KEY``) and none of the planted
cost-side values (value-based, so a ``{"kind": "cost", "amount": ...}`` row the key filter cannot see still fails).
The owner's bodies must carry every planted value somewhere (the positive control: otherwise the assistant check
proves nothing), and the assistant must read the money routes that control relies on (:data:`ASSISTANT_READS`, 200),
so a wrong token, a wrong tenant header or a blanket 403 cannot make the check pass empty. Values match on number
boundaries (``73.25`` not inside ``173.25``), and none can occur inside a timestamp (no ``X.YY`` value with a 1-digit
or a 00-59 integer part, so ``...:47.251903`` never reads as a cost). A new ``GET /crm/v1`` route with a path
parameter this seed cannot fill fails until it is classified in :data:`UNSEEDED`.

Scope: GET routes only. Write routes answer with the same serializers; their wiring is covered by
``tests/unit/test_margin_filter.py``, not here. Non-JSON bodies (the CSV audit export) get the value check only, not
the key check: a CSV header named ``cost`` would not be seen by this test.
"""

from __future__ import annotations

import json
import re
import uuid
from decimal import Decimal
from typing import Any

import asyncpg
import httpx
import pytest
from fastapi import FastAPI
from fastapi.routing import APIRoute

from app.booking import aa_lines
from app.catalogue import service as catalogue
from app.invoices import service as invoices
from app.ledger import lines, suppliers
from app.main import create_app
from app.margin import MARGIN_KEY
from app.tenancy import tenant_tx
from app.vault import Vault
from tests.aa_fakes import FakeBooking, booking_client
from tests.integration.test_aa1036_crm_addons import FakeCis, _Tokens
from tests.integration.test_aa_lines_api import _sync
from tests.integration.test_builder_api import _aa, _block, _catalog_tour, _create, _option, _pid
from tests.integration.test_builder_api import _setup as _builder_setup
from tests.tokens import LocalPools

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

# Cost-side values, each unique in the seed. Sell-side values (the assistant may see them) are chosen apart.
AGENCY_NET = "4321.17"  # builder agency option: net_amount
AA_OPTION_NET = "765.29"  # builder AA option: net = the live quote's b2b price
LINE_COST = "2468.13"  # agency line: cost
LINE_COMMISSION = "135.79"  # agency line: commission_expected
LINE_MARGIN = "1111.11"  # agency line: sell 3579.24 - cost 2468.13 (derived by the ledger)
AA_LINE_COST = "876.43"  # AA line: cost from Booking's quote
SUPPLIER_COMMISSION_PCT = "73.25"  # agency supplier: default_commission_pct (60-99: no seconds field reads "73.")
SERVICE_NET = "2864.37"  # AA-1069: a catalogue service's unit_net
SERVICE_TIER_NET = "1357.91"  # AA-1069: its group-size tier's unit_net
COST_SIDE = (AGENCY_NET, AA_OPTION_NET, LINE_COST, LINE_COMMISSION, LINE_MARGIN, AA_LINE_COST, SUPPLIER_COMMISSION_PCT,
             SERVICE_NET, SERVICE_TIER_NET)  # fmt: skip

# Money routes the owner's positive control relies on: the assistant must read them (200), or its check is empty.
ASSISTANT_READS = (
    "/crm/v1/proposals/{proposal_id}/builder",
    "/crm/v1/bookings",
    "/crm/v1/trips/{trip_id}/lines",
    "/crm/v1/suppliers",
    "/crm/v1/suppliers/{supplier_id}",
    "/crm/v1/services",  # AA-1069: the catalogue (unit_net and tiers: owner / agent only)
    "/crm/v1/services/{service_id}",
)

# GET /crm/v1 routes whose path parameter names an object this seed does not create, with why none of them can carry
# margin-bearing money (a new money route must be seeded here instead).
UNSEEDED = {
    # AA-1152: the day's AA add-ons read live from Booking; AA's price and a markup suggestion are left out for a role
    # without view_margin (tests/unit/test_aa1152_planner_prices.py).
    "/crm/v1/proposals/{proposal_id}/blocks/{block_id}/aa-addons": "AA add-ons read live from Booking, margin-gated",
    # AA-1332: the AA item's live quote before "Add AA item"; net, margin and the suggestion are built only for a role
    # with view_margin (tests/unit/test_aa1332_quote_preview.py).
    "/crm/v1/proposals/{proposal_id}/blocks/{block_id}/aa-quote-preview": "AA quote preview, margin-gated",
    "/crm/v1/conversations/{conversation_id}/messages": "mail messages: no money table behind them",
    "/crm/v1/campaigns/{campaign_id}": "agency campaign: text and counts, no money table",
    "/crm/v1/campaigns/blocks/{content_id}": "Content studio block: marketing text, no money",
    "/crm/v1/mail/imports/{import_id}": "mailbox history import status: counts only",
    "/crm/v1/lifecycle/offboarding/{request_id}/export": "owner-only agency export: never the assistant",
    "/crm/v1/data/exports/{export_id}/download": "owner-only portability ZIP (AA-967): never the assistant",
    "/crm/v1/client-imports/{import_id}": "owner-only client import status (AA-962): counts only",
    # AA-959: a task (kind, title, due, assignee), an automation rule (trigger, conditions, steps) and its preview
    # (trip ids and a count): no money table behind any of them. The lists (/tasks, /workflows) are called below.
    "/crm/v1/tasks/{task_id}": "a task: no money table behind it",
    "/crm/v1/workflows/{rule_id}": "an automation rule: no money table behind it",
    "/crm/v1/workflows/{rule_id}/preview": "trip ids and a count",
    # AA-1067: one version of the agency's cancellation charge table (days, percents, minimum charges): no cost, net or
    # margin behind it; the list (/cancellation-policies) is called below.
    "/crm/v1/cancellation-policies/{policy_id}": "the agency's cancellation charge table: no money table behind it",
    # AA-1068: owner / agent only (view_margin, the assistant is 403 before any read); the lists and the trip P&L are
    # called below (/supplier-bills, /aa-bookings, /trips/{trip_id}/pnl, /reports/profit).
    "/crm/v1/supplier-bills/{bill_id}": "a supplier bill: view_margin, never the assistant",
    "/crm/v1/aa-bookings/invoices/{number}": "an AA invoice read live from Booking: view_margin, never the assistant",
    "/crm/v1/departures/{departure_ref}/pnl": "a group departure's P&L: view_margin, never the assistant",
    # AA-1070: the departure roster (names, codes, checks) and one visa application (status, dates, the granted visa):
    # no money table behind either; the trip-level travel reads (passports, rooming, vouchers, visas) are called below.
    "/crm/v1/departures/{ref}/roster": "the departure roster: names, codes and checks, no money table behind it",
    "/crm/v1/visas/{app_id}": "a visa application: no money table behind it",
    # AA-1071: one partner with its contact is the owner's (sales_partner_manage) and the statement CSV needs
    # view_margin: the assistant is 403 before any read; the list (/sales-partners, names only for the assistant) and
    # /partner-commissions are called below.
    "/crm/v1/sales-partners/{partner_id}": "one sales partner with its contact: owner only, never the assistant",
    "/crm/v1/sales-partners/{partner_id}/statement": "a partner statement: view_margin, never the assistant",
}


def _has(value: str, text: str) -> bool:
    """``value`` appears in ``text`` as a whole number, not inside a longer one."""
    return re.search(rf"(?<![\d.]){re.escape(value)}(?!\d)", text) is not None


def _keys(value: Any) -> set[str]:
    if isinstance(value, dict):
        return set(value) | {k for v in value.values() for k in _keys(v)}
    if isinstance(value, list):
        return {k for v in value for k in _keys(v)}
    return set()


def _walk(routes: list[Any]) -> list[Any]:
    out: list[Any] = []
    for r in routes:
        inner = getattr(r, "original_router", None)  # FastAPI >= 0.140 wraps an included router
        out.extend(_walk(inner.routes) if inner is not None else [r])
    return out


# AA-1139: GET routes that only relay to another app's contract API (CIS tenant.addons.v1 / tenant API, TripPlanner
# lead.submitted.v1 planner tag): no CRM money table behind them, and the test app has no CIS or TripPlanner, so they
# answer 503 here by design. Their own tests cover them (tests/unit/test_aa1139_tripplanner_module.py and the studio
# trip-planner tests). Each must still be a real route (checked below), so the list cannot go stale.
UPSTREAM_RELAY = {
    "/crm/v1/trip-planner": "TripPlanner module: CIS site settings + TripPlanner usage, no CRM money",
    "/crm/v1/trip-planner/leads": "TripPlanner module: planner leads with delivery status, no CRM money",
    "/crm/v1/studio/trip-planner": "studio TripPlanner module: CIS site settings + TripPlanner usage, no CRM money",
    "/crm/v1/studio/trip-planner/leads": "studio TripPlanner module: planner leads, no CRM money",
    # AA-1189 D1: authorized by the CIS studio membership (tenant.membership.v1), then the Booking tariff contract; no
    # CRM money table behind it. Its margin rule (only the five agency price keys pass, any other margin key is still
    # stripped) is covered by tests/unit/test_aa1189_studio_aa_prices.py.
    "/crm/v1/studio/aa-prices": "studio AA prices: CIS studio membership + Booking tariff, no CRM money table",
}


def _get_routes(app: FastAPI) -> list[str]:
    return sorted(
        r.path
        for r in _walk(app.routes)
        if isinstance(r, APIRoute) and r.path.startswith("/crm/v1") and "GET" in r.methods
    )


async def _seed(pool: asyncpg.Pool) -> dict[str, Any]:
    s = await _builder_setup(pool)  # agency (owner, agent, assistant), a Nepal trip at Proposal with its lead
    agent = s["who"]["agent"]

    # The day-by-day proposal: an agency option with a typed net, an AA option priced from a live quote.
    await _catalog_tour(pool)
    fake = FakeBooking(b2b_price=AA_OPTION_NET)
    v = await _create(pool, s)
    v = await _option(pool, s, v, _block(v, 1), title="Guesthouse", sell_amount=Decimal("5432.19"),
                      net_amount=Decimal(AGENCY_NET))  # fmt: skip
    v = await _aa(pool, s, fake, v, sell_amount=Decimal("1234.56"))

    # The ledger: an own supplier with a default commission and a confirmed line with cost, sell and commission.
    async with tenant_tx(pool, agent, s["tenant"]) as ctx:
        own = await suppliers.create_supplier(
            ctx,
            Vault(s["keys"], ctx),
            {"name": "Kathmandu Lodge", "category": "flight", "default_commission_pct": SUPPLIER_COMMISSION_PCT},
        )
        line = await lines.create_line(
            ctx,
            s["trip"],
            {"category": "flight", "agency_supplier_id": uuid.UUID(own["agency_supplier_id"]),
             "title": "Lodge 2 nights", "confirmation_no": "KL-4410"},
        )  # fmt: skip
        line_id = uuid.UUID(line["booking_line_id"])
        await lines.put_money(
            ctx,
            line_id,
            {
                "cost": {"amount": LINE_COST, "currency": "USD"},
                "sell": {"amount": "3579.24", "currency": "USD"},
                "commission_expected": {"amount": LINE_COMMISSION, "currency": "USD"},
            },
        )
        confirmed = await lines.confirm(ctx, line_id)
        # AA-957: the confirm made the line's expected commission row (A-12, a margin route).
        commission_id = await ctx.conn.fetchval(
            "SELECT commission_id FROM crm.commission WHERE booking_line_id = $1", line_id
        )
        # AA-1069: a catalogue service with a unit net and a group-size tier net (owner / agent only).
        service = await catalogue.create_service(ctx, {
            "agency_supplier_id": uuid.UUID(own["agency_supplier_id"]), "category": "insurance",
            "name": "Trip cover", "unit_net": SERVICE_NET, "unit_sell": "4012.35", "currency": "USD",
            "qty_basis": "per_booking", "tiers": [{"min_pax": 4, "max_pax": None, "unit_net": SERVICE_TIER_NET}],
        })  # fmt: skip
    assert confirmed["status"] == "confirmed" and confirmed["money"]["margin_base"] == LINE_MARGIN
    assert commission_id is not None

    # An AA line: requested by the agent, quoted by Booking through the sync job (cost at the quote lock). The tour is
    # the builder's own catalog row (the AA lines tests retire T-100 and leave the shared catalog sync in backoff).
    async with tenant_tx(pool, agent, s["tenant"]) as ctx:
        aa_line = await aa_lines.request_line(
            ctx,
            s["trip"],
            {"tour_source_id": "T-949", "component_id": "tp:1", "component_kind": "trip_plan",
             "service_date": s["start"].isoformat(), "pax": {"adult": 2, "child": 0, "infant": 0},
             "currency": "USD", "sell_amount": "1900"},
        )  # fmt: skip
    line_fake = FakeBooking(b2b_price=AA_LINE_COST)
    await _sync(pool, line_fake, s["tenant"])
    # AA-952: an issued invoice (an adjustment: the trip has no accepted proposal), its lines listing the trip's lines.
    async with tenant_tx(pool, agent, s["tenant"]) as ctx:
        draft = await invoices.create_typed(ctx, s["trip"], kind="adjustment", currency="USD",
                                            lines=[{"description": "Visa letter", "quantity": "1",
                                                    "unit_amount": "86.41"}],
                                            include_trip_lines=True)  # fmt: skip
        invoice = await invoices.issue(ctx, uuid.UUID(draft["invoice_id"]))
    s.update(
        proposal=_pid(v),
        supplier=uuid.UUID(own["agency_supplier_id"]),
        line=line_id,
        aa_line=uuid.UUID(aa_line["booking_line_id"]),
        invoice=uuid.UUID(invoice["invoice_id"]),
        commission=commission_id,
        service=uuid.UUID(service["service_id"]),
        fake=fake,
    )
    return s


def _params(s: dict[str, Any], lead: str) -> dict[str, str]:
    return {
        "trip_id": str(s["trip"]),
        "proposal_id": str(s["proposal"]),
        "supplier_id": str(s["supplier"]),
        "line_id": str(s["line"]),
        "traveler_id": lead,
        "source_id": "T-949",
        "invoice_id": str(s["invoice"]),
        "commission_id": str(s["commission"]),
        "service_id": str(s["service"]),
    }


def _fill(path: str, params: dict[str, str]) -> str | None:
    names = re.findall(r"\{([^}]+)\}", path)
    if any(n not in params for n in names):
        return None
    return re.sub(r"\{([^}]+)\}", lambda m: params[m.group(1)], path)


async def test_card_r_the_assistant_never_receives_margin_on_any_route_with_real_money(
    app_pool: asyncpg.Pool, migrated_app_dsn: str
) -> None:
    s = await _seed(app_pool)
    pools = LocalPools()
    settings = pools.settings(database_url=migrated_app_dsn)
    app = create_app(
        settings,
        verifier=pools.verifier(settings),
        keys=s["keys"],
        booking_client=booking_client(s["fake"]),
    )
    # AA-1036: /crm/v1/add-ons relays to CIS tenant.addons.v1; a fake CIS answers it (no money behind add-ons).
    app.state.studio_activation = FakeCis().config(_Tokens())
    # AA-1189 D2: the AA catalogue routes ask Booking for the agency's assortment; the fake Booking has no
    # /assortment, so this sweep reads every tour (the assortment rule has its own tests in test_aa1189_assortment).
    app.state.aa_assortment = None
    async with tenant_tx(app_pool, s["who"]["agent"], s["tenant"]) as ctx:
        lead = str(await ctx.conn.fetchval("SELECT traveler_id FROM crm.trip_traveler WHERE trip_id = $1", s["trip"]))
    params = _params(s, lead)

    routes = _get_routes(app)
    unfilled = {p for p in routes if _fill(p, params) is None}
    assert unfilled == set(UNSEEDED), "classify the new GET route: seed its object here or add it to UNSEEDED"
    assert set(UPSTREAM_RELAY) <= set(routes), "an UPSTREAM_RELAY route no longer exists: drop it"
    called = [p for p in routes if p not in unfilled and p not in UPSTREAM_RELAY]
    assert len(called) >= 40

    assert set(ASSISTANT_READS) <= set(called)
    owner_text: dict[str, str] = {}
    assistant_status: dict[str, int] = {}
    failures: list[str] = []
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://crm.test") as client:
            for role in ("owner", "assistant"):
                token = pools.partner_web(sub=s["who"][role].sub)
                headers = {"Authorization": f"Bearer {token}", "X-AA-Tenant-Id": str(s["tenant"])}
                for path in called:
                    res = await client.get(_fill(path, params) or path, headers=headers)
                    if res.status_code >= 500:
                        failures.append(f"{role} GET {path}: {res.status_code} {res.text[:200]}")
                        continue
                    if role == "owner":
                        owner_text[path] = res.text
                        continue
                    assistant_status[path] = res.status_code
                    body = res.json() if "json" in res.headers.get("content-type", "") else res.text
                    leaked_keys = sorted(k for k in _keys(body) if MARGIN_KEY.search(k.lower()))
                    leaked_values = [v for v in COST_SIDE if _has(v, res.text)]
                    if leaked_keys or leaked_values:
                        failures.append(
                            f"assistant GET {path}: {res.status_code} keys={leaked_keys} values={leaked_values}"
                        )
    finally:
        await app.state.db.close()
    assert failures == []

    # Positive controls: the owner reads every planted value through these routes, and the assistant really reads the
    # money routes that carry them, so the check above is not empty.
    assert {p: assistant_status.get(p) for p in ASSISTANT_READS} == dict.fromkeys(ASSISTANT_READS, 200)
    seen_by_owner = {v: sorted(p for p, text in owner_text.items() if _has(v, text)) for v in COST_SIDE}
    assert {v: bool(where) for v, where in seen_by_owner.items()} == {v: True for v in COST_SIDE}, json.dumps(
        seen_by_owner
    )
