"""The agency Today strip (AA-1395, root ADR 0025 decisions 1, 2 and 8): what waits on this member now, by role, above
the AA tours and prices of the landing (``GET /crm/v1/today``, every role).

Each row is one **queue** in the kit NeedsYouNow shape (``app/_kit/core/needsYouNow.ts``): an id the web words, its
band (late / due_today / decide / do / watch), a count, the oldest item's time or the earliest due time, and the page
that lists it. Counts and times only: no amount, no name, no traveller, no id, so every role reads its own rows and
the margin serializer has nothing to strip.

=========================  =====================================================  ==================================
Row                        Counts                                                 Who
=========================  =====================================================  ==================================
``tasks_overdue``          the caller's open tasks past due (the ``/tasks``       every role
                           "mine" scope, as Home's "Needs you")
``tasks_today``            the caller's open tasks due later today (agency zone)  every role
``replied``                live trips waiting on the agency, the caller's or      every role
                           nobody's ("clients who replied")
``my_trips.<stage>``       the caller's live trips per board stage (inquiry,      agent
                           qualifying, proposal: do; booked, pre-departure:
                           watch) — "my trips by next step"
``planner_leads``          TripPlanner inquiries nobody has taken yet              owner, agent
``approvals.discount``     proposal discounts waiting on the owner                owner
``approvals.refund``       refund requests waiting for a decision                 owner
``aa.holds``               AA holds still open (band by the earliest expiry:      owner
                           due today in the agency zone, else watch)
``aa.final_price``         AA price updates not seen yet in the caller's bell      owner
                           (``booking.aa_final_price`` / ``proposal.aa_final_quote``)
``money.overdue``          payment schedule rows past due on live trips            owner
``money.aa_invoices``      AA invoices past due with a balance                    owner
=========================  =====================================================  ==================================

Every count uses the same ``WHERE`` as the page it links to or the Home read it replaces
(:mod:`app.finance.agenda`), so the strip and the page never disagree. No new threshold: "today" is the agency's
calendar day, "late" is past due, and a hold's band follows its own expiry.

``strip`` names the strip the web draws: ``owner``, ``consultant`` (agent) or ``reader`` (assistant: its tasks and
the trips waiting on the agency; only AA tours and prices are read only for this role, the permission matrix gives it
the rest of its CRM work).
"""

from __future__ import annotations

import datetime as dt
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from app.finance.agenda import DEFAULT_TZ
from app.pipeline import BOARD_STAGES
from app.proposals.events import AA_FINAL_PRICE, AA_FINAL_QUOTE
from app.tenancy import TenantContext
from app.tripplanner.leads import LEAD_SOURCE as PLANNER_LEAD_SOURCE

STRIPS = {"owner": "owner", "agent": "consultant", "assistant": "reader"}
MY_TRIP_STAGES: tuple[tuple[str, str], ...] = (
    ("inquiry", "do"),
    ("qualifying", "do"),
    ("proposal", "do"),
    ("booked", "watch"),
    ("pre_departure", "watch"),
)

TZ_SQL = "SELECT COALESCE((SELECT timezone FROM crm.tenant_settings), $1::text)"

# Every role: the caller's tasks (the /tasks "mine" scope) and the trips waiting on the agency (agenda.NEEDS_SQL).
COMMON_SQL = """
WITH tz AS (
    SELECT COALESCE((SELECT timezone FROM crm.tenant_settings), $1::text) AS name
), mine AS (
    SELECT k.due_at FROM crm.task k LEFT JOIN crm.trip t ON t.trip_id = k.trip_id
     WHERE k.deleted_at IS NULL AND k.status = 'open' AND (t.trip_id IS NULL OR t.deleted_at IS NULL)
       AND (k.assignee_member_id = $2 OR (k.assignee_member_id IS NULL AND t.owner_member_id = $2))
), today AS (
    SELECT * FROM mine WHERE due_at >= now()
       AND (due_at AT TIME ZONE (SELECT name FROM tz))::date = (now() AT TIME ZONE (SELECT name FROM tz))::date
), replied AS (
    SELECT t.last_activity_at FROM crm.trip t
     WHERE t.deleted_at IS NULL AND t.waiting_on = 'agency' AND t.stage = ANY($3::text[])
       AND (t.owner_member_id = $2 OR t.owner_member_id IS NULL)
)
SELECT
    (SELECT count(*) FROM mine WHERE due_at < now())::int AS tasks_overdue,
    (SELECT min(due_at) FROM mine WHERE due_at < now()) AS tasks_overdue_due,
    (SELECT count(*) FROM today)::int AS tasks_today,
    (SELECT min(due_at) FROM today) AS tasks_today_due,
    (SELECT count(*) FROM replied)::int AS replied,
    (SELECT min(last_activity_at) FROM replied) AS replied_oldest
"""
# Agent: their live trips per board stage (the board's "owner = me" filter).
MY_TRIPS_SQL = """
SELECT t.stage, count(*)::int AS n, min(t.stage_entered_at) AS oldest
  FROM crm.trip t
 WHERE t.deleted_at IS NULL AND t.owner_member_id = $1 AND t.stage = ANY($2::text[])
 GROUP BY t.stage
"""
# Owner and agent: TripPlanner inquiries nobody has taken yet.
PLANNER_LEADS_SQL = """
SELECT count(*)::int AS n, min(t.created_at) AS oldest
  FROM crm.trip t
 WHERE t.deleted_at IS NULL AND t.lead_source = $1 AND t.stage = 'inquiry' AND t.owner_member_id IS NULL
"""
# Owner: approvals, AA events and money at risk (the payment rows as agenda.COUNTS_SQL, the AA invoices as
# agenda.AA_OVERDUE_SQL).
OWNER_SQL = """
WITH tz AS (
    SELECT COALESCE((SELECT timezone FROM crm.tenant_settings), $1::text) AS name
), today AS (
    SELECT (now() AT TIME ZONE (SELECT name FROM tz))::date AS d
), discounts AS (
    SELECT a.created_at FROM crm.discount_approval a
      JOIN crm.trip t ON t.trip_id = a.trip_id AND t.deleted_at IS NULL
     WHERE a.deleted_at IS NULL AND a.status = 'pending'
), refunds AS (
    SELECT r.created_at FROM crm.refund_request r
     WHERE r.deleted_at IS NULL AND r.status = 'proposed'
), holds AS (
    SELECT l.hold_expires_at FROM crm.booking_line l
      JOIN crm.trip t ON t.trip_id = l.trip_id AND t.deleted_at IS NULL
     WHERE l.deleted_at IS NULL AND l.supplier_kind = 'aa' AND l.aa_sub_status = 'held'
       AND l.hold_expires_at > now() AND t.stage NOT IN ('lost', 'cancelled', 'completed')
), finals AS (
    SELECT e.created_at FROM crm.metric_event e
     WHERE e.bell_member_id = $3 AND e.deleted_at IS NULL AND e.seen_at IS NULL AND e.name = ANY($2::text[])
), overdue AS (
    SELECT s.due_on FROM crm.payment_schedule s JOIN crm.trip t ON t.trip_id = s.trip_id AND t.deleted_at IS NULL
     WHERE s.deleted_at IS NULL AND s.status = 'due' AND s.due_on < (SELECT d FROM today)
       AND t.stage NOT IN ('lost', 'cancelled')
)
SELECT
    (SELECT count(*) FROM discounts)::int AS discounts, (SELECT min(created_at) FROM discounts) AS discounts_oldest,
    (SELECT count(*) FROM refunds)::int AS refunds, (SELECT min(created_at) FROM refunds) AS refunds_oldest,
    (SELECT count(*) FROM holds)::int AS holds, (SELECT min(hold_expires_at) FROM holds) AS holds_due,
    (SELECT count(*) FROM finals)::int AS finals, (SELECT min(created_at) FROM finals) AS finals_oldest,
    (SELECT count(*) FROM overdue)::int AS overdue, (SELECT min(due_on) FROM overdue) AS overdue_due,
    (SELECT count(*) FROM crm.aa_invoice_cache
      WHERE deleted_at IS NULL AND aa_status = 'issued' AND overdue_days > 0 AND balance_amount > 0)::int
        AS aa_invoices
"""


def _iso(value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, dt.datetime):
        return value.astimezone(dt.UTC).isoformat()
    if isinstance(value, dt.date):
        return value.isoformat()
    return str(value)


def queue(row_id: str, band: str, count: int, href: str, *, oldest: Any = None, due: Any = None) -> dict[str, Any]:
    """One queue row in the kit NeedsQueue shape (``label`` is worded by the web from ``id``)."""
    return {"id": row_id, "kind": "queue", "band": band, "count": int(count or 0), "href": href,
            "oldest_at": _iso(oldest), "due_at": _iso(due)}  # fmt: skip


def zone(name: str | None) -> ZoneInfo:
    try:
        return ZoneInfo(name or DEFAULT_TZ)
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo(DEFAULT_TZ)


def hold_band(earliest: dt.datetime | None, now: dt.datetime, tz: ZoneInfo) -> str:
    """An open AA hold's band: due today when the earliest one expires on the agency's calendar day, else watch."""
    if earliest is None:
        return "watch"
    return "due_today" if earliest.astimezone(tz).date() <= now.astimezone(tz).date() else "watch"


async def today(ctx: TenantContext, now: dt.datetime | None = None) -> dict[str, Any]:
    """The caller's Today rows (see the module table)."""
    now = now or dt.datetime.now(dt.UTC)
    role = ctx.member_role
    strip = STRIPS.get(role, "reader")
    tz = zone(await ctx.conn.fetchval(TZ_SQL, DEFAULT_TZ))
    c = await ctx.conn.fetchrow(COMMON_SQL, DEFAULT_TZ, ctx.member_id, list(BOARD_STAGES))
    rows = [
        queue("tasks_overdue", "late", c["tasks_overdue"], "/tasks", due=c["tasks_overdue_due"]),
        queue("tasks_today", "due_today", c["tasks_today"], "/tasks", due=c["tasks_today_due"]),
        queue("replied", "do", c["replied"], "/pipeline?waiting_on=agency", oldest=c["replied_oldest"]),
    ]
    if role == "agent":
        stages = await ctx.conn.fetch(MY_TRIPS_SQL, ctx.member_id, [s for s, _ in MY_TRIP_STAGES])
        by_stage = {r["stage"]: r for r in stages}
        for stage, band in MY_TRIP_STAGES:
            found = by_stage.get(stage)
            rows.append(
                queue(
                    f"my_trips.{stage}",
                    band,
                    found["n"] if found else 0,
                    "/pipeline?owner=me",
                    oldest=found["oldest"] if found else None,
                )  # fmt: skip
            )
    if role in ("owner", "agent"):
        leads = await ctx.conn.fetchrow(PLANNER_LEADS_SQL, PLANNER_LEAD_SOURCE)
        rows.append(queue("planner_leads", "do", leads["n"], "/pipeline", oldest=leads["oldest"]))
    if role == "owner":
        o = await ctx.conn.fetchrow(OWNER_SQL, DEFAULT_TZ, [AA_FINAL_PRICE, AA_FINAL_QUOTE], ctx.member_id)
        rows += [
            queue("approvals.discount", "decide", o["discounts"], "/pipeline", oldest=o["discounts_oldest"]),
            queue("approvals.refund", "decide", o["refunds"], "/payments", oldest=o["refunds_oldest"]),
            queue("aa.holds", hold_band(o["holds_due"], now, tz), o["holds"], "/aa-bookings", due=o["holds_due"]),
            queue("aa.final_price", "watch", o["finals"], "/aa-bookings", oldest=o["finals_oldest"]),
            queue("money.overdue", "late", o["overdue"], "/payments", due=o["overdue_due"]),
            queue("money.aa_invoices", "late", o["aa_invoices"], "/aa-bookings"),
        ]
    return {
        "contract": "crm.today.v1",
        "generated_at": now.astimezone(dt.UTC).isoformat(),
        # AA-1459: the agency's IANA zone (Settings > Pipeline, else the default), so the web prints every source
        # chip's time in it on the server render and in the browser alike.
        "timezone": str(tz),
        "role": role,
        "strip": strip,
        "rows": rows,
    }
