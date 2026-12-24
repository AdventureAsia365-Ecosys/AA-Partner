"""AA-1332 on PostgreSQL: the builder AA drawer's quote preview reads the draft without the row lock and without its
``seq``, runs the add's checks, quotes Booking (fake) and writes nothing; a published version is refused like an add."""

from __future__ import annotations

import uuid
from typing import Any

import asyncpg
import pytest
import pytest_asyncio

from app.errors import Conflict, Invalid
from app.proposals import aa_options, aa_preview, builder
from app.tenancy import tenant_tx
from app.vault import Vault
from tests.aa_fakes import FakeBooking, booking_client
from tests.integration.conftest import OWNER
from tests.integration.test_builder_api import _block, _create, _pid, _publishable, _setup

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

BODY = {"tour_source_id": "T-1332", "component_id": "tp:1", "component_kind": "trip_plan"}


@pytest_asyncio.fixture(autouse=True)
async def _catalog_row_removed(admin: asyncpg.Connection) -> Any:
    """The AA tour row this file adds (a platform table) must not outlive it (lesson S285)."""
    yield
    await admin.execute(f"SET ROLE {OWNER}")
    try:
        await admin.execute("DELETE FROM crm.aa_catalog_tour WHERE source_system = 'cis' AND source_id = 'T-1332'")
    finally:
        await admin.execute("RESET ROLE")


async def _catalog(pool: asyncpg.Pool) -> None:
    async with pool.acquire() as conn:
        await conn.execute(
            "INSERT INTO crm.aa_catalog_tour (source_id, title, country_code, duration_days, served_state) "
            "VALUES ('T-1332', 'Lantern valley 3 days', 'NP', 3, 'served') "
            "ON CONFLICT (source_system, source_id) DO UPDATE SET served_state = 'served'"
        )


async def _preview(pool: asyncpg.Pool, s: dict[str, Any], v: dict[str, Any], role: str, **body: Any) -> Any:
    block = uuid.UUID(_block(v, 1)["option_block_id"])
    async with tenant_tx(pool, s["who"][role], s["tenant"]) as ctx:
        plan, rctx = await aa_preview.plan(ctx, _pid(v), block, {**BODY, **body})
    return plan, rctx


async def test_the_preview_quotes_without_writing(app_pool: asyncpg.Pool) -> None:
    s = await _setup(app_pool)
    await _catalog(app_pool)
    v = await _create(app_pool, s)
    fake = FakeBooking(b2b_price="900.00", availability="available")
    plan, rctx = await _preview(app_pool, s, v, "agent")
    assert plan["seq"] is None and plan["title"] == "Lantern valley 3 days" and plan["service_date"]
    quote = await aa_options.quote(booking_client(fake), s["tenant"], plan)
    out = aa_preview.figures(plan, rctx, quote, role="agent")
    assert out["priced"] is True and out["net_amount"] == "900.00" and out["availability"] == "instant"
    assert out["suggested_sell"] is not None and out["margin_amount"] is not None
    after = await _create_view(app_pool, s, v)
    assert after["edit_seq"] == v["edit_seq"] and _block(after, 1)["options"] == _block(v, 1)["options"]
    # The add's checks hold: a hotel room needs its nights.
    with pytest.raises(Invalid) as err:
        await _preview(app_pool, s, v, "assistant", component_kind="hotel_room", component_id="hr:1")
    assert err.value.code == "invalid_nights"


async def test_a_published_version_has_no_preview(app_pool: asyncpg.Pool) -> None:
    s = await _setup(app_pool)
    await _catalog(app_pool)
    v = await _publishable(app_pool, s)
    async with tenant_tx(app_pool, s["who"]["agent"], s["tenant"]) as ctx:
        pub = await builder.publish(ctx, Vault(s["keys"], ctx), _pid(v), v["edit_seq"], acknowledge_selection_seq=None)
    with pytest.raises(Conflict) as err:
        await _preview(app_pool, s, pub, "agent")
    assert err.value.code == "proposal_not_draft"


async def _create_view(pool: asyncpg.Pool, s: dict[str, Any], v: dict[str, Any]) -> dict[str, Any]:
    async with tenant_tx(pool, s["who"]["agent"], s["tenant"]) as ctx:
        return await builder.view(ctx, Vault(s["keys"], ctx), _pid(v))
