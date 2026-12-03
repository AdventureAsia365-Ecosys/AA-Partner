"""AA departure incidents from the Booking feed (AA-961, crm-027), split out of :mod:`app.booking.sync` (file size).

``departure.incident`` opens a ``crm.incident_flag`` for the departure and one urgent ``aa_incident`` task per affected
trip; ``departure.incident_cleared`` clears the open flag. :data:`TASK_SQL` is the urgent trip task both this module and
the sync (a declined AA line) open.
"""

from __future__ import annotations

from app.audit import MAX_OBJECT_IDS
from app.booking import contract
from app.tenancy import SystemContext

TASK_SQL = """
INSERT INTO crm.task (trip_id, kind, priority, assignee_member_id, due_anchor, due_at)
SELECT $1, $2, 'urgent', t.owner_member_id, 'created', now() + interval '1 day' FROM crm.trip t WHERE t.trip_id = $1
ON CONFLICT (trip_id, kind) WHERE status = 'open' AND deleted_at IS NULL AND trip_id IS NOT NULL DO NOTHING
"""
# AA-961 (crm-027): an AA incident on a departure. One open flag per departure (a second incident while one is open
# keeps the first); a replayed event never opens a second (raised_event_id is unique).
INCIDENT_OPEN_SQL = """
INSERT INTO crm.incident_flag (departure_id, incident_code, raised_at, raised_event_id)
VALUES ($1, $2, COALESCE($3, now()), $4)
ON CONFLICT DO NOTHING
RETURNING incident_flag_id
"""
INCIDENT_CLEAR_SQL = """
UPDATE crm.incident_flag
   SET status = 'cleared', cleared_at = GREATEST(COALESCE($2, now()), raised_at), cleared_event_id = $3
 WHERE departure_id = $1 AND status = 'open' AND deleted_at IS NULL
RETURNING incident_flag_id
"""
# The agency's live trips with a line on the departure (an agency without one has nothing to show or do), and a
# trip the stage job completed today (its return day, the agency's timezone): the travellers may still be there.
INCIDENT_TRIPS_SQL = """
SELECT DISTINCT t.trip_id
  FROM crm.booking_line l JOIN crm.trip t ON t.trip_id = l.trip_id
 WHERE l.departure_id = $1 AND l.status <> 'cancelled' AND l.deleted_at IS NULL
   AND t.deleted_at IS NULL
   AND (t.stage IN ('booked', 'pre_departure', 'travelling')
        OR (t.stage = 'completed' AND t.end_date >= (now() AT TIME ZONE coalesce(
                (SELECT timezone FROM crm.tenant_settings LIMIT 1), 'Asia/Ho_Chi_Minh'))::date))
 ORDER BY t.trip_id
"""
INCIDENT_TASK = "aa_incident"


async def apply_incident(ctx: SystemContext, ev: contract.Event) -> tuple[str, str]:
    """``departure.incident`` opens a ``crm.incident_flag`` for the departure and one urgent ``aa_incident`` task per
    affected booked / pre-departure / travelling trip, or one completed today (its return day): the agent decides whom
    to reach, AA never messages travellers (design F9.3). ``departure.incident_cleared`` clears the open flag (the
    tasks stay for the agent to close). An event without a departure id or a known code is recorded as
    ``incident_incomplete``."""
    if ev.departure_id is None or (ev.type == "departure.incident" and ev.incident_code is None):
        return "ignored", "incident_incomplete"
    if ev.type == "departure.incident_cleared":
        cleared = await ctx.conn.fetchval(INCIDENT_CLEAR_SQL, ev.departure_id, ev.occurred_at, ev.event_id)
        if cleared is None:
            return "ignored", "incident_not_open"
        ctx.audit("aa_sync", "allowed", "incident_flag", str(cleared), reason="departure_incident_cleared")
        return "applied", "departure_incident_cleared"
    flag = await ctx.conn.fetchval(INCIDENT_OPEN_SQL, ev.departure_id, ev.incident_code, ev.occurred_at, ev.event_id)
    if flag is None:
        return "ignored", "incident_already_open"
    trips = [r["trip_id"] for r in await ctx.conn.fetch(INCIDENT_TRIPS_SQL, ev.departure_id)]
    for trip_id in trips:
        await ctx.conn.execute(TASK_SQL, trip_id, INCIDENT_TASK)
    ctx.audit(
        "aa_sync",
        "allowed",
        "incident_flag",
        str(flag),
        reason="departure_incident",
        object_ids=tuple(str(t) for t in trips[:MAX_OBJECT_IDS]),
    )
    return "applied", "departure_incident"
