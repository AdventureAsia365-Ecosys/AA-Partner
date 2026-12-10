"""crm-100 (AA-1398, a contract file) on PostgreSQL with the RDS role shape: accounting records never leave through the
trash.

- ``crm.trip_delete_blockers``: a numbered invoice (open, void after issue, expired), a payment row, a cancellation
  charge with an amount, a live partner commission or a supplier bill line on one of the trip's lines blocks the trip;
  a draft invoice, a draft voided before issue (no number) or a waived charge of nothing does not; the crm-010 ledger
  codes are unchanged.
- ``crm.accounting_digest``: an invoice issued, a payment recorded or a bill deleted changes it; a reminder on an
  invoice (updated_at only) and a draft do not; a write committed by a transaction that started before the digest was
  taken changes it too (the timestamp race of the review).
- ``crm.erasure_request.export_built_at`` / ``export_accounting_digest`` and the setting
  ``crm.retention.accounting_years`` (default 10, floor 10).
- ``crm.accounting_delete_blockers``: the scopes booking_line, agency_supplier and tenant; the margin-role policies do
  not hide a bill from an assistant (definer); no tenant context raises.
- ``crm.erase_subject``: a blocked trip is refused (CRM11, dry run too); a plain trip still erases; a booking line or a
  supplier with a supplier bill is refused live (CRM58) and only counted in a dry run; the agency erase at offboarding
  deletes them (only scope tenant of an offboarding agency gets through); another scope of an offboarding agency, a
  direct DELETE (a trip with a numbered invoice or a charged cancellation, a bill by the owner role) and a TRUNCATE are
  refused.
- Registered; the file runs again as a no-op.
"""

from __future__ import annotations

import asyncio
import json
import uuid
from pathlib import Path
from typing import Any

import asyncpg
import pytest

from tests.integration.conftest import OWNER
from tests.integration.test_crm051_schema import _agency, _as_owner, _bill, _invoice, _line, _rates, _trip

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

MIGRATION = Path(__file__).resolve().parents[2] / "migrations" / "100_crm_accounting_delete_block.sql"
CRM101 = MIGRATION.with_name("101_crm_client_erase_closed_trips.sql")
GUARDED = (
    "cancellation_charge",
    "commission",
    "invoice",
    "invoice_line",
    "partner_commission",
    "payment",
    "refund_request",
    "supplier_bill",
    "supplier_bill_line",
)


async def _app(pool: asyncpg.Pool, tenant: uuid.UUID, sql: str, *args: Any, role: str = "owner") -> Any:
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant))
        await conn.execute("SELECT set_config('app.actor', 'member:test', true)")
        await conn.execute("SELECT set_config('app.member_role', $1, true)", role)
        return await conn.fetchval(sql, *args)


async def _blockers(pool: asyncpg.Pool, tenant: uuid.UUID, trip: uuid.UUID, role: str = "owner") -> list[str]:
    return list(await _app(pool, tenant, "SELECT crm.trip_delete_blockers($1)", trip, role=role))


async def _accounting(
    pool: asyncpg.Pool, tenant: uuid.UUID, scope: str, subject: uuid.UUID, role: str = "owner"
) -> list:
    return list(await _app(pool, tenant, "SELECT crm.accounting_delete_blockers($1, $2)", scope, subject, role=role))


async def _erase(pool: asyncpg.Pool, tenant: uuid.UUID, scope: str, subject: uuid.UUID, *, dry_run: bool) -> dict:
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant))
        await conn.execute("SELECT set_config('app.actor', 'job:crm_lifecycle', true)")
        await conn.execute("SET LOCAL ROLE crm_eraser")
        return json.loads(await conn.fetchval("SELECT crm.erase_subject($1, $2, NULL, $3)", scope, subject, dry_run))


async def _count(admin: asyncpg.Connection, tenant: uuid.UUID, table: str) -> int:
    return int(await _as_owner(admin, tenant, f"SELECT count(*) FROM crm.{table}"))  # noqa: S608 — fixed names


async def _payment(admin: asyncpg.Connection, tenant: uuid.UUID, trip: uuid.UUID, invoice: uuid.UUID) -> None:
    await _as_owner(
        admin, tenant,
        "INSERT INTO crm.payment (trip_id, invoice_id, amount, currency, method, received_on, entry_kind) "
        "VALUES ($1, $2, 100, 'USD', 'bank_transfer', current_date, 'payment')",
        trip, invoice,
    )  # fmt: skip


async def _charge(admin: asyncpg.Connection, tenant: uuid.UUID, trip: uuid.UUID, charge: str) -> None:
    waived = charge == "0"
    await _as_owner(
        admin, tenant,
        "INSERT INTO crm.cancellation_charge (trip_id, currency, trip_total, policy_charge, charge_amount, decision, "
        "reason, paid_amount, kept_amount, refund_due, invoiced_amount) "
        "VALUES ($1, 'USD', 1100, $2::numeric, $2::numeric, $3, 'Moved to next season', 0, 0, 0, 0)",
        trip, charge, "waived" if waived else "override",
    )  # fmt: skip


async def _reapply_crm101(admin: asyncpg.Connection) -> None:
    await admin.execute(f"SET ROLE {OWNER}")
    try:
        await admin.execute(CRM101.read_text(encoding="utf-8"))
    finally:
        await admin.execute("RESET ROLE")


async def test_crm100_is_registered_and_runs_again_as_a_no_op(admin: asyncpg.Connection) -> None:
    assert await admin.fetchval("SELECT count(*) FROM shared.schema_versions WHERE version = 'crm-100'") == 1
    await admin.execute(f"SET ROLE {OWNER}")
    try:
        await admin.execute(MIGRATION.read_text(encoding="utf-8"))
    finally:
        await admin.execute("RESET ROLE")
    triggers = await admin.fetch(
        "SELECT c.relname FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid"
        " WHERE c.relnamespace = 'crm'::regnamespace AND tg.tgname = c.relname || '_accounting_guard'"
        " ORDER BY c.relname"
    )
    assert tuple(r["relname"] for r in triggers) == GUARDED
    truncates = await admin.fetch(
        "SELECT c.relname FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid"
        " WHERE c.relnamespace = 'crm'::regnamespace AND tg.tgname = c.relname || '_accounting_no_truncate'"
        " ORDER BY c.relname"
    )
    assert tuple(r["relname"] for r in truncates) == tuple(t for t in GUARDED if t != "payment")
    definer = await admin.fetchrow(
        "SELECT prosecdef AS definer, pg_get_userbyid(proowner) AS owner FROM pg_proc"
        " WHERE oid = 'crm.accounting_delete_blockers(text, uuid)'::regprocedure"
    )
    assert (definer["definer"], definer["owner"]) == (True, OWNER)


async def _voided_draft(admin: asyncpg.Connection, tenant: uuid.UUID, trip: uuid.UUID) -> uuid.UUID:
    """A draft voided before issue: status void, no number (crm-024 invoice_issue_chk allows it)."""
    return await _as_owner(
        admin, tenant,
        "INSERT INTO crm.invoice (trip_id, kind, status, currency, subtotal_amount, tax_amount, total_amount, "
        "tax_rate, tax_label, tax_inclusive, voided_at, voided_by, void_reason) "
        "VALUES ($1, 'service_fee', 'void', 'USD', 100, 0, 100, 0, 'VAT', false, now(), 'member:test', "
        "'trip cancelled') RETURNING invoice_id",
        trip,
    )  # fmt: skip


@pytest.mark.parametrize(
    ("status", "blocks"),
    [("draft", False), ("void_draft", False), ("open", True), ("void", True), ("expired", True)],
)
async def test_an_invoice_with_a_number_blocks_the_trip(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool, status: str, blocks: bool
) -> None:
    ids = await _agency(admin)
    trip = await _trip(admin, ids["tenant"], 2, [])
    if status == "void_draft":
        await _voided_draft(admin, ids["tenant"], trip)
    else:
        await _invoice(admin, ids["tenant"], trip, "service_fee", "100", "10", "USD", status=status)
    assert await _blockers(app_pool, ids["tenant"], trip) == (["has_money"] if blocks else [])
    if blocks:
        for dry_run in (True, False):
            with pytest.raises(asyncpg.PostgresError, match="delete_blocked has_money") as err:
                await _erase(app_pool, ids["tenant"], "trip", trip, dry_run=dry_run)
            assert err.value.sqlstate == "CRM11"
        assert await _count(admin, ids["tenant"], "invoice") == 1


async def test_a_payment_and_a_charge_with_an_amount_block_the_trip(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    ids = await _agency(admin)
    paid = await _trip(admin, ids["tenant"], 2, [])
    invoice = await _invoice(admin, ids["tenant"], paid, "service_fee", "100", "0", "USD")
    await _payment(admin, ids["tenant"], paid, invoice)
    assert await _blockers(app_pool, ids["tenant"], paid) == ["has_money"]
    charged = await _trip(admin, ids["tenant"], 2, [], stage="lost")
    await _charge(admin, ids["tenant"], charged, "150")
    assert await _blockers(app_pool, ids["tenant"], charged) == ["has_money"]
    waived = await _trip(admin, ids["tenant"], 2, [], stage="lost")
    await _charge(admin, ids["tenant"], waived, "0")
    assert await _blockers(app_pool, ids["tenant"], waived) == []


async def test_a_supplier_bill_blocks_its_trip_line_and_supplier_even_for_an_assistant(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    await _rates(admin)
    ids = await _agency(admin)
    trip = await _trip(admin, ids["tenant"], 2, [])
    line = await _line(admin, ids["tenant"], trip, ids["own"], "agency", "planning")
    await _bill(app_pool, ids["tenant"], ids["own"], "LL-2026-7", "80", "1", {line: "80"})
    # A recorded bill on the other supplier with no line yet: the supplier alone is blocked.
    await _bill(app_pool, ids["tenant"], ids["other_own"], "RB-11", "40", "1", {})
    for role in ("owner", "assistant"):  # the assistant cannot read bills (margin policy); the answer is the same
        assert await _blockers(app_pool, ids["tenant"], trip, role) == ["has_supplier_bill"]
        assert await _accounting(app_pool, ids["tenant"], "booking_line", line, role) == ["has_supplier_bill"]
        assert await _accounting(app_pool, ids["tenant"], "agency_supplier", ids["own"], role) == ["has_supplier_bill"]
        assert await _accounting(app_pool, ids["tenant"], "agency_supplier", ids["other_own"], role) == [
            "has_supplier_bill"
        ]
    assert await _accounting(app_pool, ids["tenant"], "agency_supplier", ids["aa"]) == []
    assert await _accounting(app_pool, ids["tenant"], "tenant", ids["tenant"]) == ["has_supplier_bill"]

    # The purge path: a dry run counts the line (no trigger fires), a live erase is refused and deletes nothing.
    dry = await _erase(app_pool, ids["tenant"], "booking_line", line, dry_run=True)
    assert dry["counts"]["booking_line"] == 1
    with pytest.raises(asyncpg.PostgresError, match="accounting_record") as err:
        await _erase(app_pool, ids["tenant"], "booking_line", line, dry_run=False)
    assert err.value.sqlstate == "CRM58"
    with pytest.raises(asyncpg.PostgresError, match="accounting_record") as err:
        await _erase(app_pool, ids["tenant"], "agency_supplier", ids["other_own"], dry_run=False)
    assert err.value.sqlstate == "CRM58"
    assert await _count(admin, ids["tenant"], "supplier_bill") == 2
    assert await _count(admin, ids["tenant"], "supplier_bill_line") == 1
    assert await _count(admin, ids["tenant"], "booking_line") == 1

    # The agency erase at offboarding is the one erase that takes them (after the owner's accounting export).
    await _as_owner(
        admin, ids["tenant"], "UPDATE crm.tenant SET status = 'offboarding' WHERE tenant_id = $1", ids["tenant"]
    )
    await _erase(app_pool, ids["tenant"], "tenant", ids["tenant"], dry_run=False)
    assert await _count(admin, ids["tenant"], "supplier_bill") == 0
    assert await _count(admin, ids["tenant"], "booking_line") == 0


async def test_a_plain_trip_still_erases_and_a_plain_line_and_supplier_too(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    ids = await _agency(admin)
    trip = await _trip(admin, ids["tenant"], 2, [], stage="lost")
    await _invoice(admin, ids["tenant"], trip, "service_fee", "100", "10", "USD", status="draft")
    line = await _line(admin, ids["tenant"], trip, ids["own"], "agency", "planning")
    await _charge(admin, ids["tenant"], trip, "0")
    assert await _blockers(app_pool, ids["tenant"], trip) == []
    assert await _accounting(app_pool, ids["tenant"], "booking_line", line) == []
    assert await _accounting(app_pool, ids["tenant"], "agency_supplier", ids["other_own"]) == []
    assert await _accounting(app_pool, ids["tenant"], "tenant", ids["tenant"]) == []
    erased = await _erase(app_pool, ids["tenant"], "trip", trip, dry_run=False)
    assert erased["counts"]["invoice"] == 1  # the draft: no number, not an accounting voucher
    assert await _count(admin, ids["tenant"], "trip") == 0
    assert await _count(admin, ids["tenant"], "cancellation_charge") == 0
    await _erase(app_pool, ids["tenant"], "agency_supplier", ids["other_own"], dry_run=False)
    assert await _count(admin, ids["tenant"], "agency_supplier") == 2  # the AA row and the supplier still named


async def test_a_direct_delete_never_takes_an_accounting_record(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    """Review fix: the guard acts in every context, not only inside an erase (crm_app has DELETE on crm.trip; the
    cancellation charge goes with its trip by ON DELETE CASCADE)."""
    await _rates(admin)
    ids = await _agency(admin)
    tenant = ids["tenant"]
    charged = await _trip(admin, tenant, 2, [], stage="lost")
    await _charge(admin, tenant, charged, "150")
    with pytest.raises(asyncpg.PostgresError, match="accounting_record") as err:
        await _app(app_pool, tenant, "DELETE FROM crm.trip WHERE trip_id = $1", charged)
    assert err.value.sqlstate == "CRM58"
    assert await _count(admin, tenant, "cancellation_charge") == 1

    invoiced = await _trip(admin, tenant, 2, [], stage="completed")
    await _invoice(admin, tenant, invoiced, "service_fee", "100", "0", "USD", status="paid")
    with pytest.raises(asyncpg.PostgresError) as err:
        await _app(app_pool, tenant, "DELETE FROM crm.trip WHERE trip_id = $1", invoiced)
    assert err.value.sqlstate in ("CRM58", "23503")  # the invoice's NO ACTION key or the guard: refused either way
    with pytest.raises(asyncpg.PostgresError, match="accounting_record") as err:
        await _as_owner(admin, tenant, "DELETE FROM crm.invoice WHERE trip_id = $1", invoiced)
    assert err.value.sqlstate == "CRM58"

    await _bill(app_pool, tenant, ids["other_own"], "RB-12", "40", "1", {})
    with pytest.raises(asyncpg.PostgresError, match="accounting_record") as err:
        await _as_owner(admin, tenant, "DELETE FROM crm.supplier_bill")
    assert err.value.sqlstate == "CRM58"
    for table in GUARDED:
        if table == "payment":
            continue  # payment_no_truncate (crm-016) refuses it already
        with pytest.raises(asyncpg.PostgresError, match="accounting_record") as err:
            await _as_owner(admin, tenant, f"TRUNCATE crm.{table} CASCADE")  # noqa: S608 — fixed names
        assert err.value.sqlstate == "CRM58"
    assert await _count(admin, tenant, "supplier_bill") == 1
    assert await _count(admin, tenant, "invoice") == 1

    # A draft is no record: it still goes with its trip.
    plain = await _trip(admin, tenant, 2, [], stage="lost")
    await _charge(admin, tenant, plain, "0")
    assert await _app(app_pool, tenant, "WITH d AS (DELETE FROM crm.trip WHERE trip_id = $1 RETURNING 1) "
                      "SELECT count(*) FROM d", plain) == 1  # fmt: skip


async def test_an_offboarding_agency_lets_only_the_agency_erase_through(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    """Review fix: the exemption is the agency erase (scope tenant), not the agency's status."""
    await _reapply_crm101(admin)  # an older file re-run earlier in the shard may have put back its erase_subject text
    await _rates(admin)
    ids = await _agency(admin)
    tenant = ids["tenant"]
    trip = await _trip(admin, tenant, 2, [])
    line = await _line(admin, tenant, trip, ids["own"], "agency", "planning")
    await _bill(app_pool, tenant, ids["own"], "LL-2026-9", "80", "1", {line: "80"})
    await _as_owner(admin, tenant, "UPDATE crm.tenant SET status = 'offboarding' WHERE tenant_id = $1", tenant)
    with pytest.raises(asyncpg.PostgresError, match="accounting_record") as err:
        await _erase(app_pool, tenant, "booking_line", line, dry_run=False)
    assert err.value.sqlstate == "CRM58"
    assert await _count(admin, tenant, "supplier_bill_line") == 1
    with pytest.raises(asyncpg.PostgresError, match="accounting_record"):
        await _as_owner(admin, tenant, "DELETE FROM crm.supplier_bill_line")
    # The erase of the agency itself (scope tenant) takes everything.
    await _erase(app_pool, tenant, "tenant", tenant, dry_run=False)
    assert await _count(admin, tenant, "supplier_bill_line") == 0


async def test_the_function_needs_an_agency_and_a_known_scope(app_pool: asyncpg.Pool) -> None:
    async with app_pool.acquire() as conn, conn.transaction():
        with pytest.raises(asyncpg.PostgresError) as err:
            await conn.fetchval("SELECT crm.accounting_delete_blockers('trip', $1)", uuid.uuid4())
        assert err.value.sqlstate == "22023"
    tenant = uuid.uuid4()
    for scope, subject in (("document", uuid.uuid4()), ("tenant", uuid.uuid4())):
        async with app_pool.acquire() as conn, conn.transaction():
            await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant))
            with pytest.raises(asyncpg.PostgresError) as err:
                await conn.fetchval("SELECT crm.accounting_delete_blockers($1, $2)", scope, subject)
            assert err.value.sqlstate == "22023"


async def test_a_cancelled_trip_with_a_voided_draft_goes_to_the_trash_and_purges(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    """A draft voided when its trip was cancelled has no number: the trip still leaves through the trash."""
    ids = await _agency(admin)
    trip = await _trip(admin, ids["tenant"], 2, [], stage="lost")
    await _voided_draft(admin, ids["tenant"], trip)
    assert await _blockers(app_pool, ids["tenant"], trip) == []
    erased = await _erase(app_pool, ids["tenant"], "trip", trip, dry_run=False)
    assert erased["counts"]["invoice"] == 1
    assert await _count(admin, ids["tenant"], "invoice") == 0


async def _digest(pool: asyncpg.Pool, tenant: uuid.UUID) -> str:
    return str(await _app(pool, tenant, "SELECT crm.accounting_digest()"))


async def test_the_accounting_digest_changes_with_every_record(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    ids = await _agency(admin)
    tenant = ids["tenant"]
    trip = await _trip(admin, tenant, 2, [])
    invoice = await _invoice(admin, tenant, trip, "service_fee", "100", "0", "USD")
    built = await _digest(app_pool, tenant)
    await _invoice(admin, tenant, trip, "service_fee", "50", "0", "USD", status="draft")
    await _as_owner(  # a reminder touches updated_at only: not an accounting event
        admin, tenant,
        "UPDATE crm.invoice SET reminder_count = reminder_count + 1, last_reminded_at = now() WHERE invoice_id = $1",
        invoice,
    )  # fmt: skip
    assert await _digest(app_pool, tenant) == built
    await _payment(admin, tenant, trip, invoice)
    after_payment = await _digest(app_pool, tenant)
    assert after_payment != built
    await _invoice(admin, tenant, trip, "service_fee", "70", "0", "USD")  # issued after
    assert await _digest(app_pool, tenant) != after_payment
    other = await _agency(admin)
    assert await _digest(app_pool, other["tenant"]) != await _digest(app_pool, tenant)
    async with app_pool.acquire() as conn, conn.transaction():
        with pytest.raises(asyncpg.PostgresError) as err:
            await conn.fetchval("SELECT crm.accounting_digest()")
        assert err.value.sqlstate == "22023"


async def test_a_record_of_a_transaction_older_than_the_export_changes_the_digest(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    """The review's race: a payment written by a transaction that started BEFORE the export (its created_at is older
    than the export's build time) and committed after the export read the table. A timestamp comparison missed it;
    the digest taken before the export does not."""
    ids = await _agency(admin)
    tenant = ids["tenant"]
    trip = await _trip(admin, tenant, 2, [])
    invoice = await _invoice(admin, tenant, trip, "service_fee", "100", "0", "USD")
    async with app_pool.acquire() as writer:
        tx = writer.transaction()
        await tx.start()
        await writer.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant))
        await writer.execute("SELECT set_config('app.actor', 'member:test', true)")
        await writer.execute("SELECT set_config('app.member_role', 'owner', true)")
        await writer.execute("SELECT now()")  # the transaction's time is fixed here, before the export
        await asyncio.sleep(0.05)
        built = await _digest(app_pool, tenant)  # the export job: digest first, then the tables
        await writer.execute(
            "INSERT INTO crm.payment (trip_id, invoice_id, amount, currency, method, received_on, entry_kind) "
            "VALUES ($1, $2, 100, 'USD', 'bank_transfer', current_date, 'payment')",
            trip, invoice,
        )  # fmt: skip
        await tx.commit()
    assert await _digest(app_pool, tenant) != built


async def test_the_export_build_time_and_the_accounting_years_setting(admin: asyncpg.Connection) -> None:
    columns = {
        r["attname"]: r["type"]
        for r in await admin.fetch(
            "SELECT attname, format_type(atttypid, atttypmod) AS type FROM pg_attribute"
            " WHERE attrelid = 'crm.erasure_request'::regclass AND NOT attisdropped"
            " AND attname IN ('export_built_at', 'export_accounting_digest')"
        )
    }
    assert columns == {"export_built_at": "timestamp with time zone", "export_accounting_digest": "text"}
    row = await admin.fetchrow(
        "SELECT default_value, min_value, scope_kind, approval FROM crm.setting_definition"
        " WHERE key = 'crm.retention.accounting_years'"
    )
    assert row is not None
    assert (json.loads(row["default_value"]), int(row["min_value"])) == (10, 10)
    assert (row["scope_kind"], row["approval"]) == ("platform", "maker_checker")
