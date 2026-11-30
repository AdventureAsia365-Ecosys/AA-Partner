"""The audit context of a Content studio member's read in one CIS tenant (AA-1189 D1, the studio's AA prices page).

Kept beside :mod:`app.cis.studio_member` (not in :mod:`app.tenancy`, which is at its size ceiling) and built from the
tenancy's own pieces (the agency status read and the audit writer), like :mod:`app.campaigns.link_tx`. Listed in the
DB modules of ``tests/unit/test_code_rules.py``; only :mod:`app.routers.studio_aa_prices` may open it.

- ``app.tenant_id`` = the tenant, ``app.actor`` = ``studio-member:<CIS membership id>`` (audit actor kind ``user``).
  The caller has already checked the studio membership with CIS; there may be no ``crm.member`` row, so this is never a
  ``member:`` actor. Nothing of the agency is read or written but its status and its audit.
- Like :func:`app.tenancy.membership_feed_tx` it refuses no agency status: ``ctx.status`` is the agency's status,
  ``None`` when the CRM has no (untrashed) agency with that id (a Content-only agency, the usual case). The queued audit
  events are written when the block ends normally, only when the agency exists (``crm.audit_event`` references it); the
  caller logs the view otherwise. An exception rolls everything back.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass

import asyncpg

from app.audit import AuditEvent, current_request_id
from app.tenancy import TENANT_SQL, SystemContext, _write_audit

STUDIO_MEMBER_ACTOR_PREFIX = "studio-member:"
ACTOR_KIND = "user"  # a person of the agency (its Content studio member), not AA and not a job


@dataclass(frozen=True)
class StudioMemberContext(SystemContext):
    """A :class:`app.tenancy.SystemContext` whose audit events name the studio member as a ``user``."""

    def audit(
        self,
        action: str,
        outcome: str,
        object_kind: str,
        object_id: str | None = None,
        *,
        fields: tuple[str, ...] = (),
        reason: str | None = None,
        object_ids: tuple[str, ...] = (),
    ) -> AuditEvent:
        event = AuditEvent(
            actor_kind=ACTOR_KIND,
            actor_ref=self.actor,
            action=action,
            outcome=outcome,
            object_kind=object_kind,
            object_id=object_id,
            fields=tuple(fields),
            reason=reason,
            request_id=current_request_id(),
            object_ids=tuple(object_ids),
        )
        self.audit_events.append(event)
        return event


@asynccontextmanager
async def studio_member_tx(
    pool: asyncpg.Pool, tenant_id: uuid.UUID, *, membership_id: uuid.UUID
) -> AsyncIterator[StudioMemberContext]:
    """One transaction in ``tenant_id`` as the studio member ``membership_id`` (see the module docstring)."""
    if not isinstance(tenant_id, uuid.UUID) or not isinstance(membership_id, uuid.UUID):
        raise TypeError("tenant_id and membership_id must be UUIDs")
    actor = f"{STUDIO_MEMBER_ACTOR_PREFIX}{membership_id}"
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute("SELECT set_config('app.tenant_id', $1, true)", str(tenant_id))
        status = await conn.fetchval(TENANT_SQL, tenant_id)
        await conn.execute("SELECT set_config('app.actor', $1, true)", actor)
        ctx = StudioMemberContext(conn=conn, tenant_id=tenant_id, actor=actor, status=status)
        yield ctx
        if status is not None:
            await _write_audit(ctx, ctx.audit_events)
