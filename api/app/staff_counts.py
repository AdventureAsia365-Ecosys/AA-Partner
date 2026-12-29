"""The counts of the staff Today page over every agency, in one database call (AA-1340, crm-116
``crm.staff_today_counts``).

Two round trips whatever the number of agencies: the agency registry (crm-007; ``crm.tenant`` is FORCE RLS), then the
function. It is SECURITY INVOKER: it runs as ``crm_app`` under RLS, sets ``app.tenant_id`` for one agency at a time as
:func:`app.tenancy.staff_tx` and :func:`app.tenancy.ops_tx` do, and puts the setting back. The transaction here sets no
tenant and is read-only, so the call can write nothing, an audit event included.

Where the gates of those two contexts are now:

- the staff sub is a WORKFORCE id: :func:`app.tenancy.staff_actor`, here (403 ``staff_identity_invalid``);
- the group: the caller of :func:`read` says which surfaces the person holds; the others get an empty status list, which
  opens nothing;
- the agency's status per surface: ``OPS_STATUSES`` and ``STAFF_STATUSES``, passed in and applied by the function;
- the trash and the Dev-only E2E identity (synthetic, never the pilot): in the function.

An agency that a gate refuses has no row. Counts and times only; :mod:`app.ops_release.staff` and
:mod:`app.support.sessions` add them up. The ``WHERE`` texts of the function are those of the lists
(``tests/unit/test_aa1340_counts_where.py``). This module is on the DB access lint's list
(``tests/unit/test_code_rules.py``).
"""

from __future__ import annotations

import asyncpg

from app import platform_settings as ps
from app.audit_export import registry
from app.auth.route_guard import Caller
from app.ops_release import build, service
from app.tenancy import OPS_STATUSES, STAFF_STATUSES, staff_actor

COUNTS_SQL = "SELECT * FROM crm.staff_today_counts($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)"


async def read(pool: asyncpg.Pool, caller: Caller, *, ops: bool, grants: bool) -> list[asyncpg.Record]:
    """One row per agency the caller may see. ``ops`` adds the ops counts, ``grants`` the grants nobody has started on;
    the caller's own live sessions are always counted."""
    staff_actor("support", caller)
    agencies = [a.tenant_id for a in await registry.agencies(pool)]
    async with pool.acquire() as conn, conn.transaction(readonly=True):
        return await conn.fetch(
            COUNTS_SQL,
            agencies,
            list(OPS_STATUSES) if ops else [],
            list(STAFF_STATUSES["breakglass"]),  # the wider of the two kinds; which sessions are usable: sessions.py
            list(STAFF_STATUSES["support"]) if grants else [],
            caller.iss,
            caller.sub,
            caller.e2e_synthetic_only,
            service.T21_DAYS,
            int(ps.get(ps.STAFF_BOARD_PAST_DAYS)),
            build.DEFAULT_TZ,
        )
