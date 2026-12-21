"""AA-1456 (crm-NEXT_crm, booking.b2b.v1 1.24) on PostgreSQL 15 with the RDS role shape: the agency's pick of a price
option rides the member path to an AA line.

- The 14-argument ``crm.aa_line_request`` keeps the ref in ``aa_pax.price_option_ref`` (crm_app may execute it); NULL
  writes the same line as the crm-017 13-argument call, which stays as it was.
- A ref on a line that is not a trip plan, or one that does not read as a contract id, is CRM33
  ``aa_request_invalid:price_option``; the crm-017 refusals still apply (a sell amount from the assistant).
- The file runs again as a no-op.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import asyncpg
import pytest
import pytest_asyncio

from tests.integration.conftest import OWNER
from tests.integration.test_crm010_schema import _agency
from tests.integration.test_crm017_schema import REQUEST, _run, _tour

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

MIGRATION = Path(__file__).resolve().parents[2] / "migrations" / "NEXT_crm_crm_aa_line_price_option.sql"
REQUEST_WITH_OPTION = (
    "SELECT crm.aa_line_request($1, 'T-1456', $3, $4, NULL, DATE '2026-12-01', $5, 2, 0, 0, NULL, 'USD', $2, $6)"
)
PAX = "SELECT aa_pax FROM crm.booking_line WHERE booking_line_id = $1"
TOUR = "T-1456"


@pytest_asyncio.fixture(autouse=True)
async def _no_catalog_row_left(admin: asyncpg.Connection) -> Any:
    """The AA tour row this file adds (a platform table) must not outlive the test (lesson S285)."""
    yield
    await admin.execute(f"SET ROLE {OWNER}")
    try:
        await admin.execute("DELETE FROM crm.aa_catalog_tour WHERE source_system = 'cis' AND source_id = $1", TOUR)
    finally:
        await admin.execute("RESET ROLE")


async def test_registered_and_runs_again_as_a_no_op(admin: asyncpg.Connection) -> None:
    assert await admin.fetchval("SELECT 1 FROM shared.schema_versions WHERE version = 'crm-NEXT_crm'") == 1
    await admin.execute(f"SET ROLE {OWNER}")
    try:
        await admin.execute(MIGRATION.read_text(encoding="utf-8"))
    finally:
        await admin.execute("RESET ROLE")
    for signature in ("jsonb,text,numeric", "jsonb,text,numeric,text"):
        assert await admin.fetchval(
            "SELECT has_function_privilege('crm_app', $1, 'EXECUTE')",
            f"crm.aa_line_request(uuid,text,text,text,text,date,integer,integer,integer,integer,{signature})",
        )


async def test_the_pick_is_kept_on_the_line(app_pool: asyncpg.Pool) -> None:
    ids = await _agency(app_pool)
    await _tour(app_pool, TOUR)
    member = {"actor": f"member:{ids['member']}", "role": "agent"}
    line = await _run(app_pool, ids["tenant"], REQUEST_WITH_OPTION, ids["trip"], None, "tp:9", "trip_plan", None,
                      "opt_second0001", **member)  # fmt: skip
    pax = json.loads(await _run(app_pool, ids["tenant"], PAX, line))
    assert pax == {"adult": 2, "child": 0, "infant": 0, "price_option_ref": "opt_second0001"}
    # No pick: the same line as the crm-017 call (no key at all).
    plain = await _run(app_pool, ids["tenant"], REQUEST_WITH_OPTION, ids["trip"], None, "tp:9", "trip_plan", None,
                       None, **member)  # fmt: skip
    old = await _run(app_pool, ids["tenant"], REQUEST.replace("'T-9'", f"'{TOUR}'"), ids["trip"], None, **member)
    assert (
        json.loads(await _run(app_pool, ids["tenant"], PAX, plain))
        == json.loads(await _run(app_pool, ids["tenant"], PAX, old))
        == {"adult": 2, "child": 0, "infant": 0}
    )


@pytest.mark.parametrize(
    ("component_id", "kind", "nights", "ref"),
    (
        ("hr:9", "hotel_room", 2, "opt_second0001"),
        ("tp:9", "trip_plan", None, "opt second"),
        ("tp:9", "trip_plan", None, "x" * 65),
        ("tp:9", "trip_plan", None, ""),
    ),
)
async def test_a_ref_off_a_trip_plan_or_not_an_id_is_refused(
    app_pool: asyncpg.Pool, component_id: str, kind: str, nights: int | None, ref: str
) -> None:
    ids = await _agency(app_pool)
    await _tour(app_pool, TOUR)
    with pytest.raises(asyncpg.PostgresError, match="price_option") as err:
        await _run(app_pool, ids["tenant"], REQUEST_WITH_OPTION, ids["trip"], None, component_id, kind, nights, ref,
                   actor=f"member:{ids['member']}", role="owner")  # fmt: skip
    assert err.value.sqlstate == "CRM33"


async def test_the_crm017_refusals_still_apply(app_pool: asyncpg.Pool) -> None:
    ids = await _agency(app_pool)
    await _tour(app_pool, TOUR)
    with pytest.raises(asyncpg.InsufficientPrivilegeError, match="margin_forbidden"):
        await _run(app_pool, ids["tenant"], REQUEST_WITH_OPTION, ids["trip"], 5, "tp:9", "trip_plan", None,
                   "opt_second0001", actor=f"member:{ids['member']}", role="assistant")  # fmt: skip
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await _run(app_pool, ids["tenant"], REQUEST_WITH_OPTION, ids["trip"], None, "tp:9", "trip_plan", None,
                   "opt_second0001", actor="platform:staff", role="")  # fmt: skip
