"""Blocked senders of unmatched e-mail (AA-1336): an owner or agent blocks the sender of a conversation that belongs to
nobody, and the ingest (:mod:`app.mail.ingest`) stores nothing from that address any more.

- **Block** starts from an unmatched e-mail conversation: the address is the From of its latest inbound message (what
  the inbox shows). The conversation goes to the trash in the same transaction, so a legal hold refuses the whole call.
  A repeat keeps the first row. SMS / WhatsApp numbers are not blocked here (the STOP / START handling must see them).
- **A client is never blocked**: 409 ``sender_is_client`` while a live client has the address; for a client added after
  the block, and for mail that answers a stored message or names a trip, the ingest ignores the block
  (:data:`IS_BLOCKED_SQL` runs only for mail that would be unmatched).
- **Unblock** deletes the row. Mail dropped in the meantime is not brought back (the agency's own mailbox has it).

``crm.blocked_sender`` keeps the blind index of the address (the traveller e-mail index, as ``crm.message.from_bidx``)
and the address sealed under the vault DEK, shown in the list to the roles that may unblock.
"""

from __future__ import annotations

import uuid
from typing import Any

from app.errors import Conflict, Forbidden, NotFound
from app.lifecycle import trash
from app.tenancy import TenantContext
from app.vault import Vault

ROLES = frozenset({"owner", "agent"})  # who may delete an unmatched conversation (app.lifecycle.trash KINDS)
MAX_PAGE = 100  # technical-constant: rows of one page of the list, every row is reachable by offset

CONVERSATION_SQL = """
SELECT channel, num_nonnulls(trip_id, traveler_id, agency_supplier_id, sales_partner_id) > 0 AS linked
  FROM crm.conversation WHERE conversation_id = $1 AND deleted_at IS NULL FOR UPDATE
"""
# The same message the Unmatched inbox takes its sender from (app.mail.conversations LATEST_IN_SQL).
SENDER_SQL = """
SELECT message_id, from_bidx, from_enc FROM crm.message
 WHERE conversation_id = $1 AND direction = 'in' AND deleted_at IS NULL
 ORDER BY occurred_at DESC, message_id DESC
 LIMIT 1
"""
IS_CLIENT_SQL = "SELECT 1 FROM crm.traveler WHERE email_bidx = $1 AND deleted_at IS NULL LIMIT 1"
ENSURE_SETTINGS_SQL = "INSERT INTO crm.tenant_settings DEFAULT VALUES ON CONFLICT (tenant_id) DO NOTHING"
# DO UPDATE, not DO NOTHING: it returns the row that is already there, also when it was committed a moment ago.
BLOCK_SQL = """
INSERT INTO crm.blocked_sender (blocked_sender_id, sender_bidx, sender_enc) VALUES ($1, $2, $3)
ON CONFLICT ON CONSTRAINT blocked_sender_once_uq DO UPDATE SET sender_bidx = EXCLUDED.sender_bidx
RETURNING blocked_sender_id
"""
UNBLOCK_SQL = "DELETE FROM crm.blocked_sender WHERE blocked_sender_id = $1 RETURNING blocked_sender_id"
COUNT_SQL = "SELECT count(*) FROM crm.blocked_sender WHERE deleted_at IS NULL"
LIST_SQL = """
SELECT blocked_sender_id, sender_enc, created_at FROM crm.blocked_sender WHERE deleted_at IS NULL
 ORDER BY created_at DESC, blocked_sender_id
 LIMIT $1 OFFSET $2
"""
# For the ingest: blocked, and no live client has the address (two clients that share one are not matched by the
# sender step, so their mail reaches this question).
IS_BLOCKED_SQL = """
SELECT 1 FROM crm.blocked_sender b
 WHERE b.sender_bidx = $1 AND b.deleted_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM crm.traveler t WHERE t.email_bidx = $1 AND t.deleted_at IS NULL)
"""


def _allowed(ctx: TenantContext, action: str, kind: str, object_id: uuid.UUID | None) -> None:
    if ctx.member_role not in ROLES:
        ctx.audit(action, "denied", kind, str(object_id) if object_id else None, reason="not_allowed_for_role")
        raise Forbidden("not_allowed_for_role", "your role cannot manage blocked senders")


async def block(ctx: TenantContext, vault: Vault, conversation_id: uuid.UUID) -> dict[str, Any]:
    _allowed(ctx, "sender_block", "conversation", conversation_id)
    conv = await ctx.conn.fetchrow(CONVERSATION_SQL, conversation_id)
    if conv is None:
        raise NotFound("conversation_not_found")
    if conv["linked"]:
        ctx.audit("sender_block", "denied", "conversation", str(conversation_id), reason="conversation_linked")
        raise Conflict("conversation_linked", "this conversation belongs to a client, a trip or a partner")
    if conv["channel"] != "email":
        ctx.audit("sender_block", "denied", "conversation", str(conversation_id), reason="channel_not_supported")
        raise Conflict("channel_not_supported", "only e-mail senders can be blocked")
    mail = await ctx.conn.fetchrow(SENDER_SQL, conversation_id)
    if mail is None or mail["from_bidx"] is None or mail["from_enc"] is None:
        ctx.audit("sender_block", "denied", "conversation", str(conversation_id), reason="sender_unknown")
        raise Conflict("sender_unknown", "the latest mail names no usable sender")
    if await ctx.conn.fetchval(IS_CLIENT_SQL, mail["from_bidx"]):
        ctx.audit("sender_block", "denied", "conversation", str(conversation_id), reason="sender_is_client")
        raise Conflict("sender_is_client", "a client has this address; link the conversation instead")
    address = await vault.decrypt("message", "from_enc", mail["message_id"], mail["from_enc"], purpose="mail")
    new_id = uuid.uuid4()
    await ctx.conn.execute(ENSURE_SETTINGS_SQL)
    row_id = await ctx.conn.fetchval(
        BLOCK_SQL, new_id, mail["from_bidx"], await vault.encrypt("blocked_sender", "sender_enc", new_id, address)
    )
    ctx.audit("sender_block", "allowed", "blocked_sender", str(row_id), fields=("from",))
    trashed = await trash.move_to_trash(ctx, "conversation", conversation_id)
    return {
        "blocked_sender_id": str(row_id),
        "sender": address,
        "already_blocked": row_id != new_id,
        "conversation_id": str(conversation_id),
        "purge_after": trashed["purge_after"],
    }


async def list_blocked(ctx: TenantContext, vault: Vault, *, limit: int, offset: int) -> dict[str, Any]:
    _allowed(ctx, "list_view", "blocked_sender", None)
    items = [
        {
            "blocked_sender_id": str(r["blocked_sender_id"]),
            "sender": await vault.decrypt("blocked_sender", "sender_enc", r["blocked_sender_id"], r["sender_enc"]),
            "blocked_at": r["created_at"].isoformat(),
        }
        for r in await ctx.conn.fetch(LIST_SQL, limit, offset)
    ]
    ctx.audit(
        "list_view",
        "allowed",
        "blocked_sender",
        fields=("from",),
        object_ids=tuple(i["blocked_sender_id"] for i in items),
    )
    return {"blocked_senders": items, "total": int(await ctx.conn.fetchval(COUNT_SQL) or 0)}


async def unblock(ctx: TenantContext, blocked_sender_id: uuid.UUID) -> dict[str, Any]:
    _allowed(ctx, "sender_unblock", "blocked_sender", blocked_sender_id)
    if await ctx.conn.fetchval(UNBLOCK_SQL, blocked_sender_id) is None:
        raise NotFound("blocked_sender_not_found")
    ctx.audit("sender_unblock", "allowed", "blocked_sender", str(blocked_sender_id))
    return {"blocked_sender_id": str(blocked_sender_id), "unblocked": True}
