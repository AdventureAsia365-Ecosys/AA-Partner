"""The Inbox: every conversation of the agency in one list, newest first (AA-1333).

- **Views**: ``all``, ``needs_reply``, ``unmatched``; ``mine`` (the trip's owner is me; without a trip, the client's
  owner; an unmatched thread is nobody's) and ``channel`` narrow any of them. Keyset pages (``next_cursor``).
- **Needs reply** is computed, never stored: the client (or supplier) wrote after the newest reply. A reply is an
  outbound message that is queued or sent and either has an author or is a copy of a mail the agency sent from its own
  mailbox (``match_method`` other than ``compose``). Campaign, workflow and portal mails have neither, so they do not
  hide a waiting client. Imported history never waits for a reply, and nor does a thread whose client texted STOP.
  ``waiting_since`` is the first message without a reply.
- **Left out**: sales-partner threads (as in the older lists), and a thread whose trip or client is in the trash.
- **Shown**: a linked thread shows the client's name and the trip, never an address or any text. An unmatched thread
  keeps its sender, subject and preview (AA-1129), with its own ``list_view`` event.
"""

from __future__ import annotations

import datetime as dt
import uuid
from typing import Any, Literal

from app.audit_log import decode_cursor, encode_cursor
from app.mail import conversations
from app.tenancy import TenantContext
from app.vault import Vault

View = Literal["all", "needs_reply", "unmatched"]
Channel = Literal["email", "sms", "whatsapp"]

# The rule of "needs reply" for a conversation ``{c}``: when its first message without a reply came in, else NULL.
WAITING_SINCE = """(
        SELECT min(q.occurred_at)
          FROM crm.message q
         WHERE q.tenant_id = {c}.tenant_id AND q.conversation_id = {c}.conversation_id AND {c}.opted_out_at IS NULL
           AND q.direction = 'in' AND NOT q.imported AND q.deleted_at IS NULL
           AND q.occurred_at > coalesce((
                 SELECT max(r.occurred_at)
                   FROM crm.message r
                  WHERE r.tenant_id = {c}.tenant_id AND r.conversation_id = {c}.conversation_id
                    AND r.direction = 'out' AND r.deleted_at IS NULL
                    AND r.status NOT IN ('draft_autosaved', 'failed', 'held_reconnect')
                    AND (r.author_member_id IS NOT NULL OR r.match_method <> 'compose')), '-infinity'))"""
# The page is chosen first (``page``); the counts and the wait are read for its rows only. The other views never pay for
# the rule on the whole agency. Every value is a bind parameter; only the constant above is put into the text.
INBOX_SQL = """
WITH page AS MATERIALIZED (
    SELECT c.tenant_id, c.conversation_id, c.trip_id, c.traveler_id, c.channel, c.last_message_at, c.opted_out_at,
           c.agency_supplier_id, t.title AS trip_title, t.stage AS trip_stage, t.start_date AS trip_start_date,
           p.display_name_enc AS client_name_enc
      FROM crm.conversation c
      LEFT JOIN crm.trip t ON t.trip_id = c.trip_id
      LEFT JOIN crm.traveler p ON p.traveler_id = c.traveler_id
     WHERE c.deleted_at IS NULL AND c.sales_partner_id IS NULL
       AND (c.trip_id IS NULL OR t.deleted_at IS NULL)
       AND (c.traveler_id IS NULL OR p.deleted_at IS NULL)
       AND ($1::text <> 'unmatched'
            OR (c.trip_id IS NULL AND c.traveler_id IS NULL AND c.agency_supplier_id IS NULL))
       AND ($2::uuid IS NULL OR CASE WHEN c.trip_id IS NOT NULL THEN t.owner_member_id ELSE p.owner_member_id END = $2)
       AND ($3::text IS NULL OR c.channel = $3)
       AND ($4::timestamptz IS NULL OR (c.last_message_at, c.conversation_id) < ($4, $5::uuid))
       AND ($1::text <> 'needs_reply' OR <waiting c> IS NOT NULL)
     ORDER BY c.last_message_at DESC, c.conversation_id DESC
     LIMIT $6
)
SELECT page.*, <waiting page> AS waiting_since,
       (SELECT s.name FROM crm.agency_supplier s
         WHERE s.agency_supplier_id = page.agency_supplier_id) AS supplier_name,
       (SELECT count(*) FROM crm.message m WHERE m.conversation_id = page.conversation_id
           AND m.status <> 'draft_autosaved' AND m.deleted_at IS NULL)::int AS message_count,
       (SELECT count(*) FROM crm.message m WHERE m.conversation_id = page.conversation_id
           AND m.status = 'held_reconnect')::int AS held_count,
       (SELECT m.direction FROM crm.message m WHERE m.conversation_id = page.conversation_id
           AND m.status <> 'draft_autosaved' AND m.deleted_at IS NULL
         ORDER BY m.occurred_at DESC LIMIT 1) AS last_direction
  FROM page
 ORDER BY page.last_message_at DESC, page.conversation_id DESC
""".replace("<waiting c>", WAITING_SINCE.format(c="c")).replace("<waiting page>", WAITING_SINCE.format(c="page"))


async def _client_names(ctx: TenantContext, vault: Vault, rows: list[Any]) -> dict[uuid.UUID, str]:
    """Each client's name, opened once however many threads they have on the page."""
    names: dict[uuid.UUID, str] = {}
    for r in rows:
        client = r["traveler_id"]
        if client is not None and client not in names and r["client_name_enc"] is not None:
            names[client] = await vault.decrypt(
                "traveler", "display_name_enc", client, r["client_name_enc"], tenant_id=ctx.tenant_id
            )
    return names


def _date(value: dt.date | None) -> str | None:
    return value.isoformat() if value is not None else None


async def list_inbox(
    ctx: TenantContext,
    vault: Vault,
    *,
    view: View,
    mine: bool = False,
    channel: Channel | None = None,
    cursor: str | None = None,
    limit: int = 50,
) -> dict[str, Any]:
    size = max(1, min(limit, conversations.MAX_LIST))
    at, after = decode_cursor(cursor) if cursor else (None, None)
    found = await ctx.conn.fetch(INBOX_SQL, view, ctx.member_id if mine else None, channel, at, after, size + 1)
    rows = found[:size]
    names = await _client_names(ctx, vault, rows)
    items = [
        conversations.list_item(r)
        | {
            "needs_reply": r["waiting_since"] is not None,
            "waiting_since": _date(r["waiting_since"]),
            "client_name": names.get(r["traveler_id"]),
            "trip": {
                "title": r["trip_title"],
                "stage": r["trip_stage"],
                "start_date": _date(r["trip_start_date"]),
            }
            if r["trip_id"]
            else None,
        }
        for r in rows
    ]
    if names:  # the event names the clients whose names the page showed (design §4.4), like the pipeline board
        ctx.audit("list_view", "allowed", "traveler", fields=("display_name",), object_ids=tuple(str(i) for i in names))
    else:
        ctx.audit("list_view", "allowed", "conversation", object_ids=tuple(i["conversation_id"] for i in items))
    unmatched = [i for i in items if i["unmatched"]]
    if unmatched:
        await conversations.add_previews(ctx, vault, unmatched)
    last = rows[-1] if len(found) > size else None
    return {
        "conversations": items,
        "next_cursor": encode_cursor(last["last_message_at"], last["conversation_id"]) if last else None,
    }
