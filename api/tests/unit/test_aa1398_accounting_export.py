"""AA-1398 review fixes, the Python side (no DB; the SQL of crm-100 runs in tests/integration):

- the period is the CRM setting ``crm.retention.accounting_years``: every answer that words it carries
  ``accounting_retention_years`` (trip view, GET /lifecycle for every role, the accounting 409s, the offboarding
  refusals) and the receipt records ``years`` with the notice code ``keep_accounting_export`` (no number in it);
- the offboarding erase needs an export built after the last accounting record (``accounting_export_stale``): the
  agency works on during the cool-off and may issue an invoice after the export was built;
- the AA-driven tenant erase (decision D2) does not wait for a download; it records in a second audit event whether the
  owner held a current export (``tenant_erasure_accounting``).
"""

from __future__ import annotations

from typing import Any

import pytest

from app import platform_settings as ps
from app.documents.store import MemoryDocumentStore
from app.errors import Conflict
from app.lifecycle import offboarding, tenant_erase, trash, window
from app.platform_settings.reader import _Row
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import TENANT, fake_tx, tenant_ctx
from tests.unit.test_lifecycle import ID, NOW, REQ, Keys, _request, _row, codes, lifecycle_ctx

BOOKS = ["has_money", "has_supplier_bill"]
DIGEST = "a" * 32  # crm.accounting_digest() when the export was taken
NOW_DIGEST = "b" * 32  # the digest after a record was written since


@pytest.fixture(autouse=True)
def _years() -> Any:
    """Each test reads the compiled default unless it approves a value (as test_aa1396_retention_growth.py)."""
    ps.invalidate()
    ps.READER._snapshot = {}
    yield
    ps.invalidate()
    ps.READER._snapshot = None


def approved(value: int) -> None:
    ps.READER._snapshot[(ps.ACCOUNTING_RETENTION_YEARS, None)] = _Row(value=value, version=2)  # type: ignore[index]


def test_the_period_is_a_maker_checker_setting_with_the_legal_floor() -> None:
    d = ps.definition(ps.ACCOUNTING_RETENTION_YEARS)
    assert (d.approval, d.impact, d.scope_kind, d.min_value) == ("maker_checker", "high", "platform", 10)
    assert window.accounting_years() == 10
    approved(12)
    assert window.accounting_years() == 12
    assert "10" not in offboarding.ACCOUNTING_NOTICE


@pytest.mark.asyncio
async def test_the_accounting_refusals_carry_the_years_of_the_setting() -> None:
    approved(12)
    conn = ScriptedConn().on("FROM crm.trip WHERE", _row()).on("trip_delete_blockers", ["has_money"])
    with codes(Conflict, "has_money") as err:
        await trash.move_to_trash(tenant_ctx(conn), "trip", ID)
    assert err.info.value.extra["accounting_retention_years"] == 12
    # A signature alone is not an accounting record: no period named.
    conn = ScriptedConn().on("FROM crm.trip WHERE", _row()).on("trip_delete_blockers", ["has_signature"])
    with codes(Conflict, "has_signature") as err:
        await trash.move_to_trash(tenant_ctx(conn), "trip", ID)
    assert "accounting_retention_years" not in err.info.value.extra
    ctx = tenant_ctx(ScriptedConn().on("accounting_delete_blockers('tenant'", BOOKS))
    with codes(Conflict, "accounting_export_required") as err:
        await offboarding.request(ctx, export_waived=True)
    assert err.info.value.extra == {"accounting_records": BOOKS, "accounting_retention_years": 12}


@pytest.mark.parametrize(
    ("row", "changed", "expected"),
    [
        ({}, False, "accounting_export_not_downloaded"),  # never downloaded
        ({"export_downloaded_at": NOW}, False, "accounting_export_stale"),  # built before crm-100: no digest
        ({"export_downloaded_at": NOW, "export_accounting_digest": DIGEST}, True, "accounting_export_stale"),
        ({"export_downloaded_at": NOW, "export_accounting_digest": DIGEST}, False, None),  # holds every record
    ],
)
@pytest.mark.asyncio
async def test_the_erase_needs_an_export_that_holds_every_record(
    row: dict[str, Any], changed: bool, expected: str | None
) -> None:
    """The export is current when the accounting digest is still the one the export job took before it read the
    tables (a digest, not a time: a record of a transaction older than the export changes it too)."""
    conn = (
        ScriptedConn()
        .on("accounting_delete_blockers('tenant'", BOOKS)
        .on("accounting_digest()", NOW_DIGEST if changed else DIGEST)
        .on("FOR UPDATE", _request(status="export_ready", export_object_key="exports/z", **row))
    )
    got = await offboarding.accounting_export_refusal(tenant_ctx(conn), _request(**row))
    assert (got[0] if got else None) == expected
    ctx = tenant_ctx(conn)
    if expected is None:
        await offboarding.confirm_erase(ctx, REQ, confirm_tenant_id=TENANT, dry_run=False)
        assert conn.sql("INSERT INTO crm.job")
        return
    with codes(Conflict, expected) as err:
        await offboarding.confirm_erase(ctx, REQ, confirm_tenant_id=TENANT, dry_run=False)
    assert err.info.value.extra == {"accounting_records": BOOKS, "accounting_retention_years": 10}
    assert (ctx.audit_events[-1].outcome, ctx.audit_events[-1].reason) == ("denied", expected)
    assert not conn.sql("INSERT INTO crm.job")


@pytest.mark.asyncio
async def test_no_accounting_record_needs_no_export() -> None:
    assert await offboarding.accounting_export_refusal(tenant_ctx(ScriptedConn()), _request()) is None


@pytest.mark.asyncio
async def test_the_export_job_takes_the_digest_before_it_reads_the_tables(monkeypatch: pytest.MonkeyPatch) -> None:
    """A record committed after the digest but before a table read is in the export and not in the digest (a false
    "stale", the safe side); the other order would miss a record. The digest is stored with the export."""
    order: list[str] = []
    conn = (
        ScriptedConn().on("FOR UPDATE", _request()).on("accounting_digest()", lambda: order.append("digest") or DIGEST)
    )

    class SealVault:
        def __init__(self, *_: Any) -> None:
            pass

        async def encrypt(self, *_: Any, **__: Any) -> bytes:
            return b"sealed-export"

    async def content(ctx: Any, vault: Any) -> bytes:
        order.append("tables")
        return b"{}\n"

    monkeypatch.setattr(offboarding, "lifecycle_tx", fake_tx(lifecycle_ctx(conn)))
    monkeypatch.setattr(offboarding, "Vault", SealVault)
    monkeypatch.setattr(offboarding, "build_export", content)
    handler = offboarding.build_handler(keys=Keys(), store=MemoryDocumentStore(), dry_run=False)  # type: ignore[arg-type]
    job = {"tenant_id": str(TENANT), "request_id": str(REQ), "mode": "export"}
    from app.jobs.queue import Job

    assert (await handler(object(), Job("j", "crm_offboard", job, 1, 3)))["status"] == "export_ready"  # type: ignore[arg-type]
    assert order == ["digest", "tables"]
    [done] = conn.sql("export_accounting_digest = $5")
    assert done[-1] == DIGEST


def test_the_export_records_its_build_time_and_digest() -> None:
    assert "export_built_at = now()" in offboarding.EXPORT_DONE_SQL
    assert "export_accounting_digest = $5" in offboarding.EXPORT_DONE_SQL


# ── the AA-driven erase after the exit window (decision D2) ──────────────────────────────────────────────────────────

ACTIVE = {"status": "plan_ended"}


@pytest.mark.parametrize(
    ("agency", "books", "downloaded", "changed", "expected"),
    [
        (None, BOOKS, None, False, None),  # no agency: only studio invitations
        ({"status": "offboarded"}, BOOKS, None, False, None),  # the owner's own erase took them
        (ACTIVE, [], None, False, None),  # no accounting record
        (ACTIVE, BOOKS, None, False, "accounting_records_not_exported"),
        (ACTIVE, BOOKS, {"export_accounting_digest": None}, False, "accounting_records_export_stale"),
        (ACTIVE, BOOKS, {"export_accounting_digest": DIGEST}, True, "accounting_records_export_stale"),
        (ACTIVE, BOOKS, {"export_accounting_digest": DIGEST}, False, "accounting_records_exported"),
    ],
)
@pytest.mark.asyncio
async def test_the_tenant_erase_says_whether_the_owner_held_the_records(
    agency: dict[str, Any] | None,
    books: list[str],
    downloaded: dict[str, Any] | None,
    changed: bool,
    expected: str | None,
) -> None:
    conn = (
        ScriptedConn()
        .on("accounting_delete_blockers('tenant'", books)
        .on("export_downloaded_at IS NOT NULL", downloaded)
        .on("accounting_digest()", NOW_DIGEST if changed else DIGEST)
    )
    ctx = lifecycle_ctx(conn) if agency is not None else None
    assert await tenant_erase.accounting_state(ctx, agency) == expected


@pytest.mark.parametrize(("status", "audited"), [("ok", True), ("refused", False)])
@pytest.mark.asyncio
async def test_the_tenant_erase_audits_the_accounting_records_it_takes(
    monkeypatch: pytest.MonkeyPatch, status: str, audited: bool
) -> None:
    async def dry_or_apply(*_args: Any) -> dict[str, Any]:
        return {"status": status, "error_code": None if status == "ok" else "plan_changed"}

    async def yes(*_args: Any) -> bool:
        return True

    async def nothing(*_args: Any) -> None:
        return None

    async def agency(_ctx: Any) -> dict[str, Any]:
        return ACTIVE

    async def state(_ctx: Any, _agency: Any) -> str:
        return "accounting_records_not_exported"

    handler = tenant_erase.TenantErase.__new__(tenant_erase.TenantErase)
    handler._environment, handler._apply_enabled, handler._store = "dev", "true", None  # type: ignore[attr-defined]
    handler._now = lambda: NOW  # type: ignore[attr-defined]
    monkeypatch.setattr(handler, "_dry_or_apply", dry_or_apply)
    monkeypatch.setattr(tenant_erase.saga_store, "claim", yes)
    monkeypatch.setattr(tenant_erase.saga_store, "insert_report", yes)
    monkeypatch.setattr(tenant_erase.erase, "delete_objects", nothing)
    monkeypatch.setattr(tenant_erase.rules, "guard", lambda *a, **k: None)
    monkeypatch.setattr(tenant_erase, "_agency", agency)
    monkeypatch.setattr(tenant_erase, "accounting_state", state)
    ctx = lifecycle_ctx(ScriptedConn())
    req = type("Req", (), {"request_id": REQ, "round": 1})()
    await handler._step(ctx.conn, ctx, req, "apply", lambda *a, **k: {})  # type: ignore[arg-type]
    events = [(e.action, e.reason) for e in ctx.audit_events]
    assert (("tenant_erasure_accounting", "accounting_records_not_exported") in events) is audited
