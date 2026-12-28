"""The aging of the receivables (AA-1334, A-10 Payments): which bucket an unpaid invoice is in, and what each bucket
holds per currency.

The buckets come from the platform setting ``crm.payments.aging_bucket_days`` (crm-110, default ``[30, 60, 90]``): the
last day of each overdue bucket, so the page has "not due", 1-30, 31-60, 61-90 and 91 days or more. A bucket's key names
its first day (``not_due``, ``d1``, ``d31``, ``d61``, ``d91``); a link to a bucket the setting no longer has is 422
``invalid_bucket`` and the page falls back to every unpaid invoice. An invoice without a due date is not due.

The totals are counted by the database over every unpaid invoice, never over the capped list, and never add two
currencies.
"""

from __future__ import annotations

import datetime as dt
from collections.abc import Sequence
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

from app import platform_settings as ps
from app import thresholds
from app.errors import Invalid
from app.tenancy import TenantContext

NOT_DUE = "not_due"

# width_bucket(days overdue, first days of the buckets): 0 = not due, 1 = the first overdue bucket, ...
AGING_SQL = """
SELECT width_bucket(o.days, $3::int[]) AS bucket, o.currency, count(*) AS n, sum(o.balance) AS balance
  FROM (SELECT i.currency, greatest(coalesce($2::date - i.due_on, 0), 0) AS days,
               greatest(i.total_amount - coalesce((SELECT sum(x.amount) FROM crm.payment x
                          WHERE x.invoice_id = i.invoice_id AND x.entry_kind = 'payment'), 0), 0) AS balance
          FROM crm.trip t JOIN crm.invoice i ON i.trip_id = t.trip_id
         WHERE t.deleted_at IS NULL AND i.deleted_at IS NULL AND i.status = ANY($1::text[])) o
 GROUP BY 1, 2
 ORDER BY 1, 2
"""

STATUS_COUNTS_SQL = """
SELECT i.status, count(*) AS n
  FROM crm.trip t JOIN crm.invoice i ON i.trip_id = t.trip_id
 WHERE i.deleted_at IS NULL AND t.deleted_at IS NULL
 GROUP BY i.status
"""


@dataclass(frozen=True)
class Bucket:
    """``first`` / ``last`` days overdue; ``last`` None = and more. NOT_DUE has first 0 and last 0."""

    key: str
    first: int
    last: int | None

    def due_range(self, today: dt.date) -> tuple[dt.date | None, dt.date | None]:
        """The due dates the bucket holds: (earliest, latest), None = open on that side."""
        if self.key == NOT_DUE:
            return today, None
        earliest = None if self.last is None else today - dt.timedelta(days=self.last)
        return earliest, today - dt.timedelta(days=self.first)


def buckets() -> list[Bucket]:
    """The buckets of the setting, the not due one first."""
    ends = thresholds.aging_days(ps.get(ps.AGING_BUCKET_DAYS))
    out = [Bucket(NOT_DUE, 0, 0)]
    first = 1
    for last in [*ends, None]:
        out.append(Bucket(f"d{first}", first, last))
        first = (last or 0) + 1
    return out


def pick(key: str) -> Bucket:
    known = buckets()
    for b in known:
        if b.key == key:
            return b
    raise Invalid("invalid_bucket", ", ".join(b.key for b in known))


async def summary(ctx: TenantContext, statuses: list[str], today: dt.date) -> list[dict[str, Any]]:
    """Every bucket, empty ones too: the invoices in it and what they still owe, per currency."""
    known = buckets()
    rows = await ctx.conn.fetch(AGING_SQL, statuses, today, [b.first for b in known[1:]])
    out: list[dict[str, Any]] = [
        {"key": b.key, "from_day": b.first, "to_day": b.last, "count": 0, "totals": []} for b in known
    ]
    for r in rows:
        target = out[r["bucket"]]
        target["count"] += r["n"]
        target["totals"].append({"currency": r["currency"], "amount": f"{Decimal(r['balance']):.2f}"})
    return out


async def status_counts(ctx: TenantContext, statuses: Sequence[str], unpaid: Sequence[str]) -> dict[str, int]:
    """How many invoices each status has, and the ``unpaid`` ones together."""
    counts = {s: 0 for s in statuses}
    for r in await ctx.conn.fetch(STATUS_COUNTS_SQL):
        counts[r["status"]] = r["n"]
    return {**counts, "unpaid": sum(counts[s] for s in unpaid)}
