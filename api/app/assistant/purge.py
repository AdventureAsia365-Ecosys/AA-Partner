"""``crm_assistant_purge``: deletes old questions to the agency assistant (AA-704 slice 3, root ADR 0026, DM-7.1).

Queued **due now** once per UTC day from ``JOB_RETENTION_UTC_HOUR`` by :class:`DailyAssistantPurge` (never queued ahead,
like ``crm_job_retention``). A turn is due when it is older than the setting ``crm.assistant.turn_retention_days``.
Agency by agency, each in its own :func:`app.tenancy.lifecycle_tx`:

1. **Count** the due turns, and among them the ones a legal hold keeps (crm-010 hold rule 4d, ``crm.hold_row``: a hold
   on the agency, on the turn's trip or on a client of that trip).
2. **DRY RUN** while the switch ``crm.retention.assistant_dry_run`` (seeded on) or the Terraform floor
   ``LIFECYCLE_DRY_RUN`` ("every hard delete of agency data only counts") is on: the run ends here. A job payload cannot
   ask for a live run.
3. A **live** run first needs a counted run to stand on: the newest run that was not stopped, when it has the same
   number of days and read at least one agency. The growth stop of DM-7.2 (:mod:`app.lifecycle.growth`) comes first:
   above the multiplier times that run's count, and above the floor, nothing is deleted and the ops alert goes out.
   With no such run the floor alone is the limit, so neither a new number of days nor a baseline that left the job
   history (``HISTORY_DAYS``) ends a stop: only a dry run, a person's choice, does. At or below the floor a run with no
   counted run only counts (``reason_code`` :data:`NOT_COUNTED`) and the next daily run may delete.
4. **Delete** the due turns that are not held, a batch per transaction, and never more of an agency's turns than step 1
   counted: turns that a hold released meanwhile wait for the next run's count. Each batch takes the hold table's SHARE
   lock first (hold rule 4g, like ``crm.erase_subject``), so a hold being placed is either seen or waits for the batch.
   Both dry-run keys are read again before each batch: turning the switch on ends a run that is already deleting
   (``reason_code`` :data:`SWITCHED_ON`), once this process has re-read its settings (the settings cache window).

A process that never read the approved settings refuses the run (:class:`SettingsNotRead`, retried): the compiled
defaults say "dry run", and their count would pass for the dry run that approves a surge.

The AA-initiated clean-up leaves the pilot agency alone (root ADR 0019 d16, as ``crm_lifecycle`` does); an offboarding
agency belongs to its own erase. Erasing a client's trip, a member or an agency removes their turns at once, without
this job (cascades of crm-111, ``crm.erase_subject``).

Counts and codes only in the result, the log and the audit event (one per agency with turns due); the texts are never
read, so nothing here can decrypt or return one.
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime
from typing import Any

import asyncpg

from app import platform_settings as ps
from app.audit_export import registry
from app.errors import Forbidden, NotFound, ServiceError
from app.jobs import queue
from app.jobs.kinds import ASSISTANT_PURGE
from app.jobs.queue import Job
from app.jobs.worker import Handler
from app.lifecycle import growth
from app.lifecycle.job import BATCH, HISTORY_DAYS, MAX_ATTEMPTS
from app.lifecycle.pilot import is_pilot
from app.observability import ops_alerts
from app.tenancy import lifecycle_tx

log = logging.getLogger(__name__)

ACTOR = "job:crm_assistant_purge"
SCHEDULER = "scheduler:crm-assistant-purge"
NOT_COUNTED = "window_not_counted"
SWITCHED_ON = "dry_run_switched_on"

COUNT_SQL = """
SELECT count(*)::int AS due, (count(*) FILTER (WHERE crm.hold_row(trip_id, NULL)))::int AS held
  FROM crm.assistant_turn WHERE created_at < now() - make_interval(days => $1)
"""
LOCK_SQL = "LOCK TABLE crm.legal_hold IN SHARE MODE"
DELETE_SQL = """
DELETE FROM crm.assistant_turn
 WHERE assistant_turn_id IN (
        SELECT assistant_turn_id FROM crm.assistant_turn
         WHERE created_at < now() - make_interval(days => $1) AND NOT crm.hold_row(trip_id, NULL)
         ORDER BY created_at, assistant_turn_id LIMIT $2)
"""


class SettingsNotRead(RuntimeError):
    """The approved settings were never read in this process; the job is retried."""


@dataclass
class Totals:
    """What one run saw and did over every agency."""

    agencies: int = 0
    skipped: int = 0
    pilot: int = 0
    failed: int = 0
    due: int = 0
    held: int = 0
    deleted: int = 0

    @property
    def candidates(self) -> int:
        return self.due - self.held


def _failed(totals: Totals, tenant_id: uuid.UUID, exc: Exception) -> None:
    """One agency's error never skips the later ones; the class or code only, never a message."""
    totals.failed += 1
    code = exc.code if isinstance(exc, ServiceError) else type(exc).__name__
    log.error("assistant_purge_failed tenant_id=%s code=%s", tenant_id, code)


async def _count(pool: asyncpg.Pool, days: int, totals: Totals) -> dict[uuid.UUID, tuple[int, int]]:
    """Per agency with turns due: (due, held)."""
    found: dict[uuid.UUID, tuple[int, int]] = {}
    for agency in await registry.agencies(pool):
        try:
            async with lifecycle_tx(pool, agency.tenant_id, actor=ACTOR) as ctx:
                if await is_pilot(ctx):
                    totals.pilot += 1
                    continue
                row = await ctx.conn.fetchrow(COUNT_SQL, days)
        except (Forbidden, NotFound):
            totals.skipped += 1  # offboarding or gone: the offboarding job erases it
            continue
        except Exception as exc:  # noqa: BLE001 — see _failed
            _failed(totals, agency.tenant_id, exc)
            continue
        totals.agencies += 1
        totals.due += row["due"]
        totals.held += row["held"]
        if row["due"]:
            found[agency.tenant_id] = (row["due"], row["held"])
    return found


async def _record(pool: asyncpg.Pool, tenants: list[uuid.UUID], *, stopped: bool, totals: Totals) -> None:
    """A run that deleted nothing: one audit event in each agency with turns due."""
    for tenant_id in tenants:
        try:
            async with lifecycle_tx(pool, tenant_id, actor=ACTOR) as ctx:
                ctx.audit(
                    "lifecycle_run", "allowed", "assistant_turn", None,
                    reason="growth_stopped" if stopped else "dry_run",
                )  # fmt: skip
        except (Forbidden, NotFound):
            continue
        except Exception as exc:  # noqa: BLE001 — see _failed
            _failed(totals, tenant_id, exc)


async def _delete(
    pool: asyncpg.Pool,
    tenant_id: uuid.UUID,
    days: int,
    limit: int,
    totals: Totals,
    dry_run: bool | Callable[[], bool] = False,
) -> bool:
    """At most ``limit`` (the turns this run counted) of the agency's due turns that no hold keeps, a batch per
    transaction; the event commits with the first rows. False when a dry-run key came on before a batch."""
    recorded = False
    while limit > 0:
        if ps.flag(dry_run):
            return False
        async with lifecycle_tx(pool, tenant_id, actor=ACTOR) as ctx:
            await ctx.conn.execute(LOCK_SQL)
            batch = min(BATCH, limit)
            status = await ctx.conn.execute(DELETE_SQL, days, batch)
            deleted = int(status.split()[-1])
            if deleted and not recorded:
                ctx.audit("lifecycle_run", "allowed", "assistant_turn", None, reason="applied")
        recorded = True
        totals.deleted += deleted
        limit -= deleted
        if deleted < batch:
            break
    return True


def _counted(last: dict[str, Any] | None, days: int) -> dict[str, Any] | None:
    """``last`` when a live run may stand on it: the same number of days, and not a run that failed in every agency."""
    if last is None or last.get("retention_days") != days:
        return None
    return None if last.get("failed_count") and not last.get("agency_count") else last


async def _decide(pool: asyncpg.Pool, days: int, candidates: int) -> dict[str, Any]:
    """Why a live run may not delete (``reason_code``), with the counts compared; no ``reason_code`` = it may."""
    last = _counted(await queue.last_result(pool, ASSISTANT_PURGE, skip_reason_code=growth.STOP_REASON), days)
    if last is None:
        # Nothing to stand on (first run, new window, pruned history): counting a surge here would approve it.
        baseline = growth.Baseline.none()
    else:
        baseline = growth.Baseline(int(last.get("candidates_count") or 0), "dry_run" if last.get("dry_run") else "live")
    decision = growth.decide(candidates, baseline, growth.GrowthRule.lifecycle())
    if decision.stop:
        log.error(
            "assistant_purge_growth_stopped candidates=%s previous=%s allowed=%s",
            candidates,
            baseline.count,
            decision.allowed,
        )
        ops_alerts.emit(
            "retention_growth_stopped",
            f"{ASSISTANT_PURGE}:{datetime.now(UTC).date().isoformat()}",
            kind=ASSISTANT_PURGE,
            candidates=candidates,
            previous=baseline.count,
            allowed=decision.allowed,
            baseline=f"baseline_{baseline.source}",
        )
    elif last is None:
        return {"reason_code": NOT_COUNTED}
    return decision.result()


def build_handler(*, dry_run: bool | Callable[[], bool]) -> Handler:
    async def assistant_purge(pool: asyncpg.Pool, _job: Job) -> dict[str, Any]:
        if not await ps.loaded(pool):
            raise SettingsNotRead
        dry = ps.flag(dry_run)  # the Terraform floor and the admin switch, read at each run
        days = int(ps.get(ps.ASSISTANT_RETENTION_DAYS))
        totals = Totals()
        found = await _count(pool, days, totals)
        why = {} if dry else await _decide(pool, days, totals.candidates)
        reason = "dry_run" if dry else why.get("reason_code")
        if reason:
            await _record(pool, list(found), stopped=reason == growth.STOP_REASON, totals=totals)
        else:
            for tenant_id, (due, held) in found.items():
                if due == held:
                    continue
                try:
                    if not await _delete(pool, tenant_id, days, due - held, totals, dry_run):
                        why = {**why, "reason_code": SWITCHED_ON}
                        log.warning("assistant_purge_switched_on deleted=%s", totals.deleted)
                        break
                except (Forbidden, NotFound):
                    totals.skipped += 1  # went offboarding since the count
                except Exception as exc:  # noqa: BLE001 — see _failed
                    _failed(totals, tenant_id, exc)
        result = {
            **why,
            "dry_run": dry or bool(reason),
            "retention_days": days,
            "agency_count": totals.agencies,
            "skipped_count": totals.skipped,
            "pilot_skipped_count": totals.pilot,
            "failed_count": totals.failed,
            "due_count": totals.due,
            "held_count": totals.held,
            "candidates_count": totals.candidates,
            "deleted_count": totals.deleted,
        }
        log.info("assistant_purge %s", " ".join(f"{k}={v}" for k, v in result.items()))
        return result

    return assistant_purge


def schedule_key(day: date) -> str:
    return f"{ASSISTANT_PURGE}:schedule:{day.isoformat()}"


class DailyAssistantPurge:
    """Worker maintenance hook: one ``crm_assistant_purge`` run per UTC day, due now, from ``utc_hour``; never ahead."""

    def __init__(self, utc_hour: int, now: Callable[[], datetime] = lambda: datetime.now(UTC)) -> None:
        if not 0 <= utc_hour <= 23:
            raise ValueError(f"utc_hour must be 0..23, got {utc_hour}")
        self._utc_hour = utc_hour
        self._now = now
        self._done_day: date | None = None

    async def __call__(self, pool: asyncpg.Pool) -> str | None:
        now = self._now().astimezone(UTC)
        today = now.date()
        if now.hour < self._utc_hour or self._done_day == today:
            return None
        job_id = await queue.enqueue(
            pool,
            ASSISTANT_PURGE,
            {"purpose": "daily_schedule"},
            idempotency_key=schedule_key(today),
            max_attempts=MAX_ATTEMPTS,
            created_by=SCHEDULER,
        )
        await queue.prune(pool, ASSISTANT_PURGE, HISTORY_DAYS)
        self._done_day = today
        return job_id
