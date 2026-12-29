"""AA-1486 item 4 on PostgreSQL with the RDS role shape: the text of the hosted tour page comes from the agency of the
form key (two agencies, RLS), an unknown, disabled or locked one is 404, "Book now" does not matter, and the cache
window setting of this migration equals the compiled default and runs again as a no-op."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import asyncpg
import pytest
import pytest_asyncio

from app import platform_settings as ps
from app.errors import NotFound
from app.intake.trip_text import TripTexts
from app.tenancy import tenant_tx
from tests.aa_fakes import FakeCis, catalog_config, tenant_text
from tests.integration.conftest import OWNER
from tests.integration.test_crm005_intake import _agency, _form

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

TOUR = "T-1486"
(MIGRATION,) = (Path(__file__).resolve().parents[2] / "migrations").glob("*_crm_trip_page_text_cache_setting.sql")


@pytest_asyncio.fixture(autouse=True)
async def _tour(admin: asyncpg.Connection, app_pool: asyncpg.Pool) -> AsyncIterator[None]:
    async with app_pool.acquire() as conn:
        await conn.execute(
            "INSERT INTO crm.aa_catalog_tour (source_id, title, country_code, duration_days, served_state) "
            "VALUES ($1, 'Lantern bay overnight cruise', 'VN', 2, 'served')",
            TOUR,
        )
    yield
    await admin.execute(f"SET ROLE {OWNER}")
    try:
        await admin.execute("DELETE FROM crm.aa_catalog_tour WHERE source_system = 'cis' AND source_id = $1", TOUR)
    finally:
        await admin.execute("RESET ROLE")


async def _read(texts: TripTexts, pool: asyncpg.Pool, key: str, tour: str = TOUR) -> dict[str, Any]:
    return await texts.read(
        pool,
        key,
        tour,
        miss_exhausted=lambda _kind: False,
        count_miss=lambda _kind: None,
        agency_quota=lambda _tenant, ceiling: ceiling > 0,
        quota_window_s=60,
    )


async def test_each_key_reads_its_own_agency(app_pool: asyncpg.Pool) -> None:
    one, people_one = await _agency(app_pool, "owner")
    two, people_two = await _agency(app_pool, "owner")
    form_one = await _form(app_pool, one, people_one[0][0])
    form_two = await _form(app_pool, two, people_two[0][0])
    cis = FakeCis(tenant_texts={(str(one), TOUR): tenant_text(one, TOUR, "Lantern bay")})
    texts = TripTexts(catalog_config(cis))
    # No tenant_settings row: "Book now" is off and the agency's text is shown all the same.
    found = await _read(texts, app_pool, form_one.public_key)
    assert found["agency_name"] == "Sen Vàng Travel" and found["text"]["title"] == "Lantern bay"
    assert str(one) not in json.dumps(found)
    assert (await _read(texts, app_pool, form_two.public_key))["text"] is None
    calls = cis.calls["tenant_text"]
    assert (await _read(texts, app_pool, form_one.public_key, "T-unknown"))["text"] is None
    assert cis.calls["tenant_text"] == calls  # a tour the CRM's catalogue does not know is not asked


async def test_an_unknown_a_disabled_and_a_locked_key_are_404(app_pool: asyncpg.Pool) -> None:
    tenant, people = await _agency(app_pool, "owner")
    form = await _form(app_pool, tenant, people[0][0])
    other = await _form(app_pool, tenant, people[0][0])
    async with tenant_tx(app_pool, people[0][0], tenant) as ctx:
        await ctx.conn.execute("UPDATE crm.intake_form SET status = 'disabled' WHERE public_key = $1", form.public_key)
    texts = TripTexts(catalog_config(FakeCis()))
    for key in ("z" * 22, form.public_key):
        with pytest.raises(NotFound) as e:
            await _read(texts, app_pool, key)
        assert e.value.code == "form_not_found"
    async with app_pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant))
        await conn.execute("UPDATE crm.tenant SET status = 'locked'")
    with pytest.raises(NotFound):
        await _read(texts, app_pool, other.public_key)


async def test_the_setting_matches_the_compiled_default_and_the_file_runs_again(admin: asyncpg.Connection) -> None:
    sql = "SELECT * FROM crm.setting_definition WHERE key = $1"
    before = dict(await admin.fetchrow(sql, ps.TRIP_PAGE_TEXT_CACHE_S))
    await admin.execute(f"SET ROLE {OWNER}")
    try:
        await admin.execute(MIGRATION.read_text(encoding="utf-8"))
    finally:
        await admin.execute("RESET ROLE")
    assert dict(await admin.fetchrow(sql, ps.TRIP_PAGE_TEXT_CACHE_S)) == before
    assert (json.loads(before["default_value"]), int(before["min_value"]), int(before["max_value"])) == (60, 0, 600)
    assert ps.definition(ps.TRIP_PAGE_TEXT_CACHE_S).default_value == 60
    registered = "SELECT count(*) FROM shared.schema_versions WHERE description LIKE 'AA-1486 trip page text cache%'"
    assert await admin.fetchval(registered) == 1
