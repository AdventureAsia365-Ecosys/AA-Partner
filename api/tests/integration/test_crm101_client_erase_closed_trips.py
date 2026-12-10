"""crm-101 (AA-1398, a contract file) on PostgreSQL with the RDS role shape: a client can be erased while a closed trip
of theirs keeps its accounting records.

- ``crm.client_erase_blocking_trips``: an open trip refuses; a closed trip that can still be deleted refuses (delete it
  first, as before); a closed trip that keeps a record (a numbered invoice) does not; a trip in the trash does not; no
  tenant context raises.
- ``crm.erase_subject('traveler')``: the client of a completed trip with a numbered invoice is erased (their trip rows,
  party row and profile go); the trip and the invoice stay; the result counts ``kept_trips``. The same client on an open
  trip, or on a lost trip with no record, is refused (CRM12), dry run included; so is a kept trip when the caller does
  not set ``app.erase_kept_trips`` (the ship gap guard: the code before the AA-1398 code PR keeps the crm-038 refusal).
- A kept trip the client was the only traveller of (review blocker): its trip-level note, its documents with no
  traveller (an invoice PDF stays as an accounting voucher, a confirmation PDF goes with its S3 key in
  ``crm.client_erase_document_ids``), its supplier conversation and message, its ops release, its voucher details, the
  proposal body and the free-text title go; the invoice and its bill-to snapshot stay.
- A kept trip shared with another traveller: the party documents, the ops release and the voucher details go; the
  trip-level note, the supplier thread, a trip-level ticket and the proposal body stay with the other traveller.
- ``crm.invoice.bill_to_name_enc``: only on a numbered invoice, set once; ``crm.proposal.body_enc`` is nullable.
- The crm-038 behaviour of every other scope is untouched (the trip erase of a plain trip still runs).
- Registered; the file runs again as a no-op.
"""

from __future__ import annotations

import json
import os
import uuid
from pathlib import Path
from typing import Any

import asyncpg
import pytest

from tests.integration.conftest import OWNER
from tests.integration.test_crm051_schema import _agency, _as_owner, _invoice, _trip

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

MIGRATION = Path(__file__).resolve().parents[2] / "migrations" / "101_crm_client_erase_closed_trips.sql"


def _blob() -> bytes:
    return os.urandom(40)  # shaped like a sealed value (>= 30 bytes); never opened here


async def _client(admin: asyncpg.Connection, tenant: uuid.UUID, trips: list[uuid.UUID]) -> dict[str, uuid.UUID]:
    """A client with an F2 profile, lead traveller of every trip in ``trips``."""
    ids = {"traveler": uuid.uuid4(), "token": uuid.uuid4()}
    await _as_owner(admin, tenant, "INSERT INTO crm.traveler_profile (traveler_token) VALUES ($1)", ids["token"])
    await _as_owner(
        admin, tenant,
        "INSERT INTO crm.traveler (traveler_id, display_name_enc, profile_token_enc) VALUES ($1, $2, $3)",
        ids["traveler"], _blob(), _blob(),
    )  # fmt: skip
    for trip in trips:
        await _as_owner(
            admin, tenant,
            "INSERT INTO crm.trip_traveler (trip_id, traveler_id, role) VALUES ($1, $2, 'lead')",
            trip, ids["traveler"],
        )  # fmt: skip
        await _as_owner(
            admin, tenant,
            "INSERT INTO crm.trip_party (trip_id, traveler_token, role) VALUES ($1, $2, 'lead')",
            trip, ids["token"],
        )  # fmt: skip
    return ids


async def _blocking(pool: asyncpg.Pool, tenant: uuid.UUID, traveler: uuid.UUID) -> list[uuid.UUID]:
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant))
        return list(await conn.fetchval("SELECT crm.client_erase_blocking_trips($1)", traveler))


async def _erase(
    pool: asyncpg.Pool,
    tenant: uuid.UUID,
    scope: str,
    subject: uuid.UUID,
    token: Any,
    *,
    dry_run: bool,
    kept: bool = True,
) -> dict[str, Any]:
    """``kept``: the caller handles kept trips (app.erase_kept_trips = on, as app/lifecycle/erase.py of the code PR)."""
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant))
        await conn.execute("SELECT set_config('app.actor', 'job:crm_lifecycle', true)")
        if kept:
            await conn.execute("SELECT set_config('app.erase_kept_trips', 'on', true)")
        await conn.execute("SET LOCAL ROLE crm_eraser")
        return json.loads(
            await conn.fetchval("SELECT crm.erase_subject($1, $2, $3, $4)", scope, subject, token, dry_run)
        )


async def _count(admin: asyncpg.Connection, tenant: uuid.UUID, sql: str, *args: Any) -> int:
    return int(await _as_owner(admin, tenant, sql, *args))


async def test_crm101_is_registered_and_runs_again_as_a_no_op(admin: asyncpg.Connection) -> None:
    assert await admin.fetchval("SELECT count(*) FROM shared.schema_versions WHERE version = 'crm-101'") == 1
    await admin.execute(f"SET ROLE {OWNER}")
    try:
        await admin.execute(MIGRATION.read_text(encoding="utf-8"))
    finally:
        await admin.execute("RESET ROLE")
    definer = await admin.fetchval(
        "SELECT prosecdef FROM pg_proc WHERE oid = 'crm.erase_subject(text, uuid, uuid, boolean)'::regprocedure"
    )
    assert definer is True


async def test_a_client_of_a_closed_trip_with_an_invoice_is_erased_and_the_invoice_stays(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    ids = await _agency(admin)
    tenant = ids["tenant"]
    trip = await _trip(admin, tenant, 2, [], stage="completed")
    await _invoice(admin, tenant, trip, "service_fee", "100", "0", "USD", status="paid")
    client = await _client(admin, tenant, [trip])
    assert await _blocking(app_pool, tenant, client["traveler"]) == []

    # Ship gap guard: a caller that does not handle kept trips (the code before the AA-1398 code PR) keeps the
    # crm-038 refusal, dry run included, and nothing changes.
    for dry_run in (True, False):
        with pytest.raises(asyncpg.PostgresError, match="traveler_on_trip") as err:
            await _erase(app_pool, tenant, "traveler", client["traveler"], client["token"], dry_run=dry_run, kept=False)
        assert err.value.sqlstate == "CRM12"
    assert await _count(admin, tenant, "SELECT count(*) FROM crm.trip_traveler WHERE trip_id = $1", trip) == 1

    dry = await _erase(app_pool, tenant, "traveler", client["traveler"], client["token"], dry_run=True)
    assert dry["counts"]["kept_trips"] == 1 and dry["counts"]["trip_traveler"] == 1
    assert dry["counts"]["kept_trips_shared"] == 0
    done = await _erase(app_pool, tenant, "traveler", client["traveler"], client["token"], dry_run=False)
    assert done["counts"]["kept_trips"] == 1
    assert done["counts"]["traveler"] == 1 and done["counts"]["trip_party"] == 1
    assert done["counts"]["traveler_profile"] == 1

    assert await _count(admin, tenant, "SELECT count(*) FROM crm.trip WHERE trip_id = $1", trip) == 1
    assert await _count(admin, tenant, "SELECT count(*) FROM crm.invoice WHERE trip_id = $1", trip) == 1
    assert await _count(admin, tenant, "SELECT count(*) FROM crm.trip_traveler WHERE trip_id = $1", trip) == 0
    assert await _count(admin, tenant, "SELECT count(*) FROM crm.trip_party WHERE trip_id = $1", trip) == 0
    assert await _count(admin, tenant, "SELECT count(*) FROM crm.traveler") == 0


@pytest.mark.parametrize("stage", ["booked", "lost"])
async def test_an_open_trip_or_a_deletable_closed_trip_still_refuses(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool, stage: str
) -> None:
    """booked: an open trip, even with a numbered invoice. lost: a closed trip with no record (delete it first)."""
    ids = await _agency(admin)
    tenant = ids["tenant"]
    trip = await _trip(admin, tenant, 2, [], stage=stage)
    if stage == "booked":
        await _invoice(admin, tenant, trip, "service_fee", "100", "0", "USD")
    client = await _client(admin, tenant, [trip])
    assert await _blocking(app_pool, tenant, client["traveler"]) == [trip]
    for dry_run in (True, False):
        with pytest.raises(asyncpg.PostgresError, match="traveler_on_trip") as err:
            await _erase(app_pool, tenant, "traveler", client["traveler"], client["token"], dry_run=dry_run)
        assert err.value.sqlstate == "CRM12"
    assert await _count(admin, tenant, "SELECT count(*) FROM crm.traveler") == 1

    # The trip goes to the trash: the client erase runs as before (no trip kept).
    await _as_owner(
        admin, tenant,
        "UPDATE crm.trip SET deleted_at = now(), deleted_by = 'member:x', purge_after = now() WHERE trip_id = $1",
        trip,
    )  # fmt: skip
    assert await _blocking(app_pool, tenant, client["traveler"]) == []
    done = await _erase(app_pool, tenant, "traveler", client["traveler"], client["token"], dry_run=False)
    assert done["counts"]["kept_trips"] == 0 and done["counts"]["traveler"] == 1


async def test_the_function_is_the_owner_s_invoker_and_the_app_may_ask(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    row = await admin.fetchrow(
        "SELECT prosecdef AS definer, pg_get_userbyid(proowner) AS owner FROM pg_proc"
        " WHERE oid = 'crm.client_erase_blocking_trips(uuid)'::regprocedure"
    )
    assert (row["definer"], row["owner"]) == (False, OWNER)
    ids = await _agency(admin)
    assert await _blocking(app_pool, ids["tenant"], uuid.uuid4()) == []
    # Review fix: no tenant context raises (never "nothing blocks").
    for fn in ("client_erase_blocking_trips", "client_erase_document_ids"):
        async with app_pool.acquire() as conn, conn.transaction():
            with pytest.raises(asyncpg.PostgresError) as err:
                await conn.fetchval(f"SELECT crm.{fn}($1)", uuid.uuid4())  # noqa: S608 — fixed names
            assert err.value.sqlstate == "22023"


async def _document(
    admin: asyncpg.Connection, tenant: uuid.UUID, trip: uuid.UUID, kind: str, traveler: uuid.UUID | None = None
) -> uuid.UUID:
    document = uuid.uuid4()
    await _as_owner(
        admin, tenant,
        "INSERT INTO crm.document (document_id, trip_id, traveler_id, kind, s3_key, sha256, size_bytes, content_type, "
        "filename_enc, uploaded_by_kind) VALUES ($1, $2, $3, $4, $5, $6, 10, 'application/pdf', $7, 'member')",
        document, trip, traveler, kind, f"tenants/{tenant}/documents/{document}", os.urandom(32), _blob(),
    )  # fmt: skip
    return document


async def _trip_content(admin: asyncpg.Connection, ids: dict[str, Any], trip: uuid.UUID) -> dict[str, uuid.UUID]:
    """A closed trip's content that names the client without naming them as a row's traveller: a trip-level note, an
    invoice PDF and a confirmation PDF (traveller NULL, as the PDF job files them), a supplier thread with a message, an
    ops release (the supplier manifest), a voucher with a PNR, a proposal with its body."""
    tenant = ids["tenant"]
    out: dict[str, uuid.UUID] = {}
    out["note"] = await _as_owner(
        admin, tenant, "INSERT INTO crm.note (trip_id, kind, body_enc) VALUES ($1, 'internal', $2) RETURNING note_id",
        trip, _blob(),
    )  # fmt: skip
    out["invoice_pdf"] = await _document(admin, tenant, trip, "invoice_pdf")
    out["confirmation_pdf"] = await _document(admin, tenant, trip, "confirmation_pdf")
    out["conversation"] = await _as_owner(
        admin, tenant,
        "INSERT INTO crm.conversation (trip_id, channel, agency_supplier_id) VALUES ($1, 'email', $2) "
        "RETURNING conversation_id",
        trip, ids["own"],
    )  # fmt: skip
    out["message"] = await _as_owner(
        admin, tenant,
        "INSERT INTO crm.message (conversation_id, direction, status, body_enc, match_method) "
        "VALUES ($1, 'in', 'received', $2, 'trip_token') RETURNING message_id",
        out["conversation"], _blob(),
    )  # fmt: skip
    out["ops_release"] = await _as_owner(
        admin, tenant,
        "INSERT INTO crm.ops_release (trip_id, payload_enc) VALUES ($1, $2) RETURNING ops_release_id", trip, _blob(),
    )  # fmt: skip
    line = await _as_owner(
        admin, tenant,
        "INSERT INTO crm.booking_line (trip_id, supplier_kind, agency_supplier_id, status, title) "
        "VALUES ($1, 'agency', $2, 'confirmed', 'Boat day') RETURNING booking_line_id",
        trip, ids["own"],
    )  # fmt: skip
    out["voucher"] = await _as_owner(
        admin, tenant,
        "INSERT INTO crm.booking_line_voucher (booking_line_id, trip_id, pnr_enc, note_enc) VALUES ($1, $2, $3, $4) "
        "RETURNING booking_line_voucher_id",
        line, trip, _blob(), _blob(),
    )  # fmt: skip
    out["proposal"] = await _as_owner(
        admin, tenant,
        "INSERT INTO crm.proposal (trip_id, version, body_enc, currency, total_amount, deposit_amount) "
        "VALUES ($1, 1, $2, 'USD', 100, 100) RETURNING proposal_id",
        trip, _blob(),
    )  # fmt: skip
    return out


async def _doc_ids(pool: asyncpg.Pool, tenant: uuid.UUID, traveler: uuid.UUID) -> set[uuid.UUID]:
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant))
        return set(await conn.fetchval("SELECT crm.client_erase_document_ids($1)", traveler))


async def _exists(admin: asyncpg.Connection, tenant: uuid.UUID, table: str, column: str, value: uuid.UUID) -> bool:
    sql = f"SELECT count(*) FROM crm.{table} WHERE {column} = $1"  # noqa: S608 — fixed names
    return await _count(admin, tenant, sql, value) == 1


async def test_a_kept_trip_the_client_travelled_alone_keeps_its_records_not_its_content(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    ids = await _agency(admin)
    tenant = ids["tenant"]
    trip = await _trip(admin, tenant, 1, [], stage="completed")
    invoice = await _invoice(admin, tenant, trip, "service_fee", "100", "0", "USD", status="paid")
    await _as_owner(
        admin, tenant, "UPDATE crm.invoice SET bill_to_name_enc = $2 WHERE invoice_id = $1", invoice, _blob()
    )
    content = await _trip_content(admin, ids, trip)
    client = await _client(admin, tenant, [trip])
    own_scan = await _document(admin, tenant, trip, "invoice_pdf", client["traveler"])  # a voucher filed on the client

    # The document keys the erase module deletes: the confirmation PDF only (the invoice PDFs are vouchers).
    assert await _doc_ids(app_pool, tenant, client["traveler"]) == {content["confirmation_pdf"]}

    dry = await _erase(app_pool, tenant, "traveler", client["traveler"], client["token"], dry_run=True)
    assert (dry["counts"]["kept_trips"], dry["counts"]["kept_trips_shared"], dry["counts"]["kept_vouchers"]) == (
        1,
        0,
        2,
    )
    assert dry["counts"]["note"] == 1 and dry["counts"]["document"] == 1 and dry["counts"]["message"] == 1
    assert await _exists(admin, tenant, "note", "note_id", content["note"])  # a dry run changes nothing

    done = await _erase(app_pool, tenant, "traveler", client["traveler"], client["token"], dry_run=False)
    counts = done["counts"]
    assert counts["document"] == 1 and counts["document_unlinked"] == 1
    assert counts["conversation"] == 1 and counts["message"] == 1 and counts["ops_release"] == 1
    assert counts["booking_line_voucher"] == 1 and counts["proposal_body_scrubbed"] == 1
    assert counts["trip_scrubbed"] == 1

    gone = (("note", "note_id", "note"), ("document", "document_id", "confirmation_pdf"),
            ("conversation", "conversation_id", "conversation"), ("message", "message_id", "message"),
            ("ops_release", "ops_release_id", "ops_release"),
            ("booking_line_voucher", "booking_line_voucher_id", "voucher"))  # fmt: skip
    for table, column, key in gone:
        assert not await _exists(admin, tenant, table, column, content[key]), table
    assert await _exists(admin, tenant, "document", "document_id", content["invoice_pdf"])
    assert (
        await _as_owner(admin, tenant, "SELECT traveler_id FROM crm.document WHERE document_id = $1", own_scan) is None
    )
    assert await _as_owner(
        admin, tenant, "SELECT body_enc IS NULL FROM crm.proposal WHERE proposal_id = $1", content["proposal"]
    )
    title = await _as_owner(admin, tenant, "SELECT title FROM crm.trip WHERE trip_id = $1", trip)
    assert title == "Trip " + trip.hex[:8].upper()
    kept = await _as_owner(admin, tenant, "SELECT bill_to_name_enc IS NOT NULL FROM crm.invoice WHERE invoice_id = $1",
                           invoice)  # fmt: skip
    assert kept is True
    assert await _count(admin, tenant, "SELECT count(*) FROM crm.booking_line WHERE trip_id = $1", trip) == 1


async def test_a_kept_trip_shared_with_another_traveller_loses_what_names_the_party(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    ids = await _agency(admin)
    tenant = ids["tenant"]
    trip = await _trip(admin, tenant, 2, [], stage="completed")
    await _invoice(admin, tenant, trip, "service_fee", "100", "0", "USD", status="paid")
    content = await _trip_content(admin, ids, trip)
    client = await _client(admin, tenant, [trip])
    companion = await _client(admin, tenant, [])
    await _as_owner(
        admin, tenant, "INSERT INTO crm.trip_traveler (trip_id, traveler_id, role) VALUES ($1, $2, 'companion')",
        trip, companion["traveler"],
    )  # fmt: skip
    ticket = await _document(admin, tenant, trip, "ticket")  # trip-level, may list the whole party
    assert await _doc_ids(app_pool, tenant, client["traveler"]) == {content["confirmation_pdf"]}

    done = await _erase(app_pool, tenant, "traveler", client["traveler"], client["token"], dry_run=False)
    counts = done["counts"]
    assert (counts["kept_trips"], counts["kept_trips_shared"]) == (1, 1)
    assert counts["ops_release"] == 1 and counts["booking_line_voucher_scrubbed"] == 1
    assert not await _exists(admin, tenant, "document", "document_id", content["confirmation_pdf"])
    assert not await _exists(admin, tenant, "ops_release", "ops_release_id", content["ops_release"])
    voucher = await _as_owner(
        admin, tenant, "SELECT num_nonnulls(pnr_enc, note_enc) FROM crm.booking_line_voucher "
        "WHERE booking_line_voucher_id = $1", content["voucher"],
    )  # fmt: skip
    assert voucher == 0
    # The other traveller's trip keeps its notes, thread, invoice PDF, proposal body and title.
    stays = (
        ("note", "note_id", "note"),
        ("conversation", "conversation_id", "conversation"),
        ("message", "message_id", "message"),
        ("document", "document_id", "invoice_pdf"),
    )
    for table, column, key in stays:
        assert await _exists(admin, tenant, table, column, content[key]), table
    # A trip-level ticket stays too (the receipt's shared_content_kept names documents: app/portability/subject.py).
    assert await _exists(admin, tenant, "document", "document_id", ticket)
    assert await _as_owner(
        admin, tenant, "SELECT body_enc IS NOT NULL FROM crm.proposal WHERE proposal_id = $1", content["proposal"]
    )
    assert await _as_owner(admin, tenant, "SELECT title FROM crm.trip WHERE trip_id = $1", trip) == "Highlands 8 days"
    assert await _count(admin, tenant, "SELECT count(*) FROM crm.trip_traveler WHERE trip_id = $1", trip) == 1


async def test_the_bill_to_snapshot_is_set_once_on_a_numbered_invoice(
    admin: asyncpg.Connection, app_pool: asyncpg.Pool
) -> None:
    ids = await _agency(admin)
    tenant = ids["tenant"]
    trip = await _trip(admin, tenant, 1, [], stage="booked")
    draft = await _invoice(admin, tenant, trip, "service_fee", "100", "0", "USD", status="draft")
    issued = await _invoice(admin, tenant, trip, "service_fee", "100", "0", "USD")
    with pytest.raises(asyncpg.PostgresError) as err:
        await _app(
            app_pool, tenant, "UPDATE crm.invoice SET bill_to_name_enc = $2 WHERE invoice_id = $1", draft, _blob()
        )
    assert err.value.sqlstate == "23514"  # invoice_bill_to_chk: a number first
    await _app(app_pool, tenant, "UPDATE crm.invoice SET bill_to_name_enc = $2 WHERE invoice_id = $1", issued, _blob())
    with pytest.raises(asyncpg.PostgresError, match="row_sealed") as err:
        await _app(
            app_pool, tenant, "UPDATE crm.invoice SET bill_to_name_enc = $2 WHERE invoice_id = $1", issued, _blob()
        )
    assert err.value.sqlstate == "CRM31"
    nullable = await admin.fetchval(
        "SELECT NOT attnotnull FROM pg_attribute WHERE attrelid = 'crm.proposal'::regclass AND attname = 'body_enc'"
    )
    assert nullable is True


async def _app(pool: asyncpg.Pool, tenant: uuid.UUID, sql: str, *args: Any) -> Any:
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant))
        await conn.execute("SELECT set_config('app.actor', 'member:test', true)")
        await conn.execute("SELECT set_config('app.member_role', 'owner', true)")
        return await conn.fetchval(sql, *args)
