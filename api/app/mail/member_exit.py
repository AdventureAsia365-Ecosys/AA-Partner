"""A member who leaves the agency stops sending mail (AA-1441, mail audit 17/12).

Removing a member (``app.members.team.remove_member``), the CIS feed deactivating one
(``app.cis.membership_feed``) or AA support deactivating one (``app.members.recovery``) calls
:func:`disconnect_member` in the transaction that disables the member: the member's own mailbox
(``crm.channel_account.member_id``) is set ``disconnected`` and every mail credential of the member is deleted, so the
stored tokens are gone and nothing can send or refresh with them (the mailbox row stays as history, like Settings >
Mailbox Disconnect). One ``mailbox_disconnect`` audit event with the reason, which the owner reads in the access log.

The mail paths do not rely on this alone: the sender (:mod:`app.mail.sender`) fails a message of a member mailbox whose
member is not active (``member_inactive``), the automatic mail of workflows, the client portal and the sales partner
pages pick the agency mailbox instead, and the forward-in ingest no longer counts the address as the agency's own.

The provider grant itself (Google / Microsoft consent) is not revoked here: the member revokes it in their own account;
without the stored refresh token AA cannot use it.

This module imports nothing of :mod:`app.mail` or :mod:`app.members` (both import it).
"""

from __future__ import annotations

import uuid

from app.tenancy import AnyContext

# The integration_credential providers of a mailbox (app.mail.mailbox re-exports this tuple).
MAIL_PROVIDERS = ("google", "microsoft", "smtp")

MEMBER_MAILBOX_SQL = "SELECT channel_account_id FROM crm.channel_account WHERE member_id = $1"
DISCONNECT_SQL = """
UPDATE crm.channel_account SET status = 'disconnected', last_token_check_at = now()
 WHERE channel_account_id = $1 AND status <> 'disconnected'
RETURNING channel_account_id
"""
DELETE_MEMBER_CREDENTIALS_SQL = """
DELETE FROM crm.integration_credential WHERE member_id = $1 AND provider = ANY($2::text[])
RETURNING integration_credential_id
"""


async def disconnect_member(ctx: AnyContext, member_id: uuid.UUID, *, reason: str) -> bool:
    """The member's own mailbox stops sending: ``disconnected``, their mail credentials deleted. True when something
    changed (the mailbox was still connected or a credential was left; then one ``mailbox_disconnect`` audit event);
    False when there was nothing to disconnect (no mailbox, or already disconnected without credentials)."""
    mailbox = await ctx.conn.fetchval(MEMBER_MAILBOX_SQL, member_id)
    newly = mailbox is not None and await ctx.conn.fetchval(DISCONNECT_SQL, mailbox) is not None
    deleted = await ctx.conn.fetch(DELETE_MEMBER_CREDENTIALS_SQL, member_id, list(MAIL_PROVIDERS))
    if not newly and not deleted:
        return False
    ctx.audit(
        "mailbox_disconnect",
        "allowed",
        "channel_account",
        str(mailbox) if mailbox is not None else None,
        reason=reason,
        object_ids=(f"member:{member_id}",),
    )
    return True
