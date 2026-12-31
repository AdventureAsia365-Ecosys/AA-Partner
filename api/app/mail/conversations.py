"""Conversations, messages, drafts, sending and saved replies (AA-945; design v3 M5 "saved replies, notes, autosaved
drafts"; Fix B8 Undo; R24 held_reconnect).

- **Lists** carry ids, counts and dates only (design §4.4: no contact data in lists), one ``list_view`` audit event.
  ``unmatched``: no client and no trip. The one exception (AA-1129): the Unmatched inbox list also carries the
  sender, subject and the start of the text of each thread's latest inbound message (a thread with no client is
  triaged by exactly these), opened by the vault with a second ``list_view`` event naming the messages.
  ``no_trip`` (AA-958): an SMS / WhatsApp conversation of a known client that no
  trip holds (the client wrote with no open trip): the Inbox lists it with "Link to trip", so it is never lost.
- **A conversation's messages** are decrypted for the agent (subject, text, HTML for the sandboxed iframe, From / To):
  one ``view`` audit event with the fields. A member sees their own drafts only. With them the pane's ``facts`` (client
  name, trip) and ``can_reply`` (AA-1333). The list of every conversation is ``app/mail/inbox.py``.
- **Link** (the Unmatched inbox): a conversation without a client gets one (and optionally a trip); a link set from
  NULL is never refused by the hold rule, an existing link is not changed here (409 ``already_linked``).
- **Drafts** (``draft_autosaved``): ``PUT /messages/drafts/{id}`` with an id the composer chose, so the 3-second
  autosave is idempotent; only the author edits or discards a draft (crm-015 lets crm_app delete drafts only).
- **Send**: the draft is sealed and ``queued``, then one dispatch row (``origin user_action``: 10 s Undo delay) with
  ``message_id``. Needs a client on the conversation (409 ``conversation_unmatched``) and a sending mailbox (the
  member's own, else the agency's; none -> 409 ``mailbox_not_connected``). A disconnected mailbox is accepted: the
  message is held at send time (R24). The assistant sends only on a trip assigned to them (``MESSAGE_SEND`` ASSIGNED).
- **Supplier request threads** (AA-1069, crm-053): a conversation of a trip with one own supplier
  (``agency_supplier_id``, no client). Send needs the supplier's e-mail (409 ``supplier_no_email``) and the trip's
  lead (the dispatch row's subject: the gate drops the mail once that client is trashed or archived); the sender
  writes to the supplier's address. The ledger's "Request from suppliers" (:mod:`app.ledger.requests`) creates them.
- **Undo** within the delay: the dispatch row is cancelled and the message goes back to a draft.
- **Saved replies**: agency-wide ones (owner: ``WORKFLOW_EDIT``, the agency's templates) and each member's own.
"""

from __future__ import annotations

import datetime as dt
import json
import uuid
from typing import Any

import asyncpg

from app.dispatch import queue as dispatch
from app.errors import Conflict, Forbidden, Invalid, NotFound
from app.mail import threads
from app.permissions import Action, decide, require
from app.tenancy import TenantContext
from app.vault import Vault

PURPOSE = "mail"
MAX_SUBJECT = 300
MAX_BODY = 100_000
MAX_LIST = 100

LIST_SQL = """
SELECT c.conversation_id, c.trip_id, c.traveler_id, c.channel, c.last_message_at, c.agency_supplier_id,
       (SELECT s.name FROM crm.agency_supplier s WHERE s.agency_supplier_id = c.agency_supplier_id) AS supplier_name,
       (SELECT count(*) FROM crm.message m WHERE m.conversation_id = c.conversation_id
           AND m.status <> 'draft_autosaved' AND m.deleted_at IS NULL)::int AS message_count,
       (SELECT count(*) FROM crm.message m WHERE m.conversation_id = c.conversation_id
           AND m.status = 'held_reconnect')::int AS held_count,
       (SELECT m.direction FROM crm.message m WHERE m.conversation_id = c.conversation_id
           AND m.status <> 'draft_autosaved' ORDER BY m.occurred_at DESC LIMIT 1) AS last_direction
  FROM crm.conversation c
 WHERE c.deleted_at IS NULL AND c.sales_partner_id IS NULL
   AND ($1::uuid IS NULL OR c.trip_id = $1)
   AND ($2::uuid IS NULL OR c.traveler_id = $2)
   AND (NOT $3 OR (c.trip_id IS NULL AND c.traveler_id IS NULL AND c.agency_supplier_id IS NULL))
   AND (NOT $5 OR (c.trip_id IS NULL AND c.traveler_id IS NOT NULL AND c.channel IN ('sms', 'whatsapp')))
 ORDER BY c.last_message_at DESC, c.conversation_id
 LIMIT $4
"""
# AA-1129 (P2, S283 audit row 4): the Unmatched inbox needs to triage a thread without opening it: the latest inbound
# message of each listed thread (its sender, subject and the start of its text), opened by the vault for that list only.
LATEST_IN_SQL = """
SELECT DISTINCT ON (conversation_id) conversation_id, message_id, subject_enc, body_enc, from_enc
  FROM crm.message
 WHERE conversation_id = ANY($1::uuid[]) AND direction = 'in' AND deleted_at IS NULL
 ORDER BY conversation_id, occurred_at DESC, message_id DESC
"""
PREVIEW_CHARS = 140
SENDER_CHARS = 120
CONVERSATION_SQL = """
SELECT conversation_id, trip_id, traveler_id, channel, last_message_at, wa_window_expires_at, opted_out_at,
       agency_supplier_id
  FROM crm.conversation
 WHERE conversation_id = $1 AND deleted_at IS NULL
"""
# AA-958: the delivery state and template of the SMS / WhatsApp messages of a thread (crm-036).
DELIVERY_SQL = """
SELECT message_id, content_sid, provider_status, error_code, status_at FROM crm.message_delivery
 WHERE message_id = ANY($1::uuid[])
"""
MESSAGES_SQL = """
SELECT * FROM (
    SELECT message_id, direction, status, sender_kind, author_member_id, subject_enc, body_enc, body_html_enc,
           from_enc, to_enc, attachments, attachment_notes, failure_code, imported, match_method, occurred_at, sent_at,
           updated_at
      FROM crm.message
     WHERE conversation_id = $1 AND deleted_at IS NULL
       AND (status <> 'draft_autosaved' OR author_member_id = $2)
     ORDER BY occurred_at DESC, message_id DESC
     LIMIT 500
) newest
 ORDER BY occurred_at, message_id
"""
# AA-1333: what the reading pane shows beside a thread. A trip or a client in the trash is not named.
FACTS_SQL = """
SELECT p.display_name_enc AS client_name_enc, t.trip_id, t.title, t.stage, t.start_date, t.end_date, t.owner_member_id,
       (t.stage = 'cancelled'
        OR EXISTS (SELECT 1 FROM crm.trip_cancellation x WHERE x.trip_id = t.trip_id)) AS closed
  FROM crm.conversation c
  LEFT JOIN crm.traveler p ON p.traveler_id = c.traveler_id AND p.deleted_at IS NULL
  LEFT JOIN crm.trip t ON t.trip_id = c.trip_id AND t.deleted_at IS NULL
 WHERE c.conversation_id = $1
"""
LINK_SQL = """
UPDATE crm.conversation SET traveler_id = coalesce(traveler_id, $2), trip_id = coalesce(trip_id, $3)
 WHERE conversation_id = $1 AND deleted_at IS NULL
RETURNING conversation_id
"""
TRAVELER_SQL = "SELECT 1 FROM crm.traveler WHERE traveler_id = $1 AND deleted_at IS NULL"
TRIP_SQL = "SELECT owner_member_id FROM crm.trip WHERE trip_id = $1 AND deleted_at IS NULL"
LEAD_SQL = "SELECT traveler_id FROM crm.trip_traveler WHERE trip_id = $1 AND role = 'lead' LIMIT 1"
SUPPLIER_EMAIL_SQL = """
SELECT contact_email_enc IS NOT NULL FROM crm.agency_supplier
 WHERE agency_supplier_id = $1 AND kind = 'own' AND deleted_at IS NULL
"""
DRAFT_SQL = """
SELECT message_id, conversation_id, status, author_member_id, channel_account_id FROM crm.message
 WHERE message_id = $1 FOR UPDATE
"""
INSERT_DRAFT_SQL = """
INSERT INTO crm.message (message_id, conversation_id, direction, status, sender_kind, channel_account_id,
                         author_member_id, subject_enc, body_enc, match_method)
VALUES ($1, $2, 'out', 'draft_autosaved', 'agency_mailbox', $3, $4, $5, $6, 'compose')
RETURNING updated_at
"""
UPDATE_DRAFT_SQL = """
UPDATE crm.message SET subject_enc = $2, body_enc = $3, channel_account_id = coalesce(channel_account_id, $4)
 WHERE message_id = $1
RETURNING updated_at
"""
DELETE_DRAFT_SQL = "DELETE FROM crm.message WHERE message_id = $1"
QUEUE_SQL = "UPDATE crm.message SET status = 'queued', occurred_at = now() WHERE message_id = $1"
BACK_TO_DRAFT_SQL = """
UPDATE crm.message SET status = 'draft_autosaved', failure_code = NULL WHERE message_id = $1
   AND status IN ('queued', 'held_reconnect', 'failed')
"""
DISPATCH_OF_SQL = """
SELECT dispatch_id FROM crm.dispatch_queue WHERE message_id = $1 AND status = 'queued' ORDER BY created_at DESC LIMIT 1
"""
SENDING_MAILBOX_SQL = """
SELECT channel_account_id FROM crm.channel_account
 WHERE deleted_at IS NULL AND (member_id = $1 OR member_id IS NULL)
 ORDER BY member_id NULLS LAST
 LIMIT 1
"""
REPLIES_SQL = """
SELECT saved_reply_id, member_id, locale, title, body_enc, updated_at FROM crm.saved_reply
 WHERE deleted_at IS NULL AND (member_id IS NULL OR member_id = $1)
 ORDER BY member_id NULLS FIRST, title
 LIMIT 200
"""
REPLY_SQL = "SELECT saved_reply_id, member_id FROM crm.saved_reply WHERE saved_reply_id = $1 AND deleted_at IS NULL"
INSERT_REPLY_SQL = """
INSERT INTO crm.saved_reply (saved_reply_id, member_id, locale, title, body_enc) VALUES ($1, $2, $3, $4, $5)
"""
UPDATE_REPLY_SQL = """
UPDATE crm.saved_reply SET locale = coalesce($2, locale), title = coalesce($3, title), body_enc = coalesce($4, body_enc)
 WHERE saved_reply_id = $1
"""
DELETE_REPLY_SQL = "DELETE FROM crm.saved_reply WHERE saved_reply_id = $1"


def _iso(value: dt.datetime | None) -> str | None:
    return value.isoformat() if value is not None else None


def _text(value: str | None, limit: int, code: str) -> str:
    text = (value or "").replace("\x00", "")
    if len(text) > limit:
        raise Invalid(code, f"at most {limit} characters")
    return text


# ── lists and reads ──────────────────────────────────────────────────────────────────────────────


def list_item(r: Any) -> dict[str, Any]:
    """One conversation of a list: ids, counts and dates (no text, no address)."""
    return {
        "conversation_id": str(r["conversation_id"]),
        "trip_id": str(r["trip_id"]) if r["trip_id"] else None,
        "traveler_id": str(r["traveler_id"]) if r["traveler_id"] else None,
        "channel": r["channel"],
        "last_message_at": _iso(r["last_message_at"]),
        "message_count": r["message_count"],
        "held_count": r["held_count"],
        "last_direction": r["last_direction"],
        "unmatched": r["trip_id"] is None and r["traveler_id"] is None,
        # AA-1069: a supplier request thread of the trip (no client): the supplier it is with.
        "agency_supplier_id": str(r["agency_supplier_id"]) if r.get("agency_supplier_id") else None,
        "supplier_name": r.get("supplier_name"),
    }


async def list_conversations(
    ctx: TenantContext,
    *,
    trip_id: uuid.UUID | None = None,
    traveler_id: uuid.UUID | None = None,
    unmatched: bool = False,
    no_trip: bool = False,
    limit: int = 50,
    vault: Vault | None = None,
) -> dict[str, Any]:
    rows = await ctx.conn.fetch(LIST_SQL, trip_id, traveler_id, unmatched, max(1, min(limit, MAX_LIST)), no_trip)
    items = [list_item(r) for r in rows]
    ctx.audit("list_view", "allowed", "conversation", object_ids=tuple(i["conversation_id"] for i in items))
    if unmatched and vault is not None and items:
        await add_previews(ctx, vault, items)
    return {"conversations": items}


def _clip(text: str | None, limit: int) -> str | None:
    flat = " ".join((text or "").split())
    if not flat:
        return None
    return flat if len(flat) <= limit else flat[: limit - 1].rstrip() + "…"


async def add_previews(ctx: TenantContext, vault: Vault, items: list[dict[str, Any]]) -> None:
    """The sender, subject and text start of each unmatched thread's latest inbound message (AA-1129). An unmatched
    thread has no client yet, so these lines are what the agency triages and links by; one ``list_view`` event names
    the messages opened. A thread with only outbound messages keeps nulls."""
    ids = [uuid.UUID(i["conversation_id"]) for i in items]
    latest = {r["conversation_id"]: r for r in await ctx.conn.fetch(LATEST_IN_SQL, ids)}
    opened = []
    for item in items:
        r = latest.get(uuid.UUID(item["conversation_id"]))
        item["sender"] = item["subject"] = item["preview"] = None
        if r is None:
            continue
        mid = r["message_id"]
        item["sender"] = _clip(await _open(vault, mid, "from_enc", r["from_enc"]), SENDER_CHARS)
        item["subject"] = _clip(await _open(vault, mid, "subject_enc", r["subject_enc"]), MAX_SUBJECT)
        item["preview"] = _clip(await _open(vault, mid, "body_enc", r["body_enc"]), PREVIEW_CHARS)
        opened.append(str(mid))
    if opened:
        ctx.audit(
            "list_view",
            "allowed",
            "message",
            fields=("from", "subject", "body"),
            reason="unmatched_preview",
            object_ids=tuple(opened),
        )


async def _conversation(ctx: TenantContext, conversation_id: uuid.UUID) -> Any:
    row = await ctx.conn.fetchrow(CONVERSATION_SQL, conversation_id)
    if row is None:
        raise NotFound("conversation_not_found")
    return row


async def _open(vault: Vault, message_id: uuid.UUID, column: str, blob: bytes | None) -> str | None:
    if blob is None:
        return None
    return await vault.decrypt("message", column, message_id, blob, purpose=PURPOSE)


def _can_reply(ctx: TenantContext, conv: Any, facts: Any) -> bool:
    """Whether :func:`send` accepts this member's reply: somebody to write to, nothing in the trash, and for an
    assistant a trip assigned to them. The send route checks again."""
    if conv["traveler_id"] is None and not conv.get("agency_supplier_id"):
        return False
    if conv["traveler_id"] is not None and facts["client_name_enc"] is None:
        return False
    if conv["trip_id"] is not None and facts["trip_id"] is None:
        return False
    assigned = facts["owner_member_id"] is not None and facts["owner_member_id"] == ctx.member_id
    return decide(ctx.member_role or "", Action.MESSAGE_SEND, assigned=assigned).allowed


async def _facts(ctx: TenantContext, vault: Vault, conv: Any) -> dict[str, Any]:
    """``facts`` (the client's name, the trip) and ``can_reply`` of an open thread (AA-1333)."""
    row = await ctx.conn.fetchrow(FACTS_SQL, conv["conversation_id"])
    if row is None:
        raise NotFound("conversation_not_found")
    name = None
    if row["client_name_enc"] is not None:
        name = await vault.decrypt(
            "traveler", "display_name_enc", conv["traveler_id"], row["client_name_enc"], tenant_id=ctx.tenant_id
        )
    trip = None
    if row["trip_id"] is not None:
        trip = {
            "title": row["title"],
            "stage": row["stage"],
            "start_date": row["start_date"].isoformat() if row["start_date"] else None,
            "end_date": row["end_date"].isoformat() if row["end_date"] else None,
            "closed": row["closed"],
        }
    return {"facts": {"client_name": name, "trip": trip}, "can_reply": _can_reply(ctx, conv, row)}


async def conversation_messages(ctx: TenantContext, vault: Vault, conversation_id: uuid.UUID) -> dict[str, Any]:
    conv = await _conversation(ctx, conversation_id)
    out = []
    for r in await ctx.conn.fetch(MESSAGES_SQL, conversation_id, ctx.member_id):
        mid = r["message_id"]
        to_raw = await _open(vault, mid, "to_enc", r["to_enc"])
        out.append(
            {
                "message_id": str(mid),
                "direction": r["direction"],
                "status": r["status"],
                "sender_kind": r["sender_kind"],
                "author_member_id": str(r["author_member_id"]) if r["author_member_id"] else None,
                "subject": await _open(vault, mid, "subject_enc", r["subject_enc"]),
                "text": await _open(vault, mid, "body_enc", r["body_enc"]),
                "html": await _open(vault, mid, "body_html_enc", r["body_html_enc"]),
                "from": await _open(vault, mid, "from_enc", r["from_enc"]),
                "to": json.loads(to_raw) if to_raw else [],
                "attachments": [str(a) for a in r["attachments"] or []],
                "attachment_notes": list(r["attachment_notes"] or []),
                "failure_code": r["failure_code"],
                "imported": r["imported"],
                "match_method": r["match_method"],
                "occurred_at": _iso(r["occurred_at"]),
                "sent_at": _iso(r["sent_at"]),
                "updated_at": _iso(r["updated_at"]),
            }
        )
    pane = await _facts(ctx, vault, conv)
    named = ("display_name",) if pane["facts"]["client_name"] is not None else ()
    ctx.audit(
        "view",
        "allowed",
        "conversation",
        str(conversation_id),
        fields=("subject", "body", "from", "to", *named),
        object_ids=tuple(m["message_id"] for m in out),
    )
    result: dict[str, Any] = {
        "conversation_id": str(conversation_id),
        "trip_id": str(conv["trip_id"]) if conv["trip_id"] else None,
        "traveler_id": str(conv["traveler_id"]) if conv["traveler_id"] else None,
        "channel": conv["channel"],
        "agency_supplier_id": str(conv["agency_supplier_id"]) if conv.get("agency_supplier_id") else None,
        "messages": out,
        **pane,
    }
    if conv["channel"] in ("sms", "whatsapp"):
        # AA-958: each text message's delivery state; the WhatsApp window and the client's opt-out.
        delivery = {
            r["message_id"]: r for r in await ctx.conn.fetch(DELIVERY_SQL, [uuid.UUID(m["message_id"]) for m in out])
        }
        for m in out:
            d = delivery.get(uuid.UUID(m["message_id"]))
            m["delivery"] = (
                {
                    "template": d["content_sid"],
                    "status": d["provider_status"],
                    "error_code": d["error_code"],
                    "status_at": _iso(d["status_at"]),
                }
                if d is not None
                else None
            )
        result["window_until"] = _iso(conv.get("wa_window_expires_at"))
        result["opted_out_at"] = _iso(conv.get("opted_out_at"))
    return result


async def link(
    ctx: TenantContext, conversation_id: uuid.UUID, traveler_id: uuid.UUID, trip_id: uuid.UUID | None
) -> dict[str, Any]:
    conv = await _conversation(ctx, conversation_id)
    if conv["traveler_id"] is not None and conv["traveler_id"] != traveler_id:
        raise Conflict("already_linked", "this conversation already belongs to a client")
    if conv["trip_id"] is not None and trip_id is not None and conv["trip_id"] != trip_id:
        raise Conflict("already_linked", "this conversation already belongs to a trip")
    if not await ctx.conn.fetchval(TRAVELER_SQL, traveler_id):
        raise NotFound("traveler_not_found")
    if trip_id is not None and await ctx.conn.fetchrow(TRIP_SQL, trip_id) is None:
        raise NotFound("trip_not_found")
    if await ctx.conn.fetchval(LINK_SQL, conversation_id, traveler_id, trip_id) is None:
        raise NotFound("conversation_not_found")  # AA-1336: someone moved it to the trash a moment ago
    ctx.audit("conversation_link", "allowed", "conversation", str(conversation_id))
    return {
        "conversation_id": str(conversation_id),
        "traveler_id": str(traveler_id),
        "trip_id": str(trip_id) if trip_id else None,
    }


# ── drafts, send, undo ───────────────────────────────────────────────────────────────────────────


async def _target(ctx: TenantContext, conversation_id: uuid.UUID | None, trip_id: uuid.UUID | None) -> uuid.UUID:
    if conversation_id is not None:
        conv = await _conversation(ctx, conversation_id)
        if conv["channel"] != "email":  # AA-958: SMS / WhatsApp go through POST /messaging/messages
            raise Invalid("channel_mismatch", "this conversation is an SMS / WhatsApp conversation")
        return conv["conversation_id"]
    if trip_id is None:
        raise Invalid("target_required", "a conversation or a trip")
    if await ctx.conn.fetchrow(TRIP_SQL, trip_id) is None:
        raise NotFound("trip_not_found")
    lead = await ctx.conn.fetchval(LEAD_SQL, trip_id)
    if lead is None:
        raise Conflict("no_lead_traveller", "the trip has no lead traveller to write to")
    return await threads.conversation_for(ctx, trip_id, lead)


async def save_draft(
    ctx: TenantContext,
    vault: Vault,
    draft_id: uuid.UUID,
    *,
    conversation_id: uuid.UUID | None,
    trip_id: uuid.UUID | None,
    subject: str | None,
    body: str | None,
) -> dict[str, Any]:
    subject_text = _text(subject, MAX_SUBJECT, "subject_too_long")
    body_text = _text(body, MAX_BODY, "body_too_long")
    subject_enc = (
        await vault.encrypt("message", "subject_enc", draft_id, subject_text, purpose=PURPOSE) if subject_text else None
    )
    body_enc = await vault.encrypt("message", "body_enc", draft_id, body_text, purpose=PURPOSE) if body_text else None
    mailbox = await ctx.conn.fetchval(SENDING_MAILBOX_SQL, ctx.member_id)
    row = await ctx.conn.fetchrow(DRAFT_SQL, draft_id)
    if row is None:
        target = await _target(ctx, conversation_id, trip_id)
        try:
            async with ctx.conn.transaction():
                updated = await ctx.conn.fetchval(
                    INSERT_DRAFT_SQL, draft_id, target, mailbox, ctx.member_id, subject_enc, body_enc
                )
        except asyncpg.UniqueViolationError:
            raise Conflict("draft_id_taken") from None
        return {
            "message_id": str(draft_id),
            "conversation_id": str(target),
            "status": "draft_autosaved",
            "updated_at": _iso(updated),
        }
    if row["author_member_id"] != ctx.member_id or row["status"] != "draft_autosaved":
        raise Conflict("not_a_draft", "only the author's own draft is edited")
    await _conversation(ctx, row["conversation_id"])  # AA-1336: no autosave into a thread that is in the trash
    updated = await ctx.conn.fetchval(UPDATE_DRAFT_SQL, draft_id, subject_enc, body_enc, mailbox)
    return {
        "message_id": str(draft_id),
        "conversation_id": str(row["conversation_id"]),
        "status": "draft_autosaved",
        "updated_at": _iso(updated),
    }


async def discard_draft(ctx: TenantContext, draft_id: uuid.UUID) -> dict[str, Any]:
    row = await ctx.conn.fetchrow(DRAFT_SQL, draft_id)
    if row is None:
        raise NotFound("draft_not_found")
    if row["author_member_id"] != ctx.member_id or row["status"] != "draft_autosaved":
        raise Conflict("not_a_draft", "only the author's own draft is discarded")
    await ctx.conn.execute(DELETE_DRAFT_SQL, draft_id)
    return {"message_id": str(draft_id), "status": "discarded"}


async def send(
    ctx: TenantContext,
    vault: Vault,
    message_id: uuid.UUID,
    *,
    conversation_id: uuid.UUID | None,
    trip_id: uuid.UUID | None,
    subject: str | None,
    body: str | None,
) -> dict[str, Any]:
    if not (body or "").strip():
        raise Invalid("body_required", "write a message first")
    draft = await save_draft(
        ctx, vault, message_id, conversation_id=conversation_id, trip_id=trip_id, subject=subject, body=body
    )
    conv = await _conversation(ctx, uuid.UUID(draft["conversation_id"]))
    subject_traveler = conv["traveler_id"]
    if conv.get("agency_supplier_id") is not None:
        # AA-1069: a supplier request thread: the mail goes to the supplier's own address (read at send time); the
        # dispatch row names the trip's lead, so the gate drops it once the trip's client is trashed or archived.
        if not await ctx.conn.fetchval(SUPPLIER_EMAIL_SQL, conv["agency_supplier_id"]):
            raise Conflict("supplier_no_email", "add the supplier's e-mail in Suppliers first")
        subject_traveler = await ctx.conn.fetchval(LEAD_SQL, conv["trip_id"])
        if subject_traveler is None:
            raise Conflict("no_lead_traveller", "the trip has no lead traveller yet")
    elif subject_traveler is None:
        raise Conflict("conversation_unmatched", "link the conversation to a client first")
    owner = (await ctx.conn.fetchrow(TRIP_SQL, conv["trip_id"]))["owner_member_id"] if conv["trip_id"] else None
    require(
        ctx,
        Action.MESSAGE_SEND,
        object_kind="conversation",
        object_id=str(conv["conversation_id"]),
        assigned=owner is not None and owner == ctx.member_id,
    )
    row = await ctx.conn.fetchrow(DRAFT_SQL, message_id)
    if row["channel_account_id"] is None:
        raise Conflict("mailbox_not_connected", "connect a mailbox in Settings > Mailbox first")
    await ctx.conn.execute(QUEUE_SQL, message_id)
    queued = await dispatch.enqueue_message(
        ctx,
        traveler_id=subject_traveler,
        channel="email",
        purpose="transactional",
        origin="user_action",
        trip_id=conv["trip_id"],
        message_id=message_id,
    )
    ctx.audit("message_send", "allowed", "message", str(message_id))
    return {
        "message_id": str(message_id),
        "conversation_id": str(conv["conversation_id"]),
        "status": "queued",
        "dispatch_id": queued["dispatch_id"],
        "undo_until": queued["not_before"],
    }


async def undo(ctx: TenantContext, message_id: uuid.UUID) -> dict[str, Any]:
    row = await ctx.conn.fetchrow(DRAFT_SQL, message_id)
    if row is None:
        raise NotFound("message_not_found")
    if row["author_member_id"] != ctx.member_id:
        raise Forbidden("not_the_author", "only the member who sent it can undo it")
    if row["status"] == "draft_autosaved":  # undone already: the answer to the first Undo was lost on the way
        return {"message_id": str(message_id), "status": "draft_autosaved"}
    dispatch_id = await ctx.conn.fetchval(DISPATCH_OF_SQL, message_id)
    if dispatch_id is None or row["status"] != "queued":
        raise Conflict("already_dispatched", "the message has left the queue")
    await dispatch.undo(ctx, dispatch_id)
    await ctx.conn.execute(BACK_TO_DRAFT_SQL, message_id)
    ctx.audit("message_undo", "allowed", "message", str(message_id))
    return {"message_id": str(message_id), "status": "draft_autosaved"}


async def back_to_draft(ctx: TenantContext, message_id: uuid.UUID) -> dict[str, Any]:
    """A held or failed message back into the composer (to edit, or to give up on it)."""
    row = await ctx.conn.fetchrow(DRAFT_SQL, message_id)
    if row is None:
        raise NotFound("message_not_found")
    if row["author_member_id"] != ctx.member_id or row["status"] not in ("held_reconnect", "failed"):
        raise Conflict("not_held", "only the author's held or failed message goes back to a draft")
    await ctx.conn.execute(BACK_TO_DRAFT_SQL, message_id)
    return {"message_id": str(message_id), "status": "draft_autosaved"}


# ── saved replies ────────────────────────────────────────────────────────────────────────────────


async def saved_replies(ctx: TenantContext, vault: Vault) -> dict[str, Any]:
    items = []
    for r in await ctx.conn.fetch(REPLIES_SQL, ctx.member_id):
        items.append(
            {
                "saved_reply_id": str(r["saved_reply_id"]),
                "scope": "agency" if r["member_id"] is None else "own",
                "locale": r["locale"],
                "title": r["title"],
                "body": await vault.decrypt(
                    "saved_reply", "body_enc", r["saved_reply_id"], r["body_enc"], purpose=PURPOSE
                ),
                "updated_at": _iso(r["updated_at"]),
            }
        )
    return {"saved_replies": items}


def _reply_scope(ctx: TenantContext, scope: str) -> uuid.UUID | None:
    if scope == "agency":
        require(ctx, Action.WORKFLOW_EDIT, object_kind="saved_reply")
        return None
    return ctx.member_id


async def create_reply(
    ctx: TenantContext, vault: Vault, *, scope: str, locale: str, title: str, body: str
) -> dict[str, Any]:
    member = _reply_scope(ctx, scope)
    reply_id = uuid.uuid4()
    blob = await vault.encrypt(
        "saved_reply", "body_enc", reply_id, _text(body, 20_000, "body_too_long"), purpose=PURPOSE
    )
    await ctx.conn.execute(INSERT_REPLY_SQL, reply_id, member, locale, title.strip(), blob)
    ctx.audit("saved_reply_create", "allowed", "saved_reply", str(reply_id))
    return {"saved_reply_id": str(reply_id), "scope": scope}


async def _own_reply(ctx: TenantContext, reply_id: uuid.UUID) -> Any:
    row = await ctx.conn.fetchrow(REPLY_SQL, reply_id)
    if row is None:
        raise NotFound("saved_reply_not_found")
    if row["member_id"] is None:
        require(ctx, Action.WORKFLOW_EDIT, object_kind="saved_reply", object_id=str(reply_id))
    elif row["member_id"] != ctx.member_id:
        raise NotFound("saved_reply_not_found")
    return row


async def update_reply(
    ctx: TenantContext, vault: Vault, reply_id: uuid.UUID, *, locale: str | None, title: str | None, body: str | None
) -> dict[str, Any]:
    await _own_reply(ctx, reply_id)
    blob = (
        await vault.encrypt("saved_reply", "body_enc", reply_id, _text(body, 20_000, "body_too_long"), purpose=PURPOSE)
        if body is not None
        else None
    )
    await ctx.conn.execute(UPDATE_REPLY_SQL, reply_id, locale, title.strip() if title else None, blob)
    return {"saved_reply_id": str(reply_id)}


async def delete_reply(ctx: TenantContext, reply_id: uuid.UUID) -> dict[str, Any]:
    await _own_reply(ctx, reply_id)
    await ctx.conn.execute(DELETE_REPLY_SQL, reply_id)
    ctx.audit("saved_reply_delete", "allowed", "saved_reply", str(reply_id))
    return {"saved_reply_id": str(reply_id), "status": "deleted"}
