"""Text proposals, the payment schedule and manual payments, the agency side (card CRM-18, AA-946; design v3 M4 base,
M7 manual, F6; A-05 / A-10 thin). Routes in :mod:`app.routers.proposals`; the client's page in
:mod:`app.proposals.public`.

- **Draft** (``PROPOSAL_DRAFT``, every role): a new version per trip (text under the vault DEK, currency, sell total,
  deposit, balance date, optional booking terms version). Only a draft is edited. A trip that already has an accepted
  proposal takes no new version (409 ``proposal_already_accepted``).
- **Send** (``PROPOSAL_PUBLISH``, owner / agent): the trip must be at Proposal (409 ``trip_not_in_proposal``); the
  terms version must be published; ``price_hash`` is fixed; an earlier sent version is superseded (its link revoked);
  a signed link (purpose ``proposal``, 14 days) for the lead goes through the dispatcher and its path is returned once
  ("Copy link"). **Withdraw** a draft or a sent version (AA-1383: then its Booking hold is released).
- **Mark paid** (``PAYMENT_MARK_RECEIVED``, owner / agent): one ``crm.payment`` row, the schedule row paid, a
  ``trip_commitment`` (kind ``payment``, succeeded: the delete block). A paid deposit of the accepted proposal moves a
  trip at Proposal to Booked (reason ``deposit_paid``) and invites every traveller to the portal (F6.6).
- **Void** a due instalment or balance row (owner / agent; AA-1067: instalments as balances). A deposit row is never
  void (409 ``deposit_not_voidable``; crm-016 ``payment_schedule_deposit_void_chk``): a deposit taken outside the CRM
  is marked paid with its method (cash / other), so the accepted proposal always keeps its way to Booked and to the
  portal (review S251).

Every function takes the open context and never opens one. Amounts are the client's sell amounts only (no net, cost
or margin key: nothing for the margin serializer to strip).
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import secrets
import uuid
from decimal import Decimal
from typing import Any

import asyncpg

from app import cancellation, stages
from app.cancel_policy import service as cancel_policy
from app.catalog import currencies
from app.dispatch import queue as dispatch
from app.errors import Conflict, Invalid, NotFound
from app.esign import terms as esign_terms
from app.portal import access, progress
from app.proposals import holds
from app.tenancy import AnyContext, TenantContext
from app.vault import Vault

LINK_PURPOSE = "proposal"
LINK_DAYS = 14
MAX_BODY = 20_000
MAX_VERSIONS = 999
DRAFTABLE_STAGES = ("inquiry", "qualifying", "proposal")
METHODS = ("bank_transfer", "cash", "card_offline", "other")
SEALED_SQLSTATE = "CRM31"

TRIP_SQL = """
SELECT trip_id, stage, owner_member_id FROM crm.trip WHERE trip_id = $1 AND deleted_at IS NULL FOR UPDATE
"""
LIST_SQL = """
SELECT proposal_id, version, status, kind, body_enc, currency, total_amount, deposit_amount, balance_due_on,
       terms_doc_id, price_hash, sent_at, accepted_at, published_at, created_at, updated_at, view_count,
       first_viewed_at, last_viewed_at, hold_expires_at, hold_count, accepted_total_amount, accepted_deposit_amount,
       hold_final_status FROM crm.proposal WHERE trip_id = $1 AND deleted_at IS NULL
 ORDER BY version DESC
 LIMIT 50
"""
ONE_SQL = """
SELECT p.proposal_id, p.trip_id, p.version, p.status, p.kind, p.body_enc, p.currency, p.total_amount,
       p.deposit_amount, p.balance_due_on, p.terms_doc_id, p.price_hash, p.link_id, p.published_at, t.stage,
       t.owner_member_id, p.cancellation_policy_id
  FROM crm.proposal p JOIN crm.trip t ON t.trip_id = p.trip_id AND t.deleted_at IS NULL
 WHERE p.proposal_id = $1 AND p.deleted_at IS NULL
   FOR UPDATE OF p
"""
ACCEPTED_EXISTS_SQL = """
SELECT EXISTS (SELECT 1 FROM crm.proposal WHERE trip_id = $1 AND status = 'accepted' AND deleted_at IS NULL)
"""
NEXT_VERSION_SQL = "SELECT coalesce(max(version), 0) + 1 FROM crm.proposal WHERE trip_id = $1"
INSERT_SQL = """
INSERT INTO crm.proposal (proposal_id, trip_id, version, body_enc, currency, total_amount, deposit_amount,
                          balance_due_on, terms_doc_id)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
"""
UPDATE_SQL = """
UPDATE crm.proposal SET body_enc = $2, currency = $3, total_amount = $4, deposit_amount = $5, balance_due_on = $6,
       terms_doc_id = $7
 WHERE proposal_id = $1
"""
TERMS_SQL = """
SELECT doc_id, status, version_label, body_sha256 FROM crm.agreement_doc
 WHERE doc_id = $1 AND kind = 'booking_terms' AND deleted_at IS NULL
"""
OPEN_SENT_SQL = """
SELECT proposal_id, link_id FROM crm.proposal WHERE trip_id = $1 AND status = 'sent' AND deleted_at IS NULL FOR UPDATE
"""
SUPERSEDE_SQL = "UPDATE crm.proposal SET status = 'superseded' WHERE proposal_id = $1"
REVOKE_LINK_SQL = """
UPDATE crm.client_link SET status = 'revoked', revoked_at = now()
 WHERE link_id = $1 AND status IN ('sent', 'opened', 'submitted')
"""
INSERT_LINK_SQL = """
INSERT INTO crm.client_link (link_id, trip_id, traveler_id, purpose, token_hash, expires_at, reissued_from)
VALUES ($1, $2, $3, $4, $5, now() + make_interval(days => $6), $7)
RETURNING expires_at
"""
LINK_DISPATCH_SQL = "UPDATE crm.client_link SET dispatch_id = $2 WHERE link_id = $1"
SEND_SQL = """
UPDATE crm.proposal SET status = 'sent', price_hash = $2, sent_at = now(), link_id = $3 WHERE proposal_id = $1
RETURNING sent_at
"""
# AA-950 (CRM-21b)
REUSE_MIN_DAYS = 3
RELEASE_KEY = "release_hold_id"  # AA-1383: internal, the router pops it and releases the hold after the commit
LINK_SQL = "SELECT link_id, traveler_id, status, expires_at FROM crm.client_link WHERE link_id = $1"
SEND_BUILDER_SQL = """
UPDATE crm.proposal SET status = 'sent', sent_at = now(), link_id = $2 WHERE proposal_id = $1 RETURNING sent_at
"""
MOVE_LINK_SQL = "UPDATE crm.proposal SET link_id = $3 WHERE trip_id = $1 AND link_id = $2"
ACTIVITY_SQL = """
SELECT proposal_id, version, status, kind, currency, total_amount, deposit_pct, balance_due_on, view_count,
       first_viewed_at, last_viewed_at, nudged_at, hold_id, hold_expires_at, hold_selection_sha256, hold_count,
       recheck_day, recheck_count_day
  FROM crm.proposal WHERE proposal_id = $1 AND deleted_at IS NULL
"""
LEAD_SQL = "SELECT traveler_id FROM crm.trip_traveler WHERE trip_id = $1 AND role = 'lead' AND deleted_at IS NULL"
# AA-1067 (crm-050): the rows with their live status (partial / overdue derived from the payments and the agency's day).
SCHEDULE_SQL = """
SELECT schedule_id, proposal_id, kind, seq, percent, amount, currency, due_on, status, paid_at, paid_amount,
       open_amount, live_status, days_overdue
  FROM crm.v_schedule_status
 WHERE trip_id = $1
 ORDER BY due_on, array_position(ARRAY['deposit', 'instalment', 'balance'], kind), seq
"""
# AA-952 slice 3: money in only (refund entries live on their invoice); an invoice payment may have no schedule row.
PAYMENTS_SQL = """
SELECT payment_id, schedule_id, invoice_id, amount, currency, method, received_on, created_at FROM crm.payment
 WHERE trip_id = $1 AND entry_kind = 'payment' ORDER BY received_on, created_at
"""
SCHEDULE_ONE_SQL = """
SELECT s.schedule_id, s.trip_id, s.proposal_id, s.kind, s.amount, s.currency, s.status, p.status AS proposal_status,
       t.stage
  FROM crm.payment_schedule s
  JOIN crm.proposal p ON p.proposal_id = s.proposal_id
  JOIN crm.trip t ON t.trip_id = s.trip_id AND t.deleted_at IS NULL
 WHERE s.schedule_id = $1 AND s.deleted_at IS NULL
   FOR UPDATE OF s
"""
PAY_SQL = "UPDATE crm.payment_schedule SET status = 'paid', paid_at = now() WHERE schedule_id = $1"
ISSUED_INVOICE_SQL = """
SELECT invoice_id FROM crm.invoice
 WHERE schedule_id = $1 AND status IN ('open', 'payment_claimed', 'expired') AND deleted_at IS NULL
"""
VOID_SQL = "UPDATE crm.payment_schedule SET status = 'void' WHERE schedule_id = $1"
# AA-952 slice 3: the invoices that bill a schedule row (locked: the invoice rows before the schedule row, the order
# app.invoices.service.issue and app.payments.service.record_payment take them in).
LIVE_INVOICES_SQL = """
SELECT invoice_id, status FROM crm.invoice
 WHERE schedule_id = $1 AND status <> 'void' AND deleted_at IS NULL
 ORDER BY invoice_id
   FOR UPDATE
"""
VOID_DRAFT_INVOICE_SQL = """
UPDATE crm.invoice SET status = 'void', voided_at = now(), voided_by = $2, void_reason = $3
 WHERE invoice_id = $1 AND status = 'draft'
"""
DRAFT_VOID_REASON = "The schedule row it billed was voided"
INSERT_PAYMENT_SQL = """
INSERT INTO crm.payment (payment_id, trip_id, schedule_id, amount, currency, method, received_on)
VALUES ($1, $2, $3, $4, $5, $6, $7)
"""
COMMITMENT_SQL = """
INSERT INTO crm.trip_commitment (trip_id, kind, line_status, source_ref) VALUES ($1, 'payment', 'succeeded', $2)
ON CONFLICT (tenant_id, kind, source_ref) DO UPDATE SET line_status = EXCLUDED.line_status
"""
CLOSE_TASK_SQL = """
UPDATE crm.task SET status = 'done', done_at = now(), done_by = $3
 WHERE trip_id = $1 AND kind = $2 AND status = 'open' AND deleted_at IS NULL
"""
TODAY_SQL = """
SELECT (now() AT TIME ZONE coalesce((SELECT timezone FROM crm.tenant_settings LIMIT 1), 'Asia/Ho_Chi_Minh'))::date
"""


def _iso(value: Any) -> str | None:
    return value.isoformat() if value is not None else None


def _money(value: Any) -> str:
    return str(Decimal(value).quantize(Decimal("0.01")))


def price_hash(
    *,
    proposal_id: uuid.UUID,
    version: int,
    currency: str,
    total: Any,
    deposit: Any,
    balance_due_on: dt.date | None,
    body: str,
    terms_doc_id: uuid.UUID | None,
    terms_sha256: bytes | None,
    cancellation_policy_id: uuid.UUID | None = None,
) -> bytes:
    """SHA-256 of the canonical record the client sees (design M3 ``price_hash``; acceptance sends it back). AA-1067:
    the cancellation policy version only when the version has one (an older version's hash is unchanged)."""
    record = {
        "proposal_id": str(proposal_id),
        "version": version,
        "currency": currency,
        "total": _money(total),
        "deposit": _money(deposit),
        "balance_due_on": _iso(balance_due_on),
        "text_sha256": hashlib.sha256(body.encode()).hexdigest(),
        "terms_doc_id": str(terms_doc_id) if terms_doc_id else None,
        "terms_sha256": terms_sha256.hex() if terms_sha256 else None,
    }
    if cancellation_policy_id is not None:
        record["cancellation_policy_id"] = str(cancellation_policy_id)
    return hashlib.sha256(json.dumps(record, sort_keys=True, separators=(",", ":")).encode()).digest()


def _check_amounts(currency: str, total: Decimal, deposit: Decimal, balance_due_on: dt.date | None) -> None:
    if not (len(currency) == 3 and currency.isalpha() and currency.isupper()):
        raise Invalid("invalid_currency", "a three-letter code (ISO 4217)")
    if total <= 0 or deposit <= 0:
        raise Invalid("invalid_amount", "total and deposit are above zero")
    if deposit > total:
        raise Invalid("deposit_above_total", "the deposit is at most the total")
    if deposit < total and balance_due_on is None:
        raise Invalid("balance_due_on_required", "a balance is left: when is it due?")
    if deposit == total and balance_due_on is not None:
        raise Invalid("balance_due_on_not_allowed", "nothing is left after the deposit")


def _body(text: Any) -> str:
    if not isinstance(text, str) or not text.strip():
        raise Invalid("body_required", "write the proposal text")
    clean = text.replace("\r\n", "\n").strip()
    if len(clean) > MAX_BODY:
        raise Invalid("body_too_long", f"at most {MAX_BODY} characters")
    return clean


async def _terms(ctx: AnyContext, terms_doc_id: uuid.UUID | None, *, published: bool) -> Any:
    if terms_doc_id is None:
        return None
    row = await ctx.conn.fetchrow(TERMS_SQL, terms_doc_id)
    if row is None:
        raise NotFound("terms_not_found")
    if published and row["status"] != "published":
        raise Conflict("terms_not_published", "publish the booking terms first (Settings > Agreements)")
    return row


def _text_only(row: Any) -> None:
    """AA-949: a builder version is edited in the builder and published there (its send: :func:`send`)."""
    if row.get("kind") == "builder":
        raise Conflict("proposal_is_builder", "edit and publish this version in the builder")


async def _view(vault: Vault, row: Any) -> dict[str, Any]:
    return {
        "proposal_id": str(row["proposal_id"]),
        "version": row["version"],
        "status": row["status"],
        "kind": row.get("kind", "text"),
        "published_at": _iso(row.get("published_at")),
        "body": await vault.decrypt("proposal", "body_enc", row["proposal_id"], row["body_enc"]),
        "currency": row["currency"],
        "total_amount": _money(row["total_amount"]),
        "deposit_amount": _money(row["deposit_amount"]),
        "balance_due_on": _iso(row["balance_due_on"]),
        "terms_doc_id": str(row["terms_doc_id"]) if row["terms_doc_id"] else None,
        "price_hash": bytes(row["price_hash"]).hex() if row["price_hash"] else None,
        "sent_at": _iso(row["sent_at"]),
        "accepted_at": _iso(row["accepted_at"]),
        # AA-950: what the client did with it (R4 viewed, the hold, the accepted picks' amounts).
        "view_count": row.get("view_count", 0),
        "last_viewed_at": _iso(row.get("last_viewed_at")),
        "hold_expires_at": _iso(row.get("hold_expires_at")),
        "hold_count": row.get("hold_count", 0),
        "hold_final_status": row.get("hold_final_status"),  # AA-1359 (crm-094): AA's final price of the hold
        "accepted_total_amount": _money(row["accepted_total_amount"]) if row.get("accepted_total_amount") else None,
        "accepted_deposit_amount": _money(row["accepted_deposit_amount"])
        if row.get("accepted_deposit_amount")
        else None,
    }


def _schedule_view(r: Any) -> dict[str, Any]:
    return {
        "schedule_id": str(r["schedule_id"]),
        "proposal_id": str(r["proposal_id"]),
        "kind": r["kind"],
        "seq": r["seq"],
        "percent": None if r["percent"] is None else str(r["percent"]),
        "amount": _money(r["amount"]),
        "currency": r["currency"],
        "due_on": _iso(r["due_on"]),
        "status": r["status"],
        "paid_at": _iso(r["paid_at"]),
        # AA-1067: the live status (paid | void | overdue | partial | due) and the money on the row.
        "live_status": r["live_status"],
        "paid_amount": _money(r["paid_amount"]),
        "open_amount": _money(r["open_amount"]),
        "days_overdue": r["days_overdue"],
    }


async def trip_overview(ctx: TenantContext, vault: Vault, trip_id: uuid.UUID) -> dict[str, Any]:
    """The trip's proposals (newest first), payment schedule, payments and portal progress: one ``view`` event."""
    trip = await ctx.conn.fetchrow(
        "SELECT trip_id, stage FROM crm.trip WHERE trip_id = $1 AND deleted_at IS NULL", trip_id
    )
    if trip is None:
        raise NotFound("trip_not_found")
    proposals = [await _view(vault, r) for r in await ctx.conn.fetch(LIST_SQL, trip_id)]
    payments = [
        {
            "payment_id": str(r["payment_id"]),
            "schedule_id": str(r["schedule_id"]) if r["schedule_id"] else None,
            "invoice_id": str(r["invoice_id"]) if r["invoice_id"] else None,
            "amount": _money(r["amount"]),
            "currency": r["currency"],
            "method": r["method"],
            "received_on": _iso(r["received_on"]),
        }
        for r in await ctx.conn.fetch(PAYMENTS_SQL, trip_id)
    ]
    portal = await progress.refresh(ctx, trip_id)
    ctx.audit("view", "allowed", "trip", str(trip_id), fields=("proposals", "payments", "portal"))
    return {
        "trip_id": str(trip_id),
        "stage": trip["stage"],
        "proposals": proposals,
        "schedule": [_schedule_view(r) for r in await ctx.conn.fetch(SCHEDULE_SQL, trip_id)],
        "payments": payments,
        "deposit_paid": bool(await ctx.conn.fetchval(stages.DEPOSIT_PAID_SQL, trip_id)),
        "portal_unlocked": bool(await ctx.conn.fetchval(stages.PORTAL_UNLOCKED_SQL, trip_id)),
        "portal": portal.view(),
    }


async def create_draft(
    ctx: TenantContext,
    vault: Vault,
    trip_id: uuid.UUID,
    *,
    body: Any,
    currency: str,
    total: Decimal,
    deposit: Decimal,
    balance_due_on: dt.date | None,
    terms_doc_id: uuid.UUID | None,
    allowed: tuple[str, ...] = (currencies.BASE,),
) -> dict[str, Any]:
    """``allowed`` = the enabled currencies (AA-1191): a proposal in another currency is refused (422)."""
    currencies.refuse_unless_enabled(currency, allowed)
    trip = await ctx.conn.fetchrow(TRIP_SQL, trip_id)
    if trip is None:
        raise NotFound("trip_not_found")
    if trip["stage"] not in DRAFTABLE_STAGES:
        raise Conflict("trip_not_open_for_proposal", "a proposal is drafted before the trip is booked")
    if await ctx.conn.fetchval(ACCEPTED_EXISTS_SQL, trip_id):
        raise Conflict("proposal_already_accepted", "the client accepted a version already")
    text = _body(body)
    _check_amounts(currency, total, deposit, balance_due_on)
    await _terms(ctx, terms_doc_id, published=False)
    version = int(await ctx.conn.fetchval(NEXT_VERSION_SQL, trip_id))
    if version > MAX_VERSIONS:
        raise Conflict("too_many_versions")
    proposal_id = uuid.uuid4()
    await ctx.conn.execute(
        INSERT_SQL,
        proposal_id,
        trip_id,
        version,
        await vault.encrypt("proposal", "body_enc", proposal_id, text),
        currency,
        total,
        deposit,
        balance_due_on,
        terms_doc_id,
    )
    await stages.touch(ctx, trip_id)
    ctx.audit("proposal_draft", "allowed", "proposal", str(proposal_id))
    return {"proposal_id": str(proposal_id), "version": version, "status": "draft"}


async def update_draft(
    ctx: TenantContext,
    vault: Vault,
    proposal_id: uuid.UUID,
    changes: dict[str, Any],
    allowed: tuple[str, ...] = (currencies.BASE,),
) -> dict[str, Any]:
    """AA-1191: a move to a currency that is not enabled is refused; the stored currency sent back is accepted."""
    row = await ctx.conn.fetchrow(ONE_SQL, proposal_id)
    if row is None:
        raise NotFound("proposal_not_found")
    _text_only(row)
    if row["status"] != "draft":
        raise Conflict("proposal_not_draft", "only a draft is edited; draft a new version")
    await cancellation.ensure_not_cancelled(ctx, row["trip_id"])  # S262: read-only once the trip is cancelled
    text = (
        _body(changes["body"])
        if "body" in changes
        else await vault.decrypt("proposal", "body_enc", proposal_id, row["body_enc"])
    )
    currency = changes.get("currency", row["currency"])
    if currency.strip() != row["currency"].strip():
        currencies.refuse_unless_enabled(currency, allowed)
    total = Decimal(changes.get("total_amount", row["total_amount"]))
    deposit = Decimal(changes.get("deposit_amount", row["deposit_amount"]))
    balance = changes["balance_due_on"] if "balance_due_on" in changes else row["balance_due_on"]
    terms = changes["terms_doc_id"] if "terms_doc_id" in changes else row["terms_doc_id"]
    _check_amounts(currency, total, deposit, balance)
    if terms is not None and terms != row["terms_doc_id"]:
        # S262 round 3 (rule parity with the builder settings): a new choice must be the published version (409
        # terms_not_published); the version the draft already names may stay (Send then refuses it until the agent
        # picks the current terms, "Use the current terms").
        await _terms(ctx, terms, published=True)
    await ctx.conn.execute(
        UPDATE_SQL,
        proposal_id,
        await vault.encrypt("proposal", "body_enc", proposal_id, text),
        currency,
        total,
        deposit,
        balance,
        terms,
    )
    ctx.audit("proposal_draft", "allowed", "proposal", str(proposal_id), reason="edit")
    return {"proposal_id": str(proposal_id), "status": "draft"}


async def send(ctx: TenantContext, vault: Vault, proposal_id: uuid.UUID) -> dict[str, Any]:
    row = await ctx.conn.fetchrow(ONE_SQL, proposal_id)
    if row is None:
        raise NotFound("proposal_not_found")
    if row.get("kind") == "builder":
        return await _send_builder(ctx, row)
    if row["status"] != "draft":
        raise Conflict("proposal_not_draft", "only a draft is sent; draft a new version")
    if row["stage"] != "proposal":
        raise Conflict("trip_not_in_proposal", "move the trip to Proposal first (the Stage 2 gate)")
    trip_id = row["trip_id"]
    lead = await ctx.conn.fetchval(LEAD_SQL, trip_id)
    if lead is None:
        raise Conflict("no_lead_traveller", "the trip has no lead traveller to send the proposal to")
    row = await pin_current_terms(ctx, row)
    row = await cancel_policy.pin(ctx, row)  # AA-1067: the agency's cancellation policy goes out with the text
    terms = await _terms(ctx, row["terms_doc_id"], published=True)
    body = await vault.decrypt("proposal", "body_enc", proposal_id, row["body_enc"])
    digest = price_hash(
        proposal_id=proposal_id,
        version=row["version"],
        currency=row["currency"],
        total=row["total_amount"],
        deposit=row["deposit_amount"],
        balance_due_on=row["balance_due_on"],
        body=body,
        terms_doc_id=row["terms_doc_id"],
        terms_sha256=bytes(terms["body_sha256"]) if terms is not None else None,
        cancellation_policy_id=row.get("cancellation_policy_id"),
    )
    previous = await ctx.conn.fetchrow(OPEN_SENT_SQL, trip_id)
    if previous is not None:
        await ctx.conn.execute(SUPERSEDE_SQL, previous["proposal_id"])
        if previous["link_id"] is not None:
            await ctx.conn.execute(REVOKE_LINK_SQL, previous["link_id"])
    token = secrets.token_urlsafe(32)
    link_id = uuid.uuid4()
    expires_at = await ctx.conn.fetchval(
        INSERT_LINK_SQL,
        link_id,
        trip_id,
        lead,
        LINK_PURPOSE,
        access.token_hash(token),
        LINK_DAYS,
        previous["link_id"] if previous is not None else None,
    )
    queued = await dispatch.enqueue_message(
        ctx,
        traveler_id=lead,
        channel="email",
        purpose="transactional",
        origin="user_action",
        trip_id=trip_id,
        message_ref=link_id,
    )
    await ctx.conn.execute(LINK_DISPATCH_SQL, link_id, uuid.UUID(queued["dispatch_id"]))
    sent_at = await ctx.conn.fetchval(SEND_SQL, proposal_id, digest, link_id)
    await stages.refresh_waiting_on(ctx, trip_id)
    await stages.touch(ctx, trip_id)
    ctx.audit("proposal_send", "allowed", "proposal", str(proposal_id))
    return {
        "proposal_id": str(proposal_id),
        "status": "sent",
        "price_hash": digest.hex(),
        "sent_at": sent_at.isoformat(),
        "link_path": f"/c/p/{token}",
        "expires_at": expires_at.isoformat(),
        "dispatch_id": queued["dispatch_id"],
        "superseded": str(previous["proposal_id"]) if previous is not None else None,
    }


async def _new_link(
    ctx: TenantContext, trip_id: uuid.UUID, lead: uuid.UUID, reissued_from: uuid.UUID | None
) -> tuple[uuid.UUID, str, Any, str]:
    """A fresh ``proposal`` link for the lead, queued through the dispatcher: (link id, token, expiry, dispatch id)."""
    token = secrets.token_urlsafe(32)
    link_id = uuid.uuid4()
    expires_at = await ctx.conn.fetchval(
        INSERT_LINK_SQL, link_id, trip_id, lead, LINK_PURPOSE, access.token_hash(token), LINK_DAYS, reissued_from
    )
    queued = await dispatch.enqueue_message(
        ctx, traveler_id=lead, channel="email", purpose="transactional", origin="user_action", trip_id=trip_id,
        message_ref=link_id,
    )  # fmt: skip
    await ctx.conn.execute(LINK_DISPATCH_SQL, link_id, uuid.UUID(queued["dispatch_id"]))
    return link_id, token, expires_at, queued["dispatch_id"]


async def _send_builder(ctx: TenantContext, row: Any) -> dict[str, Any]:
    """AA-950 (CRM-21b, F4 "Send"): a **published** builder version goes to the client. The version sent before it
    is superseded; when its link is still live (and for the same lead, at least :data:`REUSE_MIN_DAYS` days left) the
    new version **takes over that link**, so the client's cookie and bookmarks keep working and the page shows one
    bundled notice of what changed (:func:`app.proposals.client_page.version_notice`); otherwise a new link is made
    and its path returned once ("Copy link"). The price hash was fixed at publish."""
    proposal_id, trip_id = row["proposal_id"], row["trip_id"]
    if row["status"] != "published":
        raise Conflict("proposal_not_published", "publish this version in the builder first")
    # S262 round 3 (C12 §2.7): no new version goes to the client of a cancelled trip.
    await cancellation.ensure_not_cancelled(ctx, trip_id, "no new proposal is sent")
    if row["stage"] != "proposal":
        raise Conflict("trip_not_in_proposal", "move the trip to Proposal first (the Stage 2 gate)")
    lead = await ctx.conn.fetchval(LEAD_SQL, trip_id)
    if lead is None:
        raise Conflict("no_lead_traveller", "the trip has no lead traveller to send the proposal to")
    await _terms(ctx, row["terms_doc_id"], published=True)
    previous = await ctx.conn.fetchrow(OPEN_SENT_SQL, trip_id)
    reuse = None
    if previous is not None and previous["link_id"] is not None:
        link = await ctx.conn.fetchrow(LINK_SQL, previous["link_id"])
        if (
            link is not None
            and link["status"] in ("sent", "opened")
            and link["traveler_id"] == lead
            and link["expires_at"] > dt.datetime.now(dt.UTC) + dt.timedelta(days=REUSE_MIN_DAYS)
        ):
            reuse = link
    if previous is not None:
        await ctx.conn.execute(SUPERSEDE_SQL, previous["proposal_id"])
        if reuse is None and previous["link_id"] is not None:
            await ctx.conn.execute(REVOKE_LINK_SQL, previous["link_id"])
    token = None
    if reuse is not None:
        link_id, expires_at = reuse["link_id"], reuse["expires_at"]
        queued = await dispatch.enqueue_message(
            ctx, traveler_id=lead, channel="email", purpose="transactional", origin="user_action", trip_id=trip_id,
            message_ref=link_id,
        )  # fmt: skip
        dispatch_id = queued["dispatch_id"]
    else:
        old = previous["link_id"] if previous is not None else None
        link_id, token, expires_at, dispatch_id = await _new_link(ctx, trip_id, lead, old)
    sent_at = await ctx.conn.fetchval(SEND_BUILDER_SQL, proposal_id, link_id)
    await stages.refresh_waiting_on(ctx, trip_id)
    await stages.touch(ctx, trip_id)
    ctx.audit(
        "proposal_send", "allowed", "proposal", str(proposal_id), reason="builder_link_reused" if reuse else "builder"
    )
    return {
        "proposal_id": str(proposal_id),
        "status": "sent",
        "price_hash": bytes(row["price_hash"]).hex(),
        "sent_at": sent_at.isoformat(),
        "link_path": f"/c/p/{token}" if token else None,
        "link_reused": reuse is not None,
        "expires_at": expires_at.isoformat(),
        "dispatch_id": dispatch_id,
        "superseded": str(previous["proposal_id"]) if previous is not None else None,
    }


async def reissue_link(ctx: TenantContext, proposal_id: uuid.UUID) -> dict[str, Any]:
    """Fix B11 "[Re-issue link]": a sent version's link is revoked (every device that exchanged it loses access) and a
    new one goes to the lead; its path is returned once. Every version that carried the old link moves to the new one
    (the notice of a new version keeps working)."""
    row = await ctx.conn.fetchrow(ONE_SQL, proposal_id)
    if row is None:
        raise NotFound("proposal_not_found")
    if row["status"] != "sent":
        raise Conflict("proposal_not_sent", "only a sent proposal has a link to re-issue")
    await cancellation.ensure_not_cancelled(ctx, row["trip_id"])  # S262: no new client link on a cancelled trip
    lead = await ctx.conn.fetchval(LEAD_SQL, row["trip_id"])
    if lead is None:
        raise Conflict("no_lead_traveller", "the trip has no lead traveller to send the proposal to")
    old = row["link_id"]
    if old is not None:
        await ctx.conn.execute(REVOKE_LINK_SQL, old)
    link_id, token, expires_at, dispatch_id = await _new_link(ctx, row["trip_id"], lead, old)
    if old is not None:
        await ctx.conn.execute(MOVE_LINK_SQL, row["trip_id"], old, link_id)
    else:
        await ctx.conn.execute("UPDATE crm.proposal SET link_id = $2 WHERE proposal_id = $1", proposal_id, link_id)
    ctx.audit("proposal_link_reissue", "allowed", "proposal", str(proposal_id))
    return {
        "proposal_id": str(proposal_id),
        "link_path": f"/c/p/{token}",
        "expires_at": expires_at.isoformat(),
        "dispatch_id": dispatch_id,
    }


async def client_activity(ctx: TenantContext, proposal_id: uuid.UUID) -> dict[str, Any]:
    """What the client did with a version (A-03): viewed (R4), the hold set and re-checks (Fix A3), the choice against
    the defaults (R19), change requests and the latest events. Ids, codes, titles and amounts only."""
    from app.proposals import builder, client_page, events

    row = await ctx.conn.fetchrow(ACTIVITY_SQL, proposal_id)
    if row is None:
        raise NotFound("proposal_not_found")
    out: dict[str, Any] = {
        "proposal_id": str(proposal_id),
        "version": row["version"],
        "status": row["status"],
        "kind": row["kind"],
        "view_count": row["view_count"],
        "first_viewed_at": _iso(row["first_viewed_at"]),
        "last_viewed_at": _iso(row["last_viewed_at"]),
        "nudged_at": _iso(row["nudged_at"]),
        "choices": [],
        "hold": None,
    }
    if row["kind"] == "builder" and row["status"] in ("sent", "accepted"):
        s = await builder._structure(ctx, proposal_id)
        picks = [dict(r) for r in await ctx.conn.fetch(builder.PICKS_SQL, proposal_id)]
        out["choices"] = client_page.choice_diff(s, picks)
        state = client_page.effective(s, picks)
        aa_ids = client_page.aa_chosen(state["choice"], builder._option_map(s))
        pending = client_page.aa_pending(aa_ids, builder._option_map(s))  # AA-1358: AA still confirming
        out["hold"] = {**client_page.hold_state(row, aa_ids, dt.datetime.now(dt.UTC), pending),
                       "hold_count": row["hold_count"]}  # fmt: skip
        t = client_page.totals(s, row, state["picks"])
        out["totals"] = {"published": _money(row["total_amount"]), "current": t["total"], "currency": row["currency"]}
    out["events"] = await events.proposal_events(ctx, proposal_id, events.NAMES)
    ctx.audit("view", "allowed", "proposal", str(proposal_id), fields=("client_activity",))
    return out


async def withdraw(ctx: TenantContext, proposal_id: uuid.UUID) -> dict[str, Any]:
    row = await ctx.conn.fetchrow(ONE_SQL, proposal_id)
    if row is None:
        raise NotFound("proposal_not_found")
    if row["status"] not in ("draft", "published", "sent"):
        raise Conflict("proposal_not_open", "an accepted, superseded or withdrawn version stays as it is")
    release = await ctx.conn.fetchval(holds.WITHDRAW_SQL, proposal_id)  # AA-1383: the hold to release, if any
    if row["link_id"] is not None:
        await ctx.conn.execute(REVOKE_LINK_SQL, row["link_id"])
    ctx.audit("proposal_withdraw", "allowed", "proposal", str(proposal_id))
    return {"proposal_id": str(proposal_id), "status": "withdrawn", **({RELEASE_KEY: release} if release else {})}


async def mark_paid(
    ctx: TenantContext,
    vault: Vault,
    schedule_id: uuid.UUID,
    *,
    received_on: dt.date | None,
    method: str,
) -> dict[str, Any]:
    if method not in METHODS:
        raise Invalid("invalid_method", ", ".join(METHODS))
    row = await ctx.conn.fetchrow(SCHEDULE_ONE_SQL, schedule_id)
    if row is None:
        raise NotFound("schedule_not_found")
    if row["status"] != "due":
        raise Conflict("schedule_not_due", "this row is paid or void already")
    if row["proposal_status"] != "accepted":
        raise Conflict("proposal_not_accepted")
    # S262 (C12): a cancelled trip takes no payment on its schedule (the cancel voided its due balance; a payment the
    # client says they made is recorded on its invoice, then refunded).
    await cancellation.ensure_not_cancelled(ctx, row["trip_id"])
    # AA-952 slice 3: an issued invoice bills this row; its payments are recorded on the invoice (partial payments,
    # refunds), which settles the row when it is paid in full.
    if await ctx.conn.fetchval(ISSUED_INVOICE_SQL, schedule_id) is not None:
        raise Conflict("invoice_issued_for_row", "record the payment on the row's invoice")
    await require_terms_current(ctx, row)
    today = await ctx.conn.fetchval(TODAY_SQL)
    day = received_on or today
    if day > today:
        raise Invalid("received_in_future", "the day the money arrived, today or earlier")
    payment_id = uuid.uuid4()
    await ctx.conn.execute(
        INSERT_PAYMENT_SQL, payment_id, row["trip_id"], schedule_id, row["amount"], row["currency"], method, day
    )
    await ctx.conn.execute(COMMITMENT_SQL, row["trip_id"], f"payment:{payment_id}")
    ctx.audit("payment_mark_received", "allowed", "payment_schedule", str(schedule_id), reason=row["kind"])
    out = await settle_schedule(ctx, vault, row)
    return {"schedule_id": str(schedule_id), "payment_id": str(payment_id), "status": "paid", **out}


PIN_TERMS_SQL = "UPDATE crm.proposal SET terms_doc_id = $2 WHERE proposal_id = $1 AND terms_doc_id IS NULL"


async def pin_current_terms(ctx: AnyContext, row: Any) -> Any:
    """Design v3 F6 step 3 / WF-7 / R34 (S261 live finding on AA-952): the client accepts the agency's booking terms
    with the proposal. A draft version that goes out without terms (text "Send", builder "Publish") is pinned to the
    published booking terms version, when the agency has one, before its price hash is fixed; otherwise the accept
    records no terms and the deposit then waits for a re-accept (:func:`require_terms_current`). A version that names
    terms keeps them. Returns the row with ``terms_doc_id`` set (a dict copy when it changed)."""
    if row["terms_doc_id"] is not None:
        return row
    current = await esign_terms.current(ctx)
    if current is None:
        return row
    await ctx.conn.execute(PIN_TERMS_SQL, row["proposal_id"], current["doc_id"])
    ctx.audit("proposal_terms_pin", "allowed", "proposal", str(row["proposal_id"]), reason="current_terms")
    return {**dict(row), "terms_doc_id": current["doc_id"]}


async def require_terms_current(ctx: AnyContext, row: Any) -> None:
    """AA-955 (design §2.11 E, re-accept before payment): a deposit row takes no payment while the agency's published
    booking terms version has no acceptance on the trip (409 ``terms_reaccept_required``). Both payment paths call it:
    "Mark paid" and a payment on the row's invoice (:func:`app.payments.service.record_payment`)."""
    if row["kind"] != "deposit":
        return
    newer = await esign_terms.reaccept_needed(ctx, row["trip_id"])
    if newer is not None:
        raise Conflict(
            "terms_reaccept_required",
            "the client must accept the new terms version on their proposal page before the deposit",
            version_label=newer["version_label"],
        )


async def settle_schedule(ctx: AnyContext, vault: Vault | None, row: Any) -> dict[str, Any]:
    """A schedule row is paid in full (a "Mark paid", or the payments of its invoice): the row paid and, for the
    deposit, the CRM-18 effects (the collect_deposit task closed, Proposal -> Booked, the travellers invited to the
    portal, the Booking confirm nudged). ``row`` is a :data:`SCHEDULE_ONE_SQL` row (locked). AA-952 slice 4: the
    Booking sync settles a late deposit after it held the AA items again (a job context, no vault: the Booked gate
    reads the stored facts)."""
    schedule_id = row["schedule_id"]
    await ctx.conn.execute(PAY_SQL, schedule_id)
    member = getattr(ctx, "member_id", None)
    actor = f"member:{member}" if member is not None else str(getattr(ctx, "actor", "system"))
    out: dict[str, Any] = {"trip_moved": None, "portal": None}
    if row["kind"] == "deposit":
        await ctx.conn.execute(CLOSE_TASK_SQL, row["trip_id"], "collect_deposit", actor)
        if row["stage"] == "proposal":
            moved = await stages.move(ctx, row["trip_id"], "booked", vault=vault, reason="deposit_paid")
            out["trip_moved"] = {"from_stage": moved["from_stage"], "stage": moved["stage"],
                                 "waiting_on": moved["waiting_on"]}  # fmt: skip
        out["portal"] = await access.invite_all(ctx, row["trip_id"])
        await stages.refresh_waiting_on(ctx, row["trip_id"])
        # AA-952: the deposit is in: the Booking sync confirms the accepted AA hold set (when there is one). Imported
        # here: app.booking.proposal_lines reads the builder, which imports this module.
        from app.booking import proposal_lines

        await proposal_lines.nudge(ctx, f"deposit:{schedule_id}")
    await stages.touch(ctx, row["trip_id"])
    return out


async def void(ctx: TenantContext, schedule_id: uuid.UUID) -> dict[str, Any]:
    """Void a due instalment or balance row. One row is settled through one path (AA-952 slice 3): an issued invoice
    that bills it refuses (409 ``invoice_issued_for_row``: void the invoice first, after refunding what it received); a
    draft one is voided with the row."""
    await ctx.conn.fetch(LIVE_INVOICES_SQL, schedule_id)
    row = await ctx.conn.fetchrow(SCHEDULE_ONE_SQL, schedule_id)
    if row is None:
        raise NotFound("schedule_not_found")
    if row["status"] != "due":
        raise Conflict("schedule_not_due", "a paid row stays (refunds: CRM-23)")
    if row["kind"] == "deposit":
        raise Conflict(
            "deposit_not_voidable",
            "a deposit stays: mark it paid with the method used (cash, other) when it was taken outside the CRM, "
            "or mark the trip lost (or cancel it once booked)",
        )
    # Again under the row lock: an invoice raised for the row since the first read is locked and seen too.
    live = await ctx.conn.fetch(LIVE_INVOICES_SQL, schedule_id)
    if any(r["status"] != "draft" for r in live):
        raise Conflict("invoice_issued_for_row", "void the row's invoice first (refund what it received before that)")
    try:
        await ctx.conn.execute(VOID_SQL, schedule_id)
    except asyncpg.PostgresError as exc:  # pragma: no cover — the status check above runs first
        if getattr(exc, "sqlstate", None) == SEALED_SQLSTATE:
            raise Conflict("schedule_not_due") from None
        raise
    voided = [r["invoice_id"] for r in live]
    for invoice_id in voided:
        await ctx.conn.execute(VOID_DRAFT_INVOICE_SQL, invoice_id, f"member:{ctx.member_id}", DRAFT_VOID_REASON)
        ctx.audit("invoice_void", "allowed", "invoice", str(invoice_id), reason="schedule_void")
    ctx.audit("payment_schedule_void", "allowed", "payment_schedule", str(schedule_id))
    return {"schedule_id": str(schedule_id), "status": "void", "invoices_voided": [str(i) for i in voided]}
