"""AA-1398 (crm-101) leaf modules: an accounting voucher among the documents is refused by both delete paths, and a
proposal body erased with its client opens as an empty text."""

from __future__ import annotations

import uuid

import pytest

from app.documents import service as documents
from app.errors import Conflict
from app.lifecycle import trash, vouchers
from app.proposals import body
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import FakeVault, enc, tenant_ctx
from tests.unit.test_lifecycle import ID, _row, codes

DOC = uuid.UUID("00000000-0000-4000-8000-0000000000d1")


@pytest.mark.asyncio
async def test_a_voucher_is_refused_with_the_years_and_another_document_is_not() -> None:
    ctx = tenant_ctx(ScriptedConn().on("document_is_accounting_voucher", True))
    with codes(Conflict, "accounting_voucher") as err:
        await vouchers.refuse_voucher(ctx, DOC)
    assert err.info.value.extra["alternative"] == "keep" and err.info.value.extra["accounting"] is True
    assert err.info.value.extra["accounting_retention_years"] >= 10
    assert (ctx.audit_events[-1].outcome, ctx.audit_events[-1].reason) == ("denied", "accounting_voucher")
    plain = tenant_ctx(ScriptedConn().on("document_is_accounting_voucher", False))
    await vouchers.refuse_voucher(plain, DOC)
    assert not plain.audit_events


@pytest.mark.asyncio
async def test_both_delete_paths_ask_the_voucher_rule() -> None:
    row = {"document_id": DOC, "trip_id": ID, "traveler_id": None, "kind": "invoice_pdf", "booking_line_id": None}
    conn = ScriptedConn().on("FROM crm.document WHERE document_id", row).on("document_is_accounting_voucher", True)
    with codes(Conflict, "accounting_voucher"):
        await documents.trash(tenant_ctx(conn), DOC)
    assert not conn.sql("SET deleted_at = now()")
    trash_conn = (
        ScriptedConn()
        .on("FROM crm.document WHERE", _row(owner_member_id=None))
        .on("document_is_accounting_voucher", True)
    )
    with codes(Conflict, "accounting_voucher"):
        await trash.move_to_trash(tenant_ctx(trash_conn), "document", DOC)
    assert not trash_conn.sql("SET deleted_at = now()")


@pytest.mark.asyncio
async def test_an_erased_proposal_body_opens_empty() -> None:
    vault = FakeVault()
    assert await body.open_body(vault, DOC, None) == ""  # type: ignore[arg-type]
    assert await body.open_body(vault, DOC, enc("proposal", "body_enc", "Day 1: river")) == "Day 1: river"  # type: ignore[arg-type]
