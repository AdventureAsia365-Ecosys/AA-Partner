"""AA-1398 (crm-100) Python branches: accounting records never leave through the trash. The trash refuses a trip, a
booking line or a supplier that carries one (409 with ``accounting``), the daily purge keeps them
(``trash_restored_accounting_record``, DRY RUN too), and offboarding needs the export (no waiver, downloaded before the
erase). The SQL runs on PostgreSQL in tests/integration/test_crm100_accounting_delete_block.py and
test_aa1398_accounting_trash.py."""

from __future__ import annotations

import uuid
from typing import Any

import pytest

from app.errors import Conflict
from app.lifecycle import job as lifecycle_job
from app.lifecycle import offboarding, trash
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import TENANT, tenant_ctx
from tests.unit.test_lifecycle import ID, NOW, REQ, _aa_request, _request, _row, codes, lifecycle_ctx

DIGEST = "0" * 32  # the accounting digest the export was taken against (crm.accounting_digest)


@pytest.mark.asyncio
async def test_a_trip_with_money_names_its_blockers_and_the_accounting_reason() -> None:
    conn = ScriptedConn().on("FROM crm.trip WHERE", _row()).on("trip_delete_blockers", ["has_aa_line", "has_money"])
    with codes(Conflict, "has_money") as err:
        await trash.move_to_trash(tenant_ctx(conn), "trip", ID)
    assert err.info.value.extra == {
        "blockers": ["has_money", "has_aa_line"],
        "alternative": "cancel_trip",
        "accounting": True,
        "accounting_retention_years": 10,
    }
    # A signature or an AA booking alone is not an accounting record (the web words it as before).
    conn = ScriptedConn().on("FROM crm.trip WHERE", _row()).on("trip_delete_blockers", ["has_aa_line", "has_signature"])
    with codes(Conflict, "has_signature") as err:
        await trash.move_to_trash(tenant_ctx(conn), "trip", ID)
    assert err.info.value.extra["accounting"] is False


@pytest.mark.parametrize(
    ("kind", "table", "found", "alternative"),
    [
        ("booking_line", "crm.booking_line", ["has_supplier_bill", "has_commission"], "cancel_line"),
        ("agency_supplier", "crm.agency_supplier", ["has_supplier_bill"], "keep"),
    ],
)
@pytest.mark.asyncio
async def test_a_line_or_supplier_with_an_accounting_record_stays(
    kind: str, table: str, found: list[str], alternative: str
) -> None:
    """AA-1398 (crm-100): a supplier bill (or a claimed / received commission on the line) keeps it out of the trash:
    409 with the first code by the display order, every code, what the web offers instead, and a denied event."""
    conn = ScriptedConn().on(f"FROM {table} WHERE", _row()).on("accounting_delete_blockers", found)
    ctx = tenant_ctx(conn, role="agent")
    with codes(Conflict, "has_commission" if len(found) > 1 else "has_supplier_bill") as err:
        await trash.move_to_trash(ctx, kind, ID)
    assert err.info.value.extra == {
        "blockers": trash._ordered(found),
        "alternative": alternative,
        "accounting": True,
        "accounting_retention_years": 10,
    }
    assert conn.sql("accounting_delete_blockers") == [(kind, ID)]
    assert (ctx.audit_events[-1].outcome, ctx.audit_events[-1].object_kind) == ("denied", kind)
    assert not conn.sql("SET deleted_at")
    # Nothing found: it goes to the trash as before.
    conn = (
        ScriptedConn().on(f"FROM {table} WHERE", _row()).on("accounting_delete_blockers", []).on("SET deleted_at", NOW)
    )
    assert (await trash.move_to_trash(tenant_ctx(conn), kind, ID))["kind"] == kind


def test_the_blocker_order_puts_money_first_and_aa_last() -> None:
    assert trash._ordered(["has_aa_line", "has_supplier_bill", "has_money", "unknown"]) == [
        "has_money",
        "has_supplier_bill",
        "has_aa_line",
        "unknown",
    ]
    assert trash.is_accounting(["has_signature", "has_supplier_bill"])
    assert not trash.is_accounting(["has_signature", "has_aa_line"])


@pytest.mark.asyncio
async def test_the_purge_restores_trash_that_carries_an_accounting_record(monkeypatch: pytest.MonkeyPatch) -> None:
    """AA-1398 (crm-100, crm-101): a trip, booking line or agency supplier with an accounting record, or a document that
    is an accounting voucher, is never erased, DRY RUN included. It can only be in the trash from before the rule (the
    trash refuses it since), so a live run moves it back out of the trash with a restore event; a DRY RUN counts it."""
    erased: list[tuple[str, uuid.UUID]] = []

    async def fake_erase(ctx: Any, kind: str, subject: uuid.UUID, *, dry_run: bool, **_: Any) -> dict[str, int]:
        erased.append((kind, subject))
        return {kind: 1}

    async def fake_purge(ctx: Any, *, dry_run: bool) -> dict[str, int]:
        return {}

    monkeypatch.setattr(lifecycle_job.erase, "erase", fake_erase)
    monkeypatch.setattr(lifecycle_job.erase, "purge_expired", fake_purge)

    def books(kind: str, subject: uuid.UUID) -> list[str]:
        return ["has_supplier_bill"] if subject == ID else []

    def voucher(subject: uuid.UUID) -> bool:
        return subject == ID

    for dry in (True, False):
        erased.clear()
        conn = (
            ScriptedConn()
            .on("accounting_delete_blockers", books)
            .on("document_is_accounting_voucher", voucher)
            .on("SET deleted_at = NULL", None)
            .on("FROM crm.trip WHERE deleted_at", [{"id": ID}, {"id": REQ}])
            .on("FROM crm.booking_line WHERE deleted_at", [{"id": ID}])
            .on("FROM crm.agency_supplier WHERE deleted_at", [{"id": ID}])
            .on("FROM crm.document WHERE deleted_at", [{"id": ID}, {"id": REQ}])
            .on("FROM crm.task WHERE deleted_at", [{"id": ID}])
            .on("AS due_submission", {"due_submission": 0, "due_trash_trip": 2})
        )
        ctx = lifecycle_ctx(conn)
        counts = await lifecycle_job.run_agency(ctx, dry_run=dry, keys=None, store=None)
        assert counts["trash_restored_accounting_record"] == 4
        assert erased == [("task", ID), ("document", REQ), ("trip", REQ)]
        assert sorted(a[0] for a in conn.sql("accounting_delete_blockers")) == [
            "agency_supplier",
            "booking_line",
            "trip",
            "trip",
        ]
        restored = sorted(flat.split()[1] for flat, _ in conn.calls if "SET deleted_at = NULL" in flat)
        assert restored == ([] if dry else ["crm.agency_supplier", "crm.booking_line", "crm.document", "crm.trip"])


@pytest.mark.asyncio
async def test_offboarding_with_accounting_records_needs_the_export(monkeypatch: pytest.MonkeyPatch) -> None:
    """AA-1398: an agency with accounting records cannot waive the export (request, accept) and cannot erase before
    the owner downloaded it; without records nothing changes."""

    async def counts(*_: Any, **__: Any) -> dict[str, int]:
        return {"invoice": 1}

    monkeypatch.setattr(offboarding.erase, "erase", counts)
    books = ["has_money", "has_supplier_bill"]
    ctx = tenant_ctx(ScriptedConn().on("accounting_delete_blockers('tenant'", books))
    with codes(Conflict, "accounting_export_required") as err:
        await offboarding.request(ctx, export_waived=True)
    assert err.info.value.extra == {"accounting_records": books, "accounting_retention_years": 10}
    assert (ctx.audit_events[-1].outcome, ctx.audit_events[-1].reason) == ("denied", "accounting_export_required")
    conn = (
        ScriptedConn()
        .on("accounting_delete_blockers('tenant'", books)
        .on("INSERT INTO crm.erasure_request", {"request_id": REQ, "created_at": NOW})
        .on("FOR UPDATE", _request())
    )
    await offboarding.request(tenant_ctx(conn), export_waived=False)  # the export is queued: fine
    assert conn.sql("INSERT INTO crm.job")
    with codes(Conflict, "accounting_export_required"):
        conn = ScriptedConn().on("accounting_delete_blockers('tenant'", books).on("FOR UPDATE", _aa_request())
        await offboarding.accept(tenant_ctx(conn), REQ, export_waived=True)
    for row in (_request(export_waived=True), _request(status="export_ready", export_object_key="exports/z")):
        conn = ScriptedConn().on("accounting_delete_blockers('tenant'", books).on("FOR UPDATE", row)
        with codes(Conflict, "accounting_export_not_downloaded"):
            await offboarding.confirm_erase(tenant_ctx(conn), REQ, confirm_tenant_id=TENANT, dry_run=False)
        assert not conn.sql("INSERT INTO crm.job")
    downloaded = _request(
        status="export_ready",
        export_object_key="exports/z",
        export_downloaded_at=NOW,
        export_built_at=NOW,
        export_accounting_digest=DIGEST,
    )
    conn = (
        ScriptedConn()
        .on("accounting_delete_blockers('tenant'", books)
        .on("FOR UPDATE", downloaded)
        .on("accounting_digest()", DIGEST)
    )
    await offboarding.confirm_erase(tenant_ctx(conn), REQ, confirm_tenant_id=TENANT, dry_run=False)
    assert conn.sql("INSERT INTO crm.job")
    assert await offboarding.accounting_records(tenant_ctx(ScriptedConn())) == []
