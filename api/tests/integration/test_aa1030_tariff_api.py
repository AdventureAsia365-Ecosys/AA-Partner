"""AA-1030: ``GET /crm/v1/aa/tariff`` end to end on PostgreSQL 15 as crm_app (real verifier, real ``tenant_tx()``, real
margin route class, the audit table), against the in-memory Booking of ``tests/aa_fakes.py``.

- owner and agent read the JSON and download Booking's CSV (200, ``no-store``); AA-1395: the assistant reads the JSON
  while the owner's "AA prices for every member" switch is on (the default; prices as ``agency_*``, no ``b2b_*`` key)
  and gets 403 ``role_forbidden`` for the CSV, Booking never asked (the switch off: test_aa1395_agency_today_db.py);
- each read leaves one ``aa_tariff_view`` audit event (format and currency, never an amount); a refusal leaves a
  ``denied`` one that survives the rollback;
- ``/crm/v1/me`` answers ``permissions.aa_tariff_view`` / ``aa_tariff_download`` per role (the web hides the AA
  prices links and the CSV button by them);
- an agency Booking does not know (or suspended) is 409 ``aa_partner_not_active``.

AA-1191: the CRM is USD only by default (CIS Enabled currencies); the tests about EUR and the other currencies enable
them for their own app with :func:`tests.aa_fakes.platform_enables`, as the platform setting would.
"""

from __future__ import annotations

from typing import Any

import asyncpg
import httpx
import pytest

from app.main import create_app
from tests.aa_fakes import FakeBooking, booking_client, platform_enables, tariff_csv
from tests.integration.test_crm005_intake import _agency
from tests.tokens import LocalPools

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

ROLES = ("owner", "agent", "assistant")


async def _events(pool: asyncpg.Pool, tenant: Any) -> list[tuple[str, str, str | None]]:
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant))
        await conn.execute("SELECT set_config('app.actor', 'job:test', true)")
        rows = await conn.fetch(
            "SELECT outcome, reason AS reason_code, object_id FROM crm.audit_event "
            "WHERE action = 'aa_tariff_view' ORDER BY at, event_id"
        )
    return [(r["outcome"], r["reason_code"], r["object_id"]) for r in rows]


async def test_the_aa_tariff_route_by_role_with_its_audit(app_pool: asyncpg.Pool, migrated_app_dsn: str) -> None:
    tenant, people = await _agency(app_pool, *ROLES)
    who = {role: people[i][0] for i, role in enumerate(ROLES)}
    fake = FakeBooking(tier_code="gold")
    pools = LocalPools()
    settings = pools.settings(database_url=migrated_app_dsn)
    app = create_app(settings, verifier=pools.verifier(settings), keys=object(), booking_client=booking_client(fake))
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://crm.test") as client:

            def headers(role: str) -> dict[str, str]:
                token = pools.partner_web(sub=who[role].sub)
                return {"Authorization": f"Bearer {token}", "X-AA-Tenant-Id": str(tenant)}

            # AA-1191: by default (USD only) EUR is refused before the transaction: no audit row, no Booking call
            r = await client.get("/crm/v1/aa/tariff?currency=EUR", headers=headers("owner"))
            assert (r.status_code, r.json()["detail"]) == (422, "currency_not_enabled")
            assert fake.calls["GET tariff"] == 0
            platform_enables(app, "EUR")  # AA-1191: the platform setting allows EUR for this case

            for role in ("owner", "agent"):
                r = await client.get("/crm/v1/aa/tariff?currency=EUR", headers=headers(role))
                assert r.status_code == 200, r.text
                assert r.headers["cache-control"] == "no-store"
                body = r.json()
                assert body["tier_code"] == "gold" and len(body["items"]) == 2
                assert body["items"][0]["b2b_price"] == {"amount": "776.00", "currency": "EUR"}
                me = await client.get("/crm/v1/me", headers=headers(role))
                assert me.json()["permissions"] == {"aa_tariff_view": True, "aa_tariff_download": True}
            r = await client.get("/crm/v1/aa/tariff?format=csv", headers=headers("owner"))
            assert r.status_code == 200 and r.content == tariff_csv("USD")
            assert r.headers["content-type"] == "text/csv; charset=utf-8"
            assert 'filename="aa-tariff-invented-agency-usd-2031-01-05.csv"' in r.headers["content-disposition"]
            assert r.headers["cache-control"] == "no-store"
            asked = fake.calls["GET tariff"]

            # AA-1395: the assistant reads the JSON by the owner's switch (on by default), the prices renamed agency_*
            r = await client.get("/crm/v1/aa/tariff?currency=EUR", headers=headers("assistant"))
            assert r.status_code == 200, r.text
            first = r.json()["items"][0]
            assert first["agency_price"] == {"amount": "776.00", "currency": "EUR"}
            assert not [k for k in first if k.startswith("b2b_")]
            r = await client.get("/crm/v1/aa/tariff?format=csv", headers=headers("assistant"))
            assert (r.status_code, r.json()["detail"]) == (403, "role_forbidden")
            # The agent's and the assistant's EUR reads were the owner's answer from the agency's 60 s cache
            # (TariffReader), still audited; the assistant's CSV never reached Booking.
            assert fake.calls["GET tariff"] == asked == 2
            me = await client.get("/crm/v1/me", headers=headers("assistant"))
            assert me.status_code == 200
            assert me.json()["permissions"] == {"aa_tariff_view": True, "aa_tariff_download": False}

            fake.tariff_refusal = "unknown_partner"  # no partner row, or AA suspended the agency
            r = await client.get("/crm/v1/aa/tariff", headers=headers("agent"))
            assert (r.status_code, r.json()["detail"]) == (409, "aa_partner_not_active")
    finally:
        await app.state.db.close()

    events = await _events(app_pool, tenant)
    assert events == [
        ("allowed", "format_json", "EUR"),
        ("allowed", "format_json", "EUR"),
        ("allowed", "format_csv", "USD"),
        ("allowed", "all_members", "EUR"),
        ("denied", "role_forbidden", None),
        ("allowed", "format_json", "USD"),
    ]


async def test_the_tariff_currencies_route_by_role(app_pool: asyncpg.Pool, migrated_app_dsn: str) -> None:
    """S270 (AA-1029 / AA-1030 follow-up): ``GET /crm/v1/aa/tariff/currencies`` through the real ``tenant_tx()`` as
    crm_app: owner and agent get USD plus the currencies Booking has an FX rate for (no AUD), one Booking read for both
    (process cache); AA-1395: the assistant too while the owner's switch is on (the default); Booking down later still
    answers 200 from the cache. No ``aa_tariff_view`` allowed event: the list holds no price."""
    tenant, people = await _agency(app_pool, *ROLES)
    who = {role: people[i][0] for i, role in enumerate(ROLES)}
    fake = FakeBooking()
    pools = LocalPools()
    settings = pools.settings(database_url=migrated_app_dsn)
    app = create_app(settings, verifier=pools.verifier(settings), keys=object(), booking_client=booking_client(fake))
    # AA-1191: the platform setting allows every currency AA prices are offered in (AUD too: Booking has no rate for it)
    platform_enables(app, "EUR", "GBP", "AUD", "SGD", "VND")
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://crm.test") as client:

            def headers(role: str) -> dict[str, str]:
                token = pools.partner_web(sub=who[role].sub)
                return {"Authorization": f"Bearer {token}", "X-AA-Tenant-Id": str(tenant)}

            for role in ("owner", "agent"):
                r = await client.get("/crm/v1/aa/tariff/currencies", headers=headers(role))
                assert r.status_code == 200, r.text
                body = r.json()
                assert body["checked"] is True and body["currencies"] == ["USD", "EUR", "GBP", "SGD", "VND"]
            assert fake.calls["GET fx-rates"] == 1 and fake.tenants[-1] == str(tenant)
            r = await client.get("/crm/v1/aa/tariff/currencies", headers=headers("assistant"))
            assert r.status_code == 200 and r.json()["currencies"][0] == "USD"
            assert fake.calls["GET fx-rates"] == 1
            fake.down = True
            r = await client.get("/crm/v1/aa/tariff/currencies", headers=headers("owner"))
            assert r.status_code == 200 and r.json()["checked"] is True  # the 10 min cache, Booking not asked
    finally:
        await app.state.db.close()
    assert await _events(app_pool, tenant) == []


async def test_the_aa_terms_route_for_every_role(app_pool: asyncpg.Pool, migrated_app_dsn: str) -> None:
    """AA-1188: ``GET /crm/v1/aa/terms`` through the real ``tenant_tx()`` as crm_app: every role reads AA's booking
    conditions (no price, no margin), ``no-store``; a member of another agency is refused before Booking is asked; an
    agency Booking does not know is 409 ``aa_partner_not_active``."""
    tenant, people = await _agency(app_pool, *ROLES)
    _, outsiders = await _agency(app_pool, "owner")
    who = {role: people[i][0] for i, role in enumerate(ROLES)}
    fake = FakeBooking()
    pools = LocalPools()
    settings = pools.settings(database_url=migrated_app_dsn)
    app = create_app(settings, verifier=pools.verifier(settings), keys=object(), booking_client=booking_client(fake))
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://crm.test") as client:
            for role in ROLES:
                token = pools.partner_web(sub=who[role].sub)
                r = await client.get(
                    "/crm/v1/aa/terms", headers={"Authorization": f"Bearer {token}", "X-AA-Tenant-Id": str(tenant)}
                )
                assert r.status_code == 200, (role, r.text)
                assert r.headers["cache-control"] == "no-store"
                body = r.json()
                assert (
                    body["payment"]["deposit_pct"] == "30.00" and body["quote_rules"]["group_on_request_min_pax"] == 9
                )
                assert not [k for k in body if "b2b" in k or "net" in k]
            assert fake.calls["GET terms"] == 3 and fake.tenants[-1] == str(tenant)
            # An owner of another agency asking for this one: refused by the membership check, Booking not asked.
            token = pools.partner_web(sub=outsiders[0][0].sub)
            r = await client.get(
                "/crm/v1/aa/terms", headers={"Authorization": f"Bearer {token}", "X-AA-Tenant-Id": str(tenant)}
            )
            assert r.status_code in (403, 404) and fake.calls["GET terms"] == 3
            fake.tariff_refusal = "unknown_partner"
            token = pools.partner_web(sub=who["owner"].sub)
            r = await client.get(
                "/crm/v1/aa/terms", headers={"Authorization": f"Bearer {token}", "X-AA-Tenant-Id": str(tenant)}
            )
            assert (r.status_code, r.json()["detail"]) == (409, "aa_partner_not_active")
    finally:
        await app.state.db.close()
