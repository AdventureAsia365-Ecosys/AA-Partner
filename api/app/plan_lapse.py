"""The CRM plan lapse (AA-1189 slice D6, S295 pricing audit decision D6): an agency whose CRM plan ended keeps the CRM
for a grace period, then the agency API refuses it (403 ``crm_not_entitled``).

Where the end comes from: ``crm_entitlement_pull`` (:mod:`app.cis.entitlement_feed`) projects the agency's CIS crm
subscription into ``crm.tenant_entitlement``: plan core / pro while it is live (trialing, active, past_due), else free,
and since crm-091 ``crm_lapsed_at`` = the moment the projection saw a projected live plan become free (kept while the
plan stays free; cleared, by the projection and by the crm-091 trigger, when the plan is live again). An agency that
never had a projected live plan never lapses: one never projected (``projected_at`` NULL, the adoption guard: the L1
console's agencies), one seeded without a CIS crm subscription, a row created free on its first projection. There was
no backfill.

The request path never calls CIS: :func:`read` is one read of the agency's own projection on the request's connection
(RLS: the context's agency). So when CIS cannot be reached the last projection stands (the pattern of the CIS part of
``crm.tenant.status``): a known lapse stays enforced, a live plan stays open, and a renewal reaches the CRM with the
pull's next run (a CIS event within its 2-minute slot, every agency at the hourly reconcile).

States (:class:`Lapse`): ``grace`` while ``now < crm_lapsed_at + crm.plan.lapse_grace_days`` (the agency works as
before; ``/crm/v1/me`` carries ``plan_lapse`` so the web shows a banner), ``ended`` after it. ``tenant_tx()`` refuses an
``ended`` agency on every route except the few that pass ``lapsed_ok=True`` (:data:`EXEMPT_ROUTES`, kept equal to the
code by ``tests/unit/test_aa1189_plan_lapse.py``): the session bootstrap, the sign-in, password-change and
authenticator-reset records (and the owner's authenticator reset of a member, AA-1397), the agency's data export and
data-request log, leaving AA Partner, asking Adventure Asia for the CRM again, a client's erasure, and listing and
disconnecting a member's own calendars. Staff, ops, public and webhook routes never open ``tenant_tx()``; the Content
studio's own routes do not either, but its Calendar card relays to the CRM's calendar routes: past the grace period it
still lists the member's calendars and disconnects them, and a new connection is refused. The pilot agency never lapses.

Jobs and feeds (:func:`guard_job`, :func:`blocked`): the tenant-scoped jobs that act outward or spend money skip an
agency past its grace period (a ``denied`` audit event, normally once per agency, job kind and UTC day; no retry):
workflow tick and run, campaign tick, task digest, calendar push (a disconnect still removes the token), mail ingest
(the forwarded copy is dropped; the agency's own mailbox keeps the original) and history import (the import fails
``crm_not_entitled``), Trip planner price publish (the agency's prices are hidden, as for a locked agency). The ICS
calendar feed answers 404 ``feed_not_found``. Other jobs (Booking sync, intake processing, retention, exports,
offboarding) keep running.

Both values are admin-editable settings (crm-092), for every agency or for one: ``crm.plan.lapse_grace_days`` (int days,
default 7) and ``crm.plan.renew_message`` ({en, vi}).
"""

from __future__ import annotations

import datetime as dt
import uuid
from dataclasses import dataclass
from typing import Any

from app import platform_settings as ps
from app.errors import Forbidden

CRM_NOT_ENTITLED = "crm_not_entitled"
GRACE = "grace"
ENDED = "ended"

# The pilot agency (crm.tenant.is_pilot, root ADR 0019 d16) never lapses, as the clean-up paths never touch it.
LAPSE_SQL = """
SELECT e.crm_lapsed_at, now() AS db_now
  FROM crm.tenant_entitlement e
  JOIN crm.tenant t ON t.tenant_id = e.tenant_id
 WHERE e.deleted_at IS NULL AND e.plan = 'free' AND e.projected_at IS NOT NULL AND e.crm_lapsed_at IS NOT NULL
   AND NOT t.is_pilot
"""

# The agency routes an agency whose CRM plan ended (past the grace period) still reaches: (method, path under
# /crm/v1). Why each one:
#   GET  /me                 the session bootstrap: the web reads plan_lapse here to show the "plan ended" page, and the
#                            Content studio's app switcher reads crm_entitled (a 403 would read as "no CRM member");
#   POST /audit/sign-in      the record that a member opened the agency (the access log stays complete);
#   /data/*                  the agency's portability exports (agency or one client) and the data-request log: the
#                            agency is the controller and must still take its data out and answer its clients;
#   /lifecycle/offboarding*  leaving AA Partner (export, then erase): the exit path stays open;
#   GET /add-ons, POST /add-on-requests   the owner asks Adventure Asia for the CRM again (the renewal request);
#   POST /travelers/{id}/erasure   a client's right to erasure (CLIENT_DELETE still decides who may);
#   POST /calendar/connections/{id}/disconnect   the exit path of a third-party OAuth link (revoke the token);
#   GET  /calendar/connections   the member's own connections (read only), so the "plan ended" page can offer that
#                                disconnect (S299 follow-up).
EXEMPT_ROUTES: frozenset[tuple[str, str]] = frozenset(
    {
        ("GET", "/me"),
        ("POST", "/audit/sign-in"),
        ("POST", "/audit/password-change"),
        # AA-1397: a member's own authenticator reset (Settings) and the owner's reset of a member's lost one are
        # security upkeep, like the password change: they stay open on a lapsed plan and keep their audit rows.
        ("POST", "/audit/authenticator-reset"),
        ("POST", "/team/members/{member_id}/authenticator-reset"),
        ("GET", "/data/exports"),
        ("POST", "/data/exports"),
        ("POST", "/data/exports/{export_id}/link"),
        ("GET", "/data/exports/{export_id}/download"),
        ("GET", "/data/requests"),
        ("POST", "/data/requests"),
        ("POST", "/data/requests/{data_request_id}/extend"),
        ("POST", "/data/requests/{data_request_id}/close"),
        ("GET", "/lifecycle/offboarding"),
        ("POST", "/lifecycle/offboarding"),
        ("POST", "/lifecycle/offboarding/{request_id}/cancel"),
        ("GET", "/lifecycle/offboarding/{request_id}/export"),
        ("POST", "/lifecycle/offboarding/{request_id}/erase"),
        ("POST", "/lifecycle/offboarding/{request_id}/accept"),
        ("GET", "/add-ons"),
        ("POST", "/add-on-requests"),
        ("POST", "/travelers/{traveler_id}/erasure"),
        ("POST", "/calendar/connections/{connection_id}/disconnect"),
        ("GET", "/calendar/connections"),
    }
)


@dataclass(frozen=True)
class Lapse:
    """An agency whose CRM plan ended: when, until when it keeps the CRM, and the renewal message (``{en, vi}``)."""

    lapsed_at: dt.datetime
    grace_ends_at: dt.datetime
    ended: bool
    renew_message: dict[str, str]

    @property
    def state(self) -> str:
        return ENDED if self.ended else GRACE

    def payload(self) -> dict[str, Any]:
        """``/crm/v1/me`` ``plan_lapse`` (dates in ISO 8601 UTC)."""
        return {
            "state": self.state,
            "lapsed_at": self.lapsed_at.astimezone(dt.UTC).isoformat(),
            "grace_ends_at": self.grace_ends_at.astimezone(dt.UTC).isoformat(),
            "renew_message": dict(self.renew_message),
        }


def grace_days_of(value: Any) -> int:
    """The setting's value as days (a broken value cannot reach here: the reader validates it against 0..90)."""
    return max(0, int(value))


def renew_message_of(value: Any) -> dict[str, str]:
    """``{en, vi}`` from the setting's value: each language's text, English when a language is missing."""
    if not isinstance(value, dict):
        value = {}
    en = value.get("en") if isinstance(value.get("en"), str) else ""
    vi = value.get("vi") if isinstance(value.get("vi"), str) else ""
    return {"en": " ".join(en.split()), "vi": " ".join((vi or en).split())}


def lapse_of(lapsed_at: dt.datetime, now: dt.datetime, grace_days: int, renew_message: dict[str, str]) -> Lapse:
    """Pure: the state at ``now`` (the database clock) of a plan that ended at ``lapsed_at``."""
    grace_ends_at = lapsed_at + dt.timedelta(days=grace_days)
    return Lapse(lapsed_at, grace_ends_at, now >= grace_ends_at, renew_message)


async def read(conn: Any, tenant_id: uuid.UUID) -> Lapse | None:
    """The agency's lapse, None when its CRM plan is live (or it was never projected). One read of the projection on
    ``conn`` (inside the agency's context, as ``crm_app``); the two settings are read only for an agency whose plan
    ended (the agency's own value first, then the platform value, then the compiled default)."""
    row = await conn.fetchrow(LAPSE_SQL)
    if row is None or row["crm_lapsed_at"] is None:
        return None
    grace_days = grace_days_of(await ps.tenant_get(conn, ps.PLAN_LAPSE_GRACE_DAYS, tenant_id))
    message = renew_message_of(await ps.tenant_get(conn, ps.PLAN_RENEW_MESSAGE, tenant_id))
    return lapse_of(row["crm_lapsed_at"], row["db_now"], grace_days, message)


def refuse_if_ended(ctx: Any, lapse: Lapse | None, action: Any, lapsed_ok: bool) -> None:
    """``tenant_tx()``'s check, before the route's work and before the permission matrix: an agency whose CRM plan
    ended past its grace period gets 403 ``crm_not_entitled`` with a ``denied`` audit event (committed by
    ``tenant_tx()``, like a ``role_forbidden``), unless the route passes ``lapsed_ok=True`` (:data:`EXEMPT_ROUTES`)."""
    if lapse is None or not lapse.ended or lapsed_ok:
        return
    ctx.audit(action.value if action is not None else "view", "denied", "plan", reason="crm_not_entitled")
    raise Forbidden(CRM_NOT_ENTITLED, "this agency's CRM plan has ended; contact Adventure Asia to renew it")


async def blocked(conn: Any, tenant_id: uuid.UUID) -> bool:
    """The agency's CRM plan ended past its grace period (the pilot never): what a public feed of the agency checks
    (the ICS calendar feed answers 404 ``feed_not_found``)."""
    lapse = await read(conn, tenant_id)
    return lapse is not None and lapse.ended


class PlanEnded(Forbidden):
    """A job of an agency whose CRM plan ended past its grace period: a :class:`Forbidden`, so every job handler that
    already skips a locked agency (``except (Forbidden, NotFound)``) skips it the same way, with no retry."""

    def __init__(self) -> None:
        super().__init__(CRM_NOT_ENTITLED, "this agency's CRM plan has ended")


# A ``job_skipped`` row of this job kind already written today (UTC, the database clock) for the context's agency
# (RLS). Served by audit_event_object_idx (tenant_id, object_kind, object_id); the bound on ``at`` prunes partitions.
SKIPPED_TODAY_SQL = """
SELECT EXISTS (
  SELECT 1 FROM crm.audit_event
   WHERE object_kind = 'plan' AND object_id = $1 AND action = 'job_skipped' AND outcome = 'denied'
     AND at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
)
"""


async def guard_job(ctx: Any, kind: str) -> None:
    """The one check of the tenant-scoped jobs that act outward or spend money (workflow tick and run, campaign tick,
    task digest, calendar push, mail ingest and history import, Trip planner price publish): past the grace period
    the job raises :class:`PlanEnded` inside its context. It writes a ``denied`` audit event (``job_skipped``, object
    the job kind, reason ``crm_not_entitled``; the context commits it) normally once per agency, job kind and UTC
    day: the hourly ticks and the per-connection calendar sweep would otherwise write one row per run (S299
    re-review). Best effort: concurrent jobs of one agency and kind may each write one (an advisory lock would not
    close it: the job's work runs in a savepoint, and its rollback releases the lock before the denial commits).
    Call it inside the job's context."""
    lapse = await read(ctx.conn, ctx.tenant_id)
    if lapse is None or not lapse.ended:
        return
    if not await ctx.conn.fetchval(SKIPPED_TODAY_SQL, kind):
        ctx.audit("job_skipped", "denied", "plan", kind, reason="crm_not_entitled")
    raise PlanEnded()
