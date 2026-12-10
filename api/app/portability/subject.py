"""One client's erasure on behalf of the agency (AA-967, design §4.10: "the owner confirms -> DRY RUN counts -> run ->
verify"; Fix B16; DM-7 exceptions).

``POST /crm/v1/travelers/{id}/erasure`` (owner, :mod:`app.routers.lifecycle`) calls :func:`erase_client`:

- **Dry run** (default): the counts ``crm.erase_subject`` would delete, what it would keep (the signed evidence inside
  the claim period, crm-025: ``terms_acceptance_kept`` / ``signature_event_kept``), the exceptions the receipt will
  name, and the exports it would withdraw. The holds (CRM10), the delete block, a client on a live trip (CRM12) refuse
  here already.
- **Logged request** (``data_request_id``): locked and checked before anything else (open, kind ``erasure``, about this
  client or no client yet; 409 ``data_request_closed`` / ``data_request_not_erasure`` / ``data_request_other_client``).
- **Run** (``dry_run`` false, deletion switched on): the exports that may hold the client's data are withdrawn
  (:func:`app.portability.exports.withdraw`), the erase runs (trash skipped), then the **verification**: the same erase
  as a dry run must find no such client any more (``subject_not_found``). The receipt (``crm.erasure_request``, status
  ``erased``, ``verified_at``) lists the counts, the kept rows and the exceptions (``signed_agreements_claim_period``
  when evidence was kept, ``accounting_records`` when invoices or payments of the client's trips stay with their trip),
  ``backup_purge_by`` (30 days) and the copies outside AA. A logged data request (``data_request_id``) is closed
  ``done`` / ``fulfilled`` with the receipt. The bucket objects (the withdrawn exports, the client's documents) are
  deleted last, after every step that can refuse (AA-967 review), so a refused run deletes no file.

AA-1398 (crm-101): a closed trip that keeps a record (``crm.client_erase_kept_trips``: an accounting record of
crm-100, a signature, an AA booking) no longer refuses the erase. It stays without the client, and the erase removes the
content that names them (all its trip-level content when they travelled alone; the party documents, the manifest, AI
drafts and voucher details when others remain). The receipt says so honestly: ``kept_trips`` lists each kept trip with
its delete-block codes and whether it is shared; the exceptions are ``closed_trip_kept`` (always with a kept trip),
``accounting_records`` (a kept trip whose crm-100 accounting block is not empty: numbered invoices with their bill-to
name, payments, executed refunds, cancellation charges with an amount, commissions, supplier bills, the invoice PDFs
and billed supplier confirmations, and the free text kept with them), ``shared_trip_content`` (a shared trip keeps
every trip-level item but the party documents, the manifest, AI drafts and voucher details: ``shared_content_kept``
names each kind, the title, notes, tasks, messages, other documents such as tickets or visa letters, proposal text and
day notes, the trip's forms, call slots, dispatch rows and workflow runs). The live erase seals the bill-to name of
the kept trips' numbered invoices on the invoice when it is not yet (:func:`app.invoices.bill_to.seal_for_client_erase`,
inside :func:`app.lifecycle.erase.erase`, so the trash purge of a client seals too).
"""

from __future__ import annotations

import datetime as dt
import json
import uuid
from typing import Any

from app.documents.store import DocumentStore
from app.errors import Conflict, Forbidden, NotFound, Unavailable
from app.lifecycle import erase
from app.lifecycle.rules import BACKUP_PURGE_DAYS
from app.lifecycle.window import accounting_years
from app.portability import exports, requests
from app.tenancy import TenantContext
from app.vault import Vault

COPIES_OUTSIDE = ("agency_mailboxes_and_messaging_accounts", "supplier_manifests_already_sent", "agency_downloads")
KEPT_SUFFIX = "_kept"
# crm-101: the counts about what stays (not deleted rows, not signed evidence): kept_trips, kept_trips_shared,
# kept_vouchers.
RETAINED_PREFIX = "kept_"
KEPT_TRIPS_SQL = "SELECT trip_id, shared, codes FROM crm.client_erase_kept_trips($1)"
ACCOUNTING_SQL = "SELECT crm.accounting_delete_blockers('trip', $1)"
# The free text that stays with the kept accounting records (named on the receipt, not rewritten: an issued invoice is
# sealed, and these explain the money movement the voucher records).
ACCOUNTING_TEXT_KEPT = (
    "invoice.bill_to_name",
    "invoice.memo",
    "invoice_line.description",
    "refund_request.reason",
    "refund_request.decision_note",
    "cancellation_charge.reason",
    "commission.note",
)
# AA-1398 (crm-101, review fix): on a kept trip SHARED with other travellers only what is rendered from the party list
# goes (the proposal, confirmation and voucher PDFs, the supplier manifest, AI drafts, voucher details); every other
# trip-level item stays with the other travellers and may mention the erased client. The receipt names each kind, so
# the owner knows what to review (on a trip the client travelled alone, these go too).
SHARED_CONTENT_KEPT = (
    "trip.title",
    "note",
    "task",
    "conversation",
    "message",
    "document",
    "proposal.body",
    "proposal_day.notes",
    "form_submission",
    "meeting_slot",
    "dispatch_queue",
    "workflow_run",
)
RECEIPT_SQL = """
INSERT INTO crm.erasure_request (scope, subject_id, status, confirmed_by, dry_run_counts, executed_at, backup_purge_by,
                                 receipt, verified_at)
VALUES ('traveler', $1, 'erased', $2, $3::jsonb, now(), $4, $5::jsonb, now())
RETURNING request_id
"""


def split(counts: dict[str, int]) -> tuple[dict[str, int], dict[str, int]]:
    """(deleted counts, kept evidence counts) of an erase result (crm-025 reports kept evidence as ``<table>_kept``;
    crm-101's ``kept_*`` counts of what stays are neither: :func:`retained`)."""
    kept = {k[: -len(KEPT_SUFFIX)]: v for k, v in counts.items() if k.endswith(KEPT_SUFFIX)}
    deleted = {k: v for k, v in counts.items() if not k.endswith(KEPT_SUFFIX) and not k.startswith(RETAINED_PREFIX)}
    return deleted, kept


def retained(counts: dict[str, int]) -> dict[str, int]:
    """crm-101: what stays with the kept closed trips (``kept_trips``, ``kept_trips_shared``, ``kept_vouchers``)."""
    return {k[len(RETAINED_PREFIX) :]: v for k, v in counts.items() if k.startswith(RETAINED_PREFIX)}


def shared_content_kept(trips: list[dict[str, Any]]) -> list[str]:
    """The trip-level content that stays on a shared kept trip (:data:`SHARED_CONTENT_KEPT`), empty without one."""
    return list(SHARED_CONTENT_KEPT) if any(t["shared"] for t in trips) else []


async def kept_trips(ctx: TenantContext, traveler_id: uuid.UUID) -> list[dict[str, Any]]:
    """The closed trips that stay when this client is erased (read before the erase: the client's trip rows go), with
    their delete-block codes, whether another traveller remains, and the accounting part of the block (crm-100)."""
    out = []
    for r in await ctx.conn.fetch(KEPT_TRIPS_SQL, traveler_id):
        accounting = sorted(await ctx.conn.fetchval(ACCOUNTING_SQL, r["trip_id"]) or [])
        out.append(
            {"trip_id": r["trip_id"], "shared": bool(r["shared"]), "codes": list(r["codes"]), "accounting": accounting}
        )
    return out


def exceptions(kept: dict[str, int], trips: list[dict[str, Any]]) -> list[str]:
    out = []
    if any(v > 0 for v in kept.values()):
        out.append("signed_agreements_claim_period")
    if trips:
        out.append("closed_trip_kept")
    if any(t["accounting"] for t in trips):
        out.append("accounting_records")
    if any(t["shared"] for t in trips):
        out.append("shared_trip_content")
    return out


def trips_view(trips: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [{"trip_id": str(t["trip_id"]), "shared": t["shared"], "codes": t["codes"]} for t in trips]


def accounting_view(trips: list[dict[str, Any]], counts: dict[str, int]) -> dict[str, Any] | None:
    """The accounting exception as the receipt names it (crm-100 definition), or None without an accounting record."""
    codes = sorted({c for t in trips for c in t["accounting"]})
    if not codes:
        return None
    return {
        "codes": codes,
        "trips": sum(1 for t in trips if t["accounting"]),
        "vouchers_kept": retained(counts).get("vouchers", 0),
        "text_kept": list(ACCOUNTING_TEXT_KEPT),
        "years": accounting_years(),
    }


async def erase_client(
    ctx: TenantContext,
    vault: Vault,
    store: DocumentStore | None,
    traveler_id: uuid.UUID,
    *,
    dry_run: bool,
    deletion_dry_run: bool,
    data_request_id: uuid.UUID | None = None,
) -> dict[str, Any]:
    if ctx.member_role != "owner":
        ctx.audit("erasure", "denied", "traveler", str(traveler_id), reason="owner_only")
        raise Forbidden("owner_only", "only the agency owner erases a client")
    if data_request_id is not None:
        # Locked and checked first (open, an erasure, this client): close_erased at the end cannot refuse any more.
        await requests.for_erasure(ctx, data_request_id, traveler_id)
    counts = await erase.erase(ctx, "traveler", traveler_id, dry_run=True, vault=vault)
    trips = await kept_trips(ctx, traveler_id)
    deleted, kept = split(counts)
    preview = {
        "traveler_id": str(traveler_id),
        "counts": counts,
        "kept": kept,
        "kept_trips": trips_view(trips),
        "accounting": accounting_view(trips, counts),
        "shared_content_kept": shared_content_kept(trips),
        "exceptions": exceptions(kept, trips),
        "exports_withdrawn": await exports.withdraw(ctx, store, traveler_id, dry_run=True),
    }
    if dry_run:
        return {**preview, "dry_run": True}
    if deletion_dry_run:
        raise Conflict(
            "deletion_dry_run", "deletion is switched off on this environment (LIFECYCLE_DRY_RUN)", counts=counts
        )
    # Bucket objects (the withdrawn exports, the client's documents) are only collected here and deleted last, after
    # the verify, the receipt and the request close: a refusal on the way rolls the rows back with every file intact.
    objects: list[str] = []
    withdrawn = await exports.withdraw(ctx, store, traveler_id, dry_run=False, pending=objects)
    counts = await erase.erase(ctx, "traveler", traveler_id, dry_run=False, vault=vault, store=store, pending=objects)
    deleted, kept = split(counts)
    # Verify: the same erase finds no such client any more (rows, F2 pointer and profile gone in this transaction).
    try:
        await erase.erase(ctx, "traveler", traveler_id, dry_run=True, vault=vault)
    except NotFound:
        gone = True
    else:
        gone = False
    if not gone:
        raise Unavailable("verify_failed", "the client is still found after the erase")
    purge_by = (dt.datetime.now(dt.UTC) + dt.timedelta(days=BACKUP_PURGE_DAYS)).date()
    receipt = {
        "format": 2,
        "counts": deleted,
        "kept": kept,
        "kept_trips": trips_view(trips),
        "accounting": accounting_view(trips, counts),
        "shared_content_kept": shared_content_kept(trips),
        "exceptions": exceptions(kept, trips),
        "exports_withdrawn": withdrawn,
        "backup_purge_by": purge_by.isoformat(),
        "copies_outside_aa": list(COPIES_OUTSIDE),
        "verify": {"subject_gone": True},
    }
    request_id = await ctx.conn.fetchval(
        RECEIPT_SQL,
        traveler_id,
        f"member:{ctx.member_id}",
        json.dumps({"counts": counts}),
        purge_by,
        json.dumps(receipt),
    )
    ctx.audit("erasure", "allowed", "traveler", str(traveler_id), reason="bypass_trash")
    if data_request_id is not None:
        await requests.close_erased(ctx, data_request_id, request_id)
    # Last, before the commit: a bucket error raises, the rows roll back and the owner runs it again (a missing object
    # counts as deleted).
    await erase.delete_objects(store, objects)
    return {
        **preview,
        "dry_run": False,
        "counts": counts,
        "kept": kept,
        "exports_withdrawn": withdrawn,
        "request_id": str(request_id),
        "backup_purge_by": purge_by.isoformat(),
        "receipt": receipt,
    }
