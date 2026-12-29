"""The staff Today page of the CRM (AA-1340, root ADR 0025 decisions 1 and 2): what waits on this AA staff member over
every agency (``GET /crm/staff/v1/today``). Rows in the shape of the agency Today (:func:`app.today.queue`); the web
words them from their id.

=======================  =========  ================================================================  ==============
Row                      Band       Counts                                                            Group
=======================  =========  ================================================================  ==============
``releases.missing``     late /     ops releases leaving within 21 days with traveller details        crm-ops
                         due_today  missing; late once the due day has passed in that agency's zone
``extra_nights``         do         open requests of agencies for extra hotel nights                  crm-ops
``releases.withdrawn``   watch      releases withdrawn within ``crm.staff_console.board_past_days``   crm-ops
``support.waiting``      do         agencies that allow AA support, where nobody has started yet      crm-support
``sessions.mine``        do         the caller's own live support and break-glass sessions            either
=======================  =========  ================================================================  ==============

A person gets the rows of their groups only, and an agency is walked only for a group they hold. The counters live with
the lists the rows open (:func:`app.ops_release.staff.today_counts`, :func:`app.support.sessions.today_counts`), share
their ``WHERE`` and leave out the same agencies, the E2E identity's non-synthetic ones included.

**No audit event.** Only counts, times and links leave an agency here: no name, no trip, no person. The lists behind the
rows write one event per agency, so building this page from them would fill every agency's access log on each landing.
The log line holds the time taken, the agencies walked and the number of rows, never a count or a link.
"""

from __future__ import annotations

import datetime as dt
import logging
import time
from typing import Any

import asyncpg

from app.auth.identity_config import GROUP_CRM_OPS, GROUP_CRM_SUPPORT
from app.auth.route_guard import Caller
from app.ops_release import staff as ops
from app.support import sessions
from app.today import queue

log = logging.getLogger(__name__)

CONTRACT = "crm.staff_today.v1"


def ops_rows(c: ops.OpsCounts) -> list[dict[str, Any]]:
    return [
        queue("releases.missing", "late" if c.missing_late else "due_today", c.missing, "/staff/ops?view=missing",
              due=c.missing_due),
        queue("extra_nights", "do", c.extra_nights, "/staff/ops#extra-nights", oldest=c.extra_nights_oldest),
        queue("releases.withdrawn", "watch", c.withdrawn, "/staff/ops?view=withdrawn", oldest=c.withdrawn_oldest),
    ]  # fmt: skip


def support_rows(c: sessions.SupportCounts, *, grants: bool) -> list[dict[str, Any]]:
    href = f"/staff/support/{c.mine_agency}" if c.mine_agency else "/staff/support"
    mine = queue("sessions.mine", "do", c.mine, href, oldest=c.mine_oldest, due=c.mine_due)
    if not grants:
        return [mine]
    waiting = queue("support.waiting", "do", c.waiting, "/staff/support", oldest=c.waiting_oldest, due=c.waiting_due)
    return [waiting, mine]


async def today(pool: asyncpg.Pool, caller: Caller) -> dict[str, Any]:
    """The caller's rows (see the module table). The two walks run one after the other: the pool is small."""
    started = time.perf_counter()
    rows: list[dict[str, Any]] = []
    walked = 0
    if GROUP_CRM_OPS in caller.groups:
        ops_counts = await ops.today_counts(pool, caller)
        rows += ops_rows(ops_counts)
        walked = ops_counts.agencies
    grants = GROUP_CRM_SUPPORT in caller.groups
    support = await sessions.today_counts(pool, caller, grants=grants)
    rows += support_rows(support, grants=grants)
    log.info("crm_staff_today ms=%d agencies=%d rows=%d", (time.perf_counter() - started) * 1000,
             max(walked, support.agencies), len(rows))  # fmt: skip
    return {"contract": CONTRACT, "generated_at": dt.datetime.now(dt.UTC).isoformat(), "rows": rows}
