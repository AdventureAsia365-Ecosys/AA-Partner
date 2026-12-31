"""One trash for every user-deletable object (design v3 §3.5, R21, Fix B7; lane §3.3).

- **Delete** moves the row to the trash: ``deleted_at``, ``deleted_by`` = the member, ``purge_after`` = now + the
  agency's ``trash_days`` (default 30, AA-1268 crm-104). Lists already hide trashed rows. The daily ``crm_lifecycle``
  run purges rows whose window passed (``app.lifecycle.job``), through ``crm.erase_subject`` like an erasure.
- **Delete block** (trips): a trip with a succeeded payment, a paid / claimed invoice, a signed signature request, a
  claimed / received commission or an AA line held or confirmed is not deletable: 409 with the first blocker
  (``has_money`` > ``has_signature`` > ``has_commission`` > ``has_supplier_bill`` > ``has_aa_line``), every blocker,
  and ``alternative = cancel_trip`` (the UI turns Delete into Cancel trip, CRM-27). A trip whose AA lines are all
  released, expired, cancelled or declined is deletable. A client on a live trip is not deletable (409
  ``traveler_on_trip``, ``alternative = archive``).
- **Accounting records** (AA-1398, crm-100, Accounting Law 88/2015 Art. 13(4), 41(5)): never through the trash. A trip
  with any invoice that has a number (not a draft), any payment row, an executed refund, a cancellation charge with an
  amount, a live partner commission or a supplier bill line is blocked (``has_money`` / ``has_commission`` /
  ``has_supplier_bill``, ``crm.trip_delete_blockers``); a booking line with a supplier bill line or a claimed /
  received commission (``alternative = cancel_line``) and an agency supplier with a supplier bill (``alternative =
  keep``) likewise (``crm.accounting_delete_blockers``). ``accounting = true`` in the 409 says the reason is the
  accounting law (the web says so and names ``accounting_retention_years``, the setting
  ``crm.retention.accounting_years``).
- **Accounting vouchers** (AA-1398, crm-101): a document that backs an accounting record (an invoice PDF on a trip with
  a numbered invoice, a supplier confirmation on a billed line, :mod:`app.lifecycle.vouchers`) is not deletable: 409
  ``accounting_voucher``, ``alternative = keep``, ``accounting = true``.
- **A client** (AA-1398, crm-101): not deletable while ``crm.client_erase_blocking_trips`` names a trip (an open trip,
  or a closed trip that can still be deleted: 409 ``traveler_on_trip``, ``alternative = archive``). A closed trip that
  keeps a record (an accounting record, a signature, an AA booking) does not hold the client: the purge erases the
  client and the trip stays without them.
- **Legal hold** (every kind): an object whose erase the hold rule refuses (crm-010 header item 4;
  ``crm.legal_hold_blocks(kind, id)`` = "``crm.erase_subject`` would refuse with CRM10") is not moved to the trash:
  409 ``legal_hold``, a committed ``denied`` audit event. The pre-check and the purge use the same function, so the
  trash never holds something its purge could not erase (review S249).
- **An unmatched conversation** (AA-1336): only an e-mail conversation that belongs to nobody (no trip, client, supplier
  or sales partner). A linked one is part of that record: 409 ``conversation_linked``. SMS / WhatsApp: 409
  ``channel_not_supported``, because the sender's STOP (``opted_out_at``) lives only on that row and a purge would lose
  it. Unmatched mail keeps no attachment (``app.mail.ingest``), so the purge leaves no file behind.
- **Restore** inside the window by the owner or the member who deleted it. A trip with AA lines still open in the
  ledger (requested / held / confirmed) re-checks Booking first (:mod:`app.lifecycle.booking`): holds may have
  expired, and the lines come back with Booking's current status; Booking unreachable = 503, the trip stays in the
  trash.
- Who deletes (design §4.6): trip — owner, an agent their own (or an unassigned) trip; client — owner only (R8);
  task, document — owner or agent; note — owner or its author; AA-944: a planning booking line, an own supplier that
  no live line names, an unmatched conversation (AA-1336) — owner or agent. Assistants delete nothing. A refusal is a
  committed ``denied`` audit event, like every refused owner-only action (AA-940).
"""

from __future__ import annotations

import datetime as dt
import uuid
from dataclasses import dataclass
from typing import Any

from app import cancellation
from app.errors import Conflict, Forbidden, Invalid, NotFound
from app.lifecycle import booking, vouchers
from app.lifecycle.window import accounting_years, trash_days
from app.tenancy import LifecycleContext, TenantContext
from app.vault import Vault

BLOCKER_ORDER = ("has_money", "has_signature", "has_commission", "has_supplier_bill", "has_aa_line")
# AA-1398 (crm-100): the blockers that are accounting records (the law, not the agency, keeps them).
ACCOUNTING_BLOCKERS = frozenset({"has_money", "has_commission", "has_supplier_bill"})
# What the web offers instead of Delete, per kind (a supplier has no archive: it stays in the list).
ACCOUNTING_ALTERNATIVE = {"booking_line": "cancel_line", "agency_supplier": "keep"}
OPEN_AA_STATUSES = ("requested", "held", "confirmed")


@dataclass(frozen=True)
class Kind:
    table: str
    key: str
    roles: frozenset[str]


KINDS: dict[str, Kind] = {
    "trip": Kind("trip", "trip_id", frozenset({"owner", "agent"})),
    "traveler": Kind("traveler", "traveler_id", frozenset({"owner"})),
    "task": Kind("task", "task_id", frozenset({"owner", "agent"})),
    "note": Kind("note", "note_id", frozenset({"owner", "agent", "assistant"})),
    "document": Kind("document", "document_id", frozenset({"owner", "agent"})),
    # AA-944 (crm-014): a planning booking line and an own supplier (the ledger checks its rules first).
    "booking_line": Kind("booking_line", "booking_line_id", frozenset({"owner", "agent"})),
    "agency_supplier": Kind("agency_supplier", "agency_supplier_id", frozenset({"owner", "agent"})),
    "conversation": Kind("conversation", "conversation_id", frozenset({"owner", "agent"})),  # AA-1336
}

_ROW_EXTRA = {
    "trip": "owner_member_id, NULL::uuid AS trip_id",
    "traveler": "NULL::uuid AS owner_member_id, NULL::uuid AS trip_id",
    "task": "NULL::uuid AS owner_member_id, trip_id",
    "note": "NULL::uuid AS owner_member_id, trip_id",
    "document": "NULL::uuid AS owner_member_id, trip_id",
    "booking_line": "NULL::uuid AS owner_member_id, trip_id",
    "agency_supplier": "NULL::uuid AS owner_member_id, NULL::uuid AS trip_id",
    # AA-1336: trip_id stays NULL (a conversation with a trip never reaches the trash); ``linked`` and ``channel`` are
    # read under the same FOR UPDATE, so a link that is being made is seen; one that
    # comes after finds the row deleted (``conversations.link``), and the purge asks again.
    "conversation": "NULL::uuid AS owner_member_id, NULL::uuid AS trip_id, channel, "
    "num_nonnulls(trip_id, traveler_id, agency_supplier_id, sales_partner_id) > 0 AS linked",
}
ROW_SQL = {
    k: f"SELECT deleted_at, deleted_by, purge_after, created_by, {_ROW_EXTRA[k]} FROM crm.{v.table} "  # noqa: S608
    f"WHERE {v.key} = $1 FOR UPDATE"
    for k, v in KINDS.items()
}
TRASH_SQL = {
    k: f"UPDATE crm.{v.table} SET deleted_at = now(), deleted_by = $2, "  # noqa: S608 — fixed names
    f"purge_after = now() + make_interval(days => $3) WHERE {v.key} = $1 RETURNING purge_after"
    for k, v in KINDS.items()
}
RESTORE_SQL = {
    k: f"UPDATE crm.{v.table} SET deleted_at = NULL, deleted_by = NULL, purge_after = NULL "  # noqa: S608
    f"WHERE {v.key} = $1"
    for k, v in KINDS.items()
}
BLOCKERS_SQL = "SELECT crm.trip_delete_blockers($1)"
ACCOUNTING_SQL = "SELECT crm.accounting_delete_blockers($1, $2)"
HOLD_SQL = "SELECT crm.legal_hold_blocks($1, $2)"
# AA-1398 (crm-101): the trips that refuse the client's erase (the purge would refuse it with CRM12).
LIVE_TRIPS_SQL = "SELECT cardinality(crm.client_erase_blocking_trips($1))"
TRIP_TRASHED_SQL = "SELECT deleted_at IS NOT NULL FROM crm.trip WHERE trip_id = $1"
OPEN_LINES_SQL = """
SELECT commitment_id, source_ref, line_status FROM crm.trip_commitment
 WHERE trip_id = $1 AND kind = 'aa_line' AND line_status = ANY($2::text[]) AND deleted_at IS NULL
 ORDER BY source_ref
"""
SET_LINE_SQL = "UPDATE crm.trip_commitment SET line_status = $2, checked_at = now() WHERE commitment_id = $1"
CHECKED_SQL = "UPDATE crm.trip_commitment SET checked_at = now() WHERE commitment_id = $1"

# AA-1336: what a person deleted comes first, then what the daily run moved (``job:``), so a sweep never pushes an own
# deletion off the first page; ``total`` lets the web page through the rest.
LIST_SQL = """
SELECT x.*, count(*) OVER () AS total FROM (
SELECT 'trip' AS kind, trip_id AS id, title AS label, NULL::bytea AS label_enc, deleted_at, deleted_by, purge_after
  FROM crm.trip WHERE deleted_at IS NOT NULL AND ($1::text IS NULL OR deleted_by = $1)
UNION ALL
SELECT 'traveler', traveler_id, NULL, display_name_enc, deleted_at, deleted_by, purge_after
  FROM crm.traveler WHERE deleted_at IS NOT NULL AND ($1::text IS NULL OR deleted_by = $1)
UNION ALL
SELECT 'task', task_id, kind, NULL, deleted_at, deleted_by, purge_after
  FROM crm.task WHERE deleted_at IS NOT NULL AND ($1::text IS NULL OR deleted_by = $1)
UNION ALL
SELECT 'note', note_id, kind, NULL, deleted_at, deleted_by, purge_after
  FROM crm.note WHERE deleted_at IS NOT NULL AND ($1::text IS NULL OR deleted_by = $1)
UNION ALL
SELECT 'document', document_id, NULL, filename_enc, deleted_at, deleted_by, purge_after
  FROM crm.document WHERE deleted_at IS NOT NULL AND ($1::text IS NULL OR deleted_by = $1)
UNION ALL
SELECT 'booking_line', booking_line_id, title, NULL, deleted_at, deleted_by, purge_after
  FROM crm.booking_line WHERE deleted_at IS NOT NULL AND ($1::text IS NULL OR deleted_by = $1)
UNION ALL
SELECT 'agency_supplier', agency_supplier_id, name, NULL, deleted_at, deleted_by, purge_after
  FROM crm.agency_supplier WHERE deleted_at IS NOT NULL AND ($1::text IS NULL OR deleted_by = $1)
UNION ALL
SELECT 'conversation', conversation_id, channel, NULL, deleted_at, deleted_by, purge_after
  FROM crm.conversation WHERE deleted_at IS NOT NULL AND ($1::text IS NULL OR deleted_by = $1)
) x
ORDER BY coalesce(x.deleted_by LIKE 'job:%', false), x.deleted_at DESC, x.id
LIMIT $2 OFFSET $3
"""
MAX_LIST = 200  # one page; ``offset`` reaches the rest


def _kind(kind: str) -> Kind:
    try:
        return KINDS[kind]
    except KeyError:
        raise Invalid("invalid_kind", ", ".join(KINDS)) from None


def _me(ctx: TenantContext) -> str:
    return f"member:{ctx.member_id}"


def _refuse(ctx: TenantContext, action: str, kind: str, object_id: uuid.UUID, reason: str, message: str) -> None:
    ctx.audit(action, "denied", kind, str(object_id), reason=reason)
    raise Forbidden(reason, message)


async def _row(ctx: TenantContext, kind: str, object_id: uuid.UUID) -> Any:
    row = await ctx.conn.fetchrow(ROW_SQL[kind], object_id)
    if row is None:
        raise NotFound(f"{kind}_not_found")
    return row


def _ordered(codes: list[str]) -> list[str]:
    return sorted(codes, key=lambda c: BLOCKER_ORDER.index(c) if c in BLOCKER_ORDER else len(BLOCKER_ORDER))


async def blockers(ctx: TenantContext | LifecycleContext, trip_id: uuid.UUID) -> list[str]:
    return _ordered(list(await ctx.conn.fetchval(BLOCKERS_SQL, trip_id) or []))


async def accounting_blockers(ctx: TenantContext | LifecycleContext, kind: str, object_id: uuid.UUID) -> list[str]:
    """AA-1398 (crm-100): why erasing this trip / booking line / agency supplier would take an accounting record."""
    return _ordered(list(await ctx.conn.fetchval(ACCOUNTING_SQL, kind, object_id) or []))


def is_accounting(codes: list[str]) -> bool:
    return any(c in ACCOUNTING_BLOCKERS for c in codes)


async def _refuse_blocked(ctx: TenantContext, kind: str, object_id: uuid.UUID) -> None:
    """The delete block: a trip (crm-010 ledger + AA-1398 accounting records), a booking line or an agency supplier
    with an accounting record (crm-100) -> 409 with the first code, every code, the alternative, a denied event."""
    if kind == "trip":
        codes = await blockers(ctx, object_id)
        message = "this trip has an invoice, a payment, a signature, a commission, a supplier bill or an AA booking"
        alternative = "cancel_trip"
    elif kind in ACCOUNTING_ALTERNATIVE:
        codes = await accounting_blockers(ctx, kind, object_id)
        message = "accounting records (a supplier bill or a commission) are kept, so this cannot be deleted"
        alternative = ACCOUNTING_ALTERNATIVE[kind]
    else:
        return
    if codes:
        ctx.audit("delete", "denied", kind, str(object_id), reason=codes[0])
        accounting = is_accounting(codes)
        extra = {"accounting_retention_years": accounting_years()} if accounting else {}
        raise Conflict(codes[0], message, blockers=codes, alternative=alternative, accounting=accounting, **extra)


def _refuse_conversation(ctx: TenantContext, object_id: uuid.UUID, row: Any) -> None:
    """AA-1336: only an e-mail conversation that belongs to nobody goes to the trash."""
    if row["linked"]:
        ctx.audit("delete", "denied", "conversation", str(object_id), reason="conversation_linked")
        raise Conflict("conversation_linked", "this conversation belongs to a client, a trip or a partner")
    if row["channel"] != "email":
        ctx.audit("delete", "denied", "conversation", str(object_id), reason="channel_not_supported")
        raise Conflict("channel_not_supported", "only e-mail conversations can be deleted")


async def move_to_trash(ctx: TenantContext, kind: str, object_id: uuid.UUID) -> dict[str, Any]:
    spec = _kind(kind)
    if ctx.member_role not in spec.roles:
        _refuse(
            ctx,
            "delete",
            kind,
            object_id,
            "owner_only" if spec.roles == {"owner"} else "not_allowed_for_role",
            "your role cannot delete this",
        )
    row = await _row(ctx, kind, object_id)
    if row["deleted_at"] is not None:
        raise NotFound(f"{kind}_not_found")
    if kind == "trip" and ctx.member_role == "agent" and row["owner_member_id"] not in (None, ctx.member_id):
        _refuse(ctx, "delete", kind, object_id, "not_your_trip", "agents delete their own trips")
    if kind == "note" and ctx.member_role != "owner" and row["created_by"] != _me(ctx):
        _refuse(ctx, "delete", kind, object_id, "not_your_note", "a note is deleted by its author or the owner")
    if kind == "conversation":
        _refuse_conversation(ctx, object_id, row)
    if await ctx.conn.fetchval(HOLD_SQL, kind, object_id):
        ctx.audit("delete", "denied", kind, str(object_id), reason="legal_hold")
        raise Conflict("legal_hold", "an active legal hold reaches this, so it cannot be deleted until it is released")
    if kind == "trip" and await cancellation.is_pending(ctx, object_id):
        # S262 round 3 (C12 §2.7): AA has not confirmed the cancel yet; the trip stays until it does.
        ctx.audit("delete", "denied", "trip", str(object_id), reason="cancellation_pending")
        raise Conflict("cancellation_pending", "this trip is being cancelled; wait until AA confirms")
    await _refuse_blocked(ctx, kind, object_id)
    if kind == "document":
        await vouchers.refuse_voucher(ctx, object_id)  # AA-1398 (crm-101): an accounting voucher stays
    if kind == "traveler" and await ctx.conn.fetchval(LIVE_TRIPS_SQL, object_id):
        raise Conflict(
            "traveler_on_trip", "the client is on an open trip, or on a closed trip that can be deleted",
            alternative="archive",
        )  # fmt: skip
    purge_after = await ctx.conn.fetchval(TRASH_SQL[kind], object_id, _me(ctx), await trash_days(ctx))
    ctx.audit("delete", "allowed", kind, str(object_id), reason="to_trash")
    return {"kind": kind, "id": str(object_id), "purge_after": purge_after.isoformat()}


async def restore(
    ctx: TenantContext, kind: str, object_id: uuid.UUID, checker: booking.BookingLineChecker | None
) -> dict[str, Any]:
    spec = _kind(kind)
    row = await _row(ctx, kind, object_id)
    if row["deleted_at"] is None:
        raise NotFound("not_in_trash")
    if ctx.member_role != "owner" and (row["deleted_by"] != _me(ctx) or ctx.member_role not in spec.roles):
        _refuse(ctx, "restore", kind, object_id, "owner_only", "the owner or whoever deleted it restores it")
    if row["purge_after"] <= dt.datetime.now(dt.UTC):
        raise Conflict("trash_window_passed", "this item is waiting to be purged")
    if row["trip_id"] is not None and await ctx.conn.fetchval(TRIP_TRASHED_SQL, row["trip_id"]):
        raise Conflict("parent_in_trash", "restore the trip first")
    rechecked: dict[str, int] = {}
    if kind == "trip":
        rechecked = await recheck_booking(ctx, object_id, checker)
    await ctx.conn.execute(RESTORE_SQL[kind], object_id)
    ctx.audit("restore", "allowed", kind, str(object_id), reason="booking_rechecked" if rechecked else None)
    return {"kind": kind, "id": str(object_id), "restored": True, "aa_lines": rechecked}


async def recheck_booking(
    ctx: TenantContext, trip_id: uuid.UUID, checker: booking.BookingLineChecker | None
) -> dict[str, int]:
    """Card E "restore re-checks Booking": every AA line the ledger still shows open gets Booking's current status."""
    lines = await ctx.conn.fetch(OPEN_LINES_SQL, trip_id, list(OPEN_AA_STATUSES))
    if not lines:
        return {}
    if checker is None:
        raise booking.BookingUnavailable("booking_not_configured")
    current = await checker.line_statuses(ctx.tenant_id, [r["source_ref"] for r in lines])
    changed = 0
    for r in lines:
        status = current.get(r["source_ref"])
        if status is None:
            raise booking.BookingUnavailable("booking_line_unknown")
        if status not in booking.LINE_STATUSES:
            raise booking.BookingUnavailable("booking_status_unknown")
        if status != r["line_status"]:
            await ctx.conn.execute(SET_LINE_SQL, r["commitment_id"], status)
            changed += 1
        else:
            await ctx.conn.execute(CHECKED_SQL, r["commitment_id"])
    return {"checked_count": len(lines), "changed_count": changed}


async def list_trash(ctx: TenantContext, vault: Vault, offset: int = 0) -> dict[str, Any]:
    """The trash: the owner sees every item, other roles what they deleted. Names of clients and file names are
    decrypted for display, one ``list_view`` event naming them (design §4.4). One page of ``MAX_LIST`` from ``offset``;
    an offset past the end (its last item was restored or purged) answers the first page, and ``offset`` says so."""
    mine = None if ctx.member_role == "owner" else _me(ctx)
    rows = await ctx.conn.fetch(LIST_SQL, mine, MAX_LIST, offset)
    if not rows and offset:
        offset = 0
        rows = await ctx.conn.fetch(LIST_SQL, mine, MAX_LIST, offset)
    items: list[dict[str, Any]] = []
    shown: list[str] = []
    for r in rows:
        label = r["label"]
        if r["label_enc"] is not None:
            table, column = (
                ("traveler", "display_name_enc") if r["kind"] == "traveler" else ("document", "filename_enc")
            )
            label = await vault.decrypt(table, column, r["id"], r["label_enc"])
            shown.append(str(r["id"]))
        items.append(
            {
                "kind": r["kind"],
                "id": str(r["id"]),
                "label": label,
                "deleted_at": r["deleted_at"].isoformat(),
                "deleted_by": r["deleted_by"],
                "purge_after": r["purge_after"].isoformat(),
            }
        )
    if shown:
        ctx.audit(
            "list_view",
            "allowed",
            "trash",
            None,
            fields=("display_name", "document_filename"),
            reason="trash_list",
            object_ids=tuple(shown),
        )
    return {
        "items": items,
        "total": rows[0]["total"] if rows else 0,
        "offset": offset,
        "limit": MAX_LIST,
        "trash_days": await trash_days(ctx),
    }
