"""A-11 Bookings grouped by trip (AA-1334): the agency's booking lines a page of trips at a time, with a search and a
count per status.

Searched, counted and paged by the database, so the numbers hold for an agency with more lines than one page. The
search reads the trip title, the item, the supplier and the confirmation number (no client detail). Trips with a
service today or later come first (the nearest first), then trips without a date, then past ones (the latest first).
Money and totals are the ledger's own (:func:`app.ledger.lines.ledger_views`, :func:`app.ledger.lines.ledger_totals`):
the assistant gets none.
"""

from __future__ import annotations

import datetime as dt
from typing import Any

from app.errors import Invalid
from app.ledger import fx, lines
from app.tenancy import TenantContext

#: ``active`` = what is still to run (every status but cancelled).
ACTIVE = tuple(s for s in lines.STATUSES if s != "cancelled")
FILTERS = ("active", "all", *lines.STATUSES)

_MATCHED = """
WITH m AS (
SELECT l.booking_line_id, l.trip_id, l.status, l.service_from, coalesce(l.service_to, l.service_from) AS last_day
  FROM crm.booking_line l
  LEFT JOIN crm.agency_supplier s ON s.agency_supplier_id = l.agency_supplier_id
  JOIN crm.trip t ON t.trip_id = l.trip_id AND t.deleted_at IS NULL
 WHERE l.deleted_at IS NULL
   AND ($1::date IS NULL OR l.service_from >= $1) AND ($2::date IS NULL OR l.service_from <= $2)
   AND ($3::text IS NULL OR t.title ILIKE $3 OR l.title ILIKE $3 OR s.name ILIKE $3 OR l.confirmation_no ILIKE $3)
)
"""
COUNTS_SQL = _MATCHED + "SELECT m.status, count(*) AS n FROM m GROUP BY m.status"  # noqa: S608 — fixed text
TRIP_COUNT_SQL = (
    _MATCHED + "SELECT count(DISTINCT m.trip_id) FROM m WHERE m.status = ANY($4::text[])"  # noqa: S608 — fixed text
)
PAGE_SQL = (
    _MATCHED
    + """
SELECT m.trip_id, array_agg(m.booking_line_id) AS line_ids
  FROM m WHERE m.status = ANY($4::text[])
 GROUP BY m.trip_id
 ORDER BY CASE WHEN max(m.last_day) >= $5 THEN 0 WHEN max(m.last_day) IS NULL THEN 1 ELSE 2 END,
          CASE WHEN max(m.last_day) >= $5 THEN min(m.service_from) END,
          max(m.last_day) DESC, m.trip_id
 LIMIT $6 OFFSET $7
"""  # noqa: S608 — fixed text
)
LINES_SQL = lines.LEDGER_SELECT + (
    " WHERE l.booking_line_id = ANY($1::uuid[]) ORDER BY l.service_from NULLS LAST, l.created_at, l.booking_line_id"
)


def like(q: str | None) -> str | None:
    """``q`` as an ILIKE pattern (contains), its own wildcards taken literally; None without a search."""
    text = (q or "").strip()
    if not text:
        return None
    for c in ("\\", "%", "_"):
        text = text.replace(c, "\\" + c)
    return f"%{text}%"


async def page(
    ctx: TenantContext,
    *,
    status: str,
    q: str | None,
    date_from: dt.date | None,
    date_to: dt.date | None,
    number: int,
    size: int,
) -> dict[str, Any]:
    if status not in FILTERS:
        raise Invalid("invalid_status", ", ".join(FILTERS))
    wanted = list({"active": ACTIVE, "all": lines.STATUSES}.get(status, (status,)))
    base = (date_from, date_to, like(q))
    counts = {s: 0 for s in lines.STATUSES}
    for r in await ctx.conn.fetch(COUNTS_SQL, *base):
        counts[r["status"]] = r["n"]
    trips = int(await ctx.conn.fetchval(TRIP_COUNT_SQL, *base, wanted) or 0)
    today = await fx.agency_today(ctx)
    groups = await ctx.conn.fetch(PAGE_SQL, *base, wanted, today, size, (number - 1) * size)
    rows = await ctx.conn.fetch(LINES_SQL, [i for g in groups for i in g["line_ids"]])
    order = {g["trip_id"]: n for n, g in enumerate(groups)}
    rows = sorted(rows, key=lambda r: order[r["trip_id"]])  # stable: the lines of a trip stay in service order
    settings = await fx.settings(ctx)
    out: dict[str, Any] = {
        "lines": await lines.ledger_views(ctx, rows),
        "base_currency": settings["base_currency"],
        "truncated": False,
        "status": status,
        "counts": {
            **counts,
            "active": sum(counts[s] for s in ACTIVE),
            "all": sum(counts.values()),
        },
        "trips": trips,
        "page": number,
        "page_size": size,
        **await lines.ledger_totals(ctx, date_from, date_to, settings["base_currency"]),
    }
    ids = tuple(str(r["booking_line_id"]) for r in rows)
    ctx.audit("list_view", "allowed", "booking_line", None, reason="ledger", object_ids=ids)
    return out
