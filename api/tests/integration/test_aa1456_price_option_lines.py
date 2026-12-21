"""AA-1456 (booking.b2b.v1 1.24) end to end on PostgreSQL 15 with the RDS role shape, as crm_app through
``tenant_tx()``, against the in-memory Booking: the agency picks one of a tour's price options, the line keeps it (it
reads the same after a reload), and the Booking sync sends it on the quote and on a re-quote. A line without a pick
sends none. Needs the AA-1456 migration (the 14-argument ``crm.aa_line_request``).
"""

from __future__ import annotations

import json
import uuid
from typing import Any

import asyncpg
import pytest
import pytest_asyncio

from app.booking import aa_lines
from app.tenancy import tenant_tx
from tests.aa_fakes import FakeBooking
from tests.integration.conftest import OWNER
from tests.integration.test_aa_lines_api import _body, _due_now, _line, _setup, _sync

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

SECOND = "opt_9f8e7d6c5b4a39281706"
CATALOG_ROW = "SELECT count(*) FROM crm.aa_catalog_tour WHERE source_system = 'cis' AND source_id = 'T-100'"


@pytest_asyncio.fixture(autouse=True)
async def _no_catalog_row_left(admin: asyncpg.Connection) -> Any:
    """The catalog cache row ``_setup`` adds (a platform table) goes when the test ends, unless it was there before
    (lesson S285)."""
    await admin.execute(f"SET ROLE {OWNER}")
    try:
        before = await admin.fetchval(CATALOG_ROW)
    finally:
        await admin.execute("RESET ROLE")
    yield
    if before:
        return
    await admin.execute(f"SET ROLE {OWNER}")
    try:
        await admin.execute("DELETE FROM crm.aa_catalog_tour WHERE source_system = 'cis' AND source_id = 'T-100'")
    finally:
        await admin.execute("RESET ROLE")


async def test_the_pick_is_kept_and_sent_on_every_quote(app_pool: asyncpg.Pool) -> None:
    s = await _setup(app_pool, stage="proposal")
    fake = FakeBooking()
    async with tenant_tx(app_pool, s["who"]["agent"], s["tenant"]) as ctx:
        made = await aa_lines.request_line(ctx, s["trip"], _body(price_option_ref=SECOND, sell_amount=None))
    line_id = uuid.UUID(made["booking_line_id"])
    assert made["aa"]["price_option_ref"] == SECOND
    await _sync(app_pool, fake, s["tenant"], feed=False)
    assert [line.get("price_option_ref") for line in fake.quote_requests[-1]["lines"]] == [SECOND]
    reloaded = await _line(app_pool, s, line_id, "assistant")
    assert reloaded["aa"]["sub_status"] == "quoted" and reloaded["aa"]["price_option_ref"] == SECOND
    # No DMC identity in the line the CRM answers (only the opaque ref).
    assert "supplier_name" not in json.dumps(reloaded["aa"])

    async with tenant_tx(app_pool, s["who"]["agent"], s["tenant"]) as ctx:
        await aa_lines.ask(ctx, line_id, "requote")
    await _due_now(app_pool, s["tenant"])
    await _sync(app_pool, fake, s["tenant"], feed=False)
    assert fake.quote_requests[-1]["lines"][0]["price_option_ref"] == SECOND


async def test_a_line_without_a_pick_sends_none(app_pool: asyncpg.Pool) -> None:
    s = await _setup(app_pool, stage="proposal")
    fake = FakeBooking()
    async with tenant_tx(app_pool, s["who"]["agent"], s["tenant"]) as ctx:
        made = await aa_lines.request_line(ctx, s["trip"], _body(sell_amount=None))
    assert made["aa"]["price_option_ref"] is None
    await _sync(app_pool, fake, s["tenant"], feed=False)
    assert "price_option_ref" not in fake.quote_requests[-1]["lines"][0]
