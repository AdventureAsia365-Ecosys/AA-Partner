"""AA-1398 (crm-100) end to end on PostgreSQL with the RDS role shape, as crm_app through ``tenant_tx()`` and the
daily ``crm_lifecycle`` run: accounting records never leave through the trash.

- A trip with a numbered (open) invoice, a booking line with a supplier bill line and a supplier with a supplier bill
  are refused at the trash (409, ``accounting`` true, the alternative the web offers) with a denied audit event.
- The trip view names the blockers (the web shows the reason instead of Delete).
- A plain trip goes to the trash and the live run purges it once its window passed; a booking line with a bill that
  was trashed before crm-100 stays (``trash_kept_accounting_record``), DRY RUN and live, its bill untouched.
- Offboarding: with accounting records the export cannot be waived.
"""

from __future__ import annotations

import uuid
from typing import Any

import asyncpg
import pytest

from app.errors import Conflict
from app.lifecycle import offboarding, trash
from app.lifecycle.job import ACTOR, run_agency
from app.pipeline import trip_detail
from app.tenancy import lifecycle_tx, tenant_tx
from tests.integration.test_crm005_intake import _agency, _keys
from tests.integration.test_crm051_schema import _as_owner, _bill, _invoice, _rates
from tests.unit.slice_fakes import FakeVault

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]


async def _world(admin: asyncpg.Connection, pool: asyncpg.Pool) -> dict[str, Any]:
    """An agency (owner, agent) with: a trip with an open invoice; a trip whose planning line has a supplier bill
    line; a supplier with a recorded bill and no line; a plain trip."""
    await _rates(admin)
    tenant, people = await _agency(pool, "owner", "agent")
    ids: dict[str, Any] = {"tenant": tenant, "owner": people[0][0], "agent": people[1][0], "agent_id": people[1][1]}

    async def trip(title: str) -> uuid.UUID:
        return await _as_owner(
            admin, tenant,
            "INSERT INTO crm.trip (title, owner_member_id) VALUES ($1, $2) RETURNING trip_id", title, ids["agent_id"],
        )  # fmt: skip

    ids["invoiced"] = await trip("Mekong delta 4 days")
    await _invoice(admin, tenant, ids["invoiced"], "service_fee", "120", "12", "USD", status="open")
    ids["billed"] = await trip("Hill country 6 days")
    ids["lodge"] = await _as_owner(
        admin, tenant,
        "INSERT INTO crm.agency_supplier (kind, name, category) VALUES ('own', 'Cloud Ridge Lodge', 'other') "
        "RETURNING agency_supplier_id",
    )  # fmt: skip
    ids["line"] = await _as_owner(
        admin, tenant,
        "INSERT INTO crm.booking_line (trip_id, supplier_kind, agency_supplier_id, title) "
        "VALUES ($1, 'agency', $2, 'Cloud Ridge Lodge 2 nights') RETURNING booking_line_id",
        ids["billed"], ids["lodge"],
    )  # fmt: skip
    await _bill(pool, tenant, ids["lodge"], "CRL-88", "90", "1", {ids["line"]: "90"})
    ids["boats"] = await _as_owner(
        admin, tenant,
        "INSERT INTO crm.agency_supplier (kind, name, category) VALUES ('own', 'Jade River Boats', 'other') "
        "RETURNING agency_supplier_id",
    )  # fmt: skip
    await _bill(pool, tenant, ids["boats"], "JRB-3", "40", "1", {})
    ids["plain"] = await trip("Coastal weekend")
    return ids


async def test_accounting_records_keep_trips_lines_and_suppliers_out_of_the_trash(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    w = await _world(admin, app_pool)
    cases = (
        ("trip", w["invoiced"], "has_money", "cancel_trip"),
        ("trip", w["billed"], "has_supplier_bill", "cancel_trip"),
        ("booking_line", w["line"], "has_supplier_bill", "cancel_line"),
        ("agency_supplier", w["boats"], "has_supplier_bill", "keep"),
    )
    for kind, object_id, code, alternative in cases:
        async with tenant_tx(app_pool, w["agent"], w["tenant"]) as ctx:
            with pytest.raises(Conflict) as err:
                await trash.move_to_trash(ctx, kind, object_id)
            events = list(ctx.audit_events)
        assert err.value.code == code, kind
        assert err.value.extra["alternative"] == alternative and err.value.extra["accounting"] is True
        assert (events[-1].outcome, events[-1].reason) == ("denied", code)
    async with tenant_tx(app_pool, w["agent"], w["tenant"]) as ctx:
        view = await trip_detail(ctx, FakeVault(), w["invoiced"])
        assert view["delete_blockers"] == ["has_money"]
        assert (await trip_detail(ctx, FakeVault(), w["plain"]))["delete_blockers"] == []
    for table, n in (("trip", 3), ("booking_line", 1), ("agency_supplier", 2), ("supplier_bill", 2)):
        left = await _as_owner(
            admin,
            w["tenant"],
            f"SELECT count(*) FROM crm.{table} WHERE deleted_at IS NULL",  # noqa: S608 — fixed
        )
        assert left == n, table


async def test_a_plain_trip_still_purges_and_an_old_billed_line_is_kept(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    w = await _world(admin, app_pool)
    async with tenant_tx(app_pool, w["agent"], w["tenant"]) as ctx:
        moved = await trash.move_to_trash(ctx, "trip", w["plain"])
    assert moved["kind"] == "trip"
    # The window passed; and a billed line that went to the trash before crm-100 (as the owner, no check then).
    await _as_owner(
        admin, w["tenant"], "UPDATE crm.trip SET purge_after = now() - interval '1 day' WHERE trip_id = $1", w["plain"]
    )
    await _as_owner(
        admin, w["tenant"],
        "UPDATE crm.booking_line SET deleted_at = now() - interval '9 days', deleted_by = 'member:old', "
        "purge_after = now() - interval '2 days' WHERE booking_line_id = $1",
        w["line"],
    )  # fmt: skip
    for dry_run in (True, False):
        async with lifecycle_tx(app_pool, w["tenant"], actor=ACTOR) as ctx:
            counts = await run_agency(ctx, dry_run=dry_run, keys=_keys(), store=None)
        assert counts["trash_kept_accounting_record"] == 1, dry_run
        assert counts["trash_trip_purged"] == 1, dry_run
    assert await _as_owner(admin, w["tenant"], "SELECT count(*) FROM crm.trip WHERE trip_id = $1", w["plain"]) == 0
    assert (
        await _as_owner(
            admin, w["tenant"], "SELECT count(*) FROM crm.booking_line WHERE booking_line_id = $1", w["line"]
        )
        == 1
    )
    assert await _as_owner(admin, w["tenant"], "SELECT count(*) FROM crm.supplier_bill_line") == 1


async def test_offboarding_with_accounting_records_needs_the_export(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    w = await _world(admin, app_pool)
    async with tenant_tx(app_pool, w["owner"], w["tenant"]) as ctx:
        assert await offboarding.accounting_records(ctx) == ["has_money", "has_supplier_bill"]
        with pytest.raises(Conflict) as err:
            await offboarding.request(ctx, export_waived=True)
    assert err.value.code == "accounting_export_required"
    other, people = await _agency(app_pool, "owner")
    async with tenant_tx(app_pool, people[0][0], other) as ctx:
        assert await offboarding.accounting_records(ctx) == []
