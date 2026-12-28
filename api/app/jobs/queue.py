"""SQL operations on ``crm.job`` (crm-001, ADR 0003a template). Ported from AA-Booking ``app/jobs/queue.py``.

Same semantics as CIS ``shared/jobs/queue.py`` (ADR 0003): every state change is one UPDATE guarded by the expected
status and, for a running job, by ``locked_by`` — so a worker that lost its lease can never overwrite what the reaper
or another worker already did. Kinds are ``crm_*`` (CHECK ``job_kind_chk`` in crm-001).

A job with ``cancel_requested`` is never claimed, and the reaper, :func:`release` and a retryable :func:`fail` end it as
``cancelled`` instead of putting it back in the queue. Each claim records ``progress.attempt_started_at`` (the first
attempt's ``started_at`` is kept), and a graceful shutdown releases a running job at once (:func:`release`) instead of
leaving it to the lease expiry.

Personal data never enters a job row (DM-6.3; crm-001 column comments): :func:`enqueue` checks the payload with
:func:`app.jobs.payload_guard.check_payload` (ids only), and the worker stores an error's class name, never its message.
"""

from __future__ import annotations

import json
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any

import asyncpg

from app.jobs.payload_guard import check_payload

BACKOFF_BASE_SECONDS = 30
BACKOFF_MAX_SECONDS = 900
# A job whose worker keeps stopping mid-run (e.g. the task is replaced each time the job runs) is failed after this
# many releases instead of looping forever: a release does not count as an attempt (same cap as CIS MAX_RELEASES).
MAX_RELEASES = 3


@dataclass(frozen=True)
class Job:
    id: str
    kind: str
    payload: dict[str, Any]
    attempt: int
    max_attempts: int


def backoff_seconds(attempt: int) -> int:
    """Delay before retry number ``attempt`` (1-based): 30 s, 60 s, 120 s, ... capped at 15 min."""
    return min(BACKOFF_BASE_SECONDS * 2 ** max(attempt - 1, 0), BACKOFF_MAX_SECONDS)


def _payload(value: Any) -> dict[str, Any]:
    return json.loads(value) if isinstance(value, str) else dict(value or {})


async def enqueue(
    conn: asyncpg.Connection | asyncpg.Pool,
    kind: str,
    payload: dict[str, Any],
    *,
    idempotency_key: str | None = None,
    delay_seconds: float = 0,
    max_attempts: int = 5,
    created_by: str = "system",
) -> str | None:
    """Queue a job. Returns its id, or None when the idempotency key already holds a job. Pass a connection to enqueue
    inside a caller's transaction. Raises :class:`~app.jobs.payload_guard.PersonalDataInPayload` for a payload key that
    is not an id or an allowed control key."""
    check_payload(payload)
    return await conn.fetchval(
        """
        INSERT INTO crm.job (kind, payload, idempotency_key, max_attempts, created_by, run_after)
        VALUES ($1, $2::jsonb, $3, $4, $5, now() + make_interval(secs => $6))
        ON CONFLICT DO NOTHING
        RETURNING id::text
        """,
        kind,
        json.dumps(payload),
        idempotency_key,
        max_attempts,
        created_by,
        float(delay_seconds),
    )


async def record_alert(
    conn: asyncpg.Connection | asyncpg.Pool, kind: str, idempotency_key: str, payload: dict[str, Any]
) -> str | None:
    """S263 (app.observability.ops_alerts): write the ledger row of an ops alert, already ``succeeded`` (no worker runs
    it). Returns its id, or None when the key already holds a row (this alert was sent). Ids-only payload, like every
    job row."""
    check_payload(payload)
    return await conn.fetchval(
        """
        INSERT INTO crm.job (kind, payload, status, idempotency_key, max_attempts, created_by, started_at,
                             finished_at, result)
        VALUES ($1, $2::jsonb, 'succeeded', $3, 1, 'ops_alerts', now(), now(), '{"status": "published"}'::jsonb)
        ON CONFLICT DO NOTHING
        RETURNING id::text
        """,
        kind,
        json.dumps(payload),
        idempotency_key,
    )


async def forget_alert(conn: asyncpg.Connection | asyncpg.Pool, job_id: str) -> None:
    """S263: drop the ledger row of an alert whose publish failed, so the next tick retries it."""
    await conn.execute("DELETE FROM crm.job WHERE id = $1::uuid AND status = 'succeeded'", job_id)


# AA-969 (CRM-37a, card R "a noisy tenant cannot push another tenant past the SLO"): the worker is serial, so a plain
# oldest-first claim lets one agency that queued many jobs (a client import in batches, a mail history import, a burst
# of messages) hold every other agency's jobs behind its whole backlog. The claim is therefore **fair per agency**
# (``payload->>'tenant_id'``): a due row's turn is its rank inside its agency (oldest = 1) plus the number of the
# agency's jobs running or finished in the last FAIR_RECENT_S seconds, and the lowest turn goes first (then the
# oldest). An agency that was just served waits for the others' turn; inside one agency the order stays oldest first.
# A row without an agency (recurring kinds, platform jobs) is its own group (``id``) with no history, so it is never
# queued behind an agency's backlog. Every due row is ranked inside its agency (no global oldest-N window: a window
# would hold only the noisy agency's rows once its backlog is longer than the window, and the calm agency's job would
# wait behind it again, review finding F3), and only each agency's FAIR_HEADS oldest rows are candidates (more than one,
# so a head row another worker holds under SKIP LOCKED does not leave its agency without a candidate). The cost is one
# scan of the due rows (the partial index crm-001 job_queued_due_idx) and a sort by agency per claim, linear in the due
# queue; the recent count reads the finished_at index (crm-001 job_finished_idx).
FAIR_HEADS = 3
FAIR_RECENT_S = 300

CLAIM_SQL = """
UPDATE crm.job SET status = 'running', attempt = attempt + 1,
       locked_by = $1, locked_until = now() + make_interval(secs => $3),
       started_at = coalesce(started_at, now()),
       progress = progress || jsonb_build_object('attempt_started_at', now())
WHERE id = (
    WITH due AS (
        SELECT id, run_after, created_at,
               row_number() OVER (PARTITION BY coalesce(payload->>'tenant_id', id::text)
                                  ORDER BY run_after, created_at) AS rn,
               payload->>'tenant_id' AS grp
          FROM crm.job
         WHERE status = 'queued' AND run_after <= now() AND NOT cancel_requested
           AND kind = ANY($2::text[])
    ), served AS (
        SELECT payload->>'tenant_id' AS grp, count(*) AS n
          FROM crm.job
         WHERE (status = 'running' OR finished_at > now() - make_interval(secs => $5))
           AND payload ? 'tenant_id'
         GROUP BY 1
    ), ranked AS (
        SELECT due.id, due.run_after, due.created_at, due.rn + coalesce(served.n, 0) AS turn
          FROM due LEFT JOIN served ON served.grp = due.grp
         WHERE due.rn <= $4
    )
    SELECT j.id
      FROM crm.job j
      JOIN ranked ON ranked.id = j.id
     WHERE j.status = 'queued' AND NOT j.cancel_requested
     ORDER BY ranked.turn, ranked.run_after, ranked.created_at
     LIMIT 1
     FOR UPDATE OF j SKIP LOCKED
)
RETURNING id::text, kind, payload, attempt, max_attempts
"""


async def claim(pool: asyncpg.Pool, worker_id: str, kinds: list[str], lease_seconds: int) -> Job | None:
    """Claim the next due job of one of ``kinds``, never one with a cancel request: fair per agency, oldest first
    inside an agency (:data:`CLAIM_SQL`). ``started_at`` keeps the first attempt's time;
    ``progress.attempt_started_at`` is this attempt's (F18)."""
    row = await pool.fetchrow(CLAIM_SQL, worker_id, kinds, lease_seconds, FAIR_HEADS, FAIR_RECENT_S)
    if row is None:
        return None
    return Job(row["id"], row["kind"], _payload(row["payload"]), row["attempt"], row["max_attempts"])


async def heartbeat(pool: asyncpg.Pool, job_id: str, worker_id: str, lease_seconds: int) -> bool:
    """Extend the lease. False when the job is no longer ours (reaped or finished elsewhere)."""
    row = await pool.fetchval(
        """
        UPDATE crm.job SET locked_until = now() + make_interval(secs => $3)
        WHERE id = $1::uuid AND status = 'running' AND locked_by = $2
        RETURNING 1
        """,
        job_id,
        worker_id,
        lease_seconds,
    )
    return row is not None


async def complete(pool: asyncpg.Pool, job_id: str, worker_id: str, result: dict[str, Any] | None) -> bool:
    row = await pool.fetchval(
        """
        UPDATE crm.job SET status = 'succeeded', result = $3::jsonb, error = NULL,
               locked_by = NULL, locked_until = NULL, finished_at = now()
        WHERE id = $1::uuid AND status = 'running' AND locked_by = $2
        RETURNING 1
        """,
        job_id,
        worker_id,
        json.dumps(result) if result is not None else None,
    )
    return row is not None


async def fail(pool: asyncpg.Pool, job: Job, worker_id: str, error: str, *, retryable: bool) -> str:
    """Re-queue with backoff while attempts remain (and the error is retryable), else fail. A retryable failure of a
    job with a cancel request ends it as ``cancelled`` (the claim would never pick it up again).
    Returns the new status, or '' when the job was no longer ours."""
    if retryable and job.attempt < job.max_attempts:
        status = await pool.fetchval(
            """
            UPDATE crm.job SET status = CASE WHEN cancel_requested THEN 'cancelled' ELSE 'queued' END,
                   error = $3,
                   run_after = now() + make_interval(secs => $4),
                   finished_at = CASE WHEN cancel_requested THEN now() ELSE finished_at END,
                   locked_by = NULL, locked_until = NULL
            WHERE id = $1::uuid AND status = 'running' AND locked_by = $2
            RETURNING status
            """,
            job.id,
            worker_id,
            error,
            backoff_seconds(job.attempt),
        )
        return status or ""
    row = await pool.fetchval(
        """
        UPDATE crm.job SET status = 'failed', error = $3,
               locked_by = NULL, locked_until = NULL, finished_at = now()
        WHERE id = $1::uuid AND status = 'running' AND locked_by = $2
        RETURNING 1
        """,
        job.id,
        worker_id,
        error,
    )
    return "failed" if row else ""


async def release(pool: asyncpg.Pool, job_id: str, worker_id: str) -> str:
    """Graceful shutdown (port of CIS ``shared/jobs/queue.py`` ``release``): back to the queue at once, due now, and
    the interrupted attempt is not counted. Returns the new status: 'queued', 'cancelled' (a cancel was requested),
    'failed' (released ``MAX_RELEASES`` times), or '' when the job was no longer ours."""
    status = await pool.fetchval(
        """
        WITH cur AS (
            SELECT coalesce((progress->>'releases')::int, 0) + 1 AS releases, cancel_requested
            FROM crm.job WHERE id = $1::uuid
        )
        UPDATE crm.job j SET
            status = CASE WHEN cur.cancel_requested THEN 'cancelled'
                          WHEN cur.releases >= $3 THEN 'failed' ELSE 'queued' END,
            attempt = greatest(j.attempt - 1, 0),
            error = CASE WHEN cur.cancel_requested THEN 'cancelled (cancel requested; released on shutdown)'
                         WHEN cur.releases >= $3 THEN 'stopped mid-run ' || cur.releases
                              || ' times (the worker process keeps stopping while this job runs)'
                         ELSE j.error END,
            finished_at = CASE WHEN cur.cancel_requested OR cur.releases >= $3 THEN now() ELSE j.finished_at END,
            run_after = now(), locked_by = NULL, locked_until = NULL,
            progress = j.progress || jsonb_build_object('released', true, 'releases', cur.releases)
        FROM cur
        WHERE j.id = $1::uuid AND j.status = 'running' AND j.locked_by = $2
        RETURNING j.status
        """,
        job_id,
        worker_id,
        MAX_RELEASES,
    )
    return status or ""


async def reap(pool: asyncpg.Pool) -> dict[str, int]:
    """Jobs whose lease expired (the worker died): re-queue while attempts remain, else fail; a job with a cancel
    request is cancelled instead of re-queued (as in CIS)."""
    requeued = await pool.fetchval(
        """
        WITH r AS (
            UPDATE crm.job SET status = 'queued', run_after = now(), locked_by = NULL,
                   locked_until = NULL, error = 'lease expired (worker stopped); re-queued'
            WHERE status = 'running' AND locked_until < now() AND attempt < max_attempts
              AND NOT cancel_requested
            RETURNING 1
        )
        SELECT count(*) FROM r
        """
    )
    ended = await pool.fetchrow(
        """
        WITH f AS (
            UPDATE crm.job SET status = CASE WHEN cancel_requested THEN 'cancelled' ELSE 'failed' END,
                   error = CASE WHEN cancel_requested THEN 'cancelled (cancel requested; lease expired)'
                                ELSE 'lease expired (worker stopped); no attempts left' END,
                   locked_by = NULL, locked_until = NULL, finished_at = now()
            WHERE status = 'running' AND locked_until < now()
            RETURNING status
        )
        SELECT count(*) FILTER (WHERE status = 'failed') AS failed,
               count(*) FILTER (WHERE status = 'cancelled') AS cancelled
        FROM f
        """
    )
    return {
        "requeued": int(requeued or 0),
        "failed": int(ended["failed"] or 0) if ended else 0,
        "cancelled": int(ended["cancelled"] or 0) if ended else 0,
    }


async def active_count(pool: asyncpg.Pool, exempt_kinds: Iterable[str] = ()) -> dict[str, Any]:
    """Queued + running jobs right now, with no time filter, for the deploy gate (AA-751 B3; same contract as CIS
    ``shared/jobs/queue.py`` ``active_count`` plus ``by_kind``). A deploy stops the task, so any such job would be
    interrupted. Rows of ``exempt_kinds`` are not counted. One GROUP BY query."""
    rows = await pool.fetch(
        """
        SELECT status, kind, count(*)::int AS n
        FROM crm.job
        WHERE status IN ('queued', 'running') AND NOT (kind = ANY($1::text[]))
        GROUP BY status, kind
        """,
        sorted(exempt_kinds),
    )
    by_status: dict[str, int] = {}
    by_kind: dict[str, int] = {}
    for r in rows:
        by_status[r["status"]] = by_status.get(r["status"], 0) + r["n"]
        by_kind[r["kind"]] = by_kind.get(r["kind"], 0) + r["n"]
    return {"active": sum(by_status.values()), "by_status": by_status, "by_kind": dict(sorted(by_kind.items()))}


async def blocking_count(pool: asyncpg.Pool, kinds: Iterable[str], horizon_seconds: int) -> dict[str, dict[str, int]]:
    """Rows of ``kinds`` that block a deploy, per kind (AA-993 G5: the deploy-blocking kinds the deploy gate checks):
    ``running`` ones, and ``due`` ones (``queued``, ``run_after`` within ``horizon_seconds``). A due queued row counts
    because the preflight runs before the image build and the old task keeps claiming until its SIGTERM minutes later:
    it would claim the row and be stopped mid-run. A queued row due later waits for whichever task is live then. One
    GROUP BY query (same as AA-Booking ``queue.blocking_count``)."""
    rows = await pool.fetch(
        """
        SELECT CASE WHEN status = 'running' THEN 'running' ELSE 'due' END AS what, kind, count(*)::int AS n
        FROM crm.job
        WHERE kind = ANY($1::text[])
          AND (status = 'running' OR (status = 'queued' AND run_after <= now() + make_interval(secs => $2)))
        GROUP BY 1, 2
        """,
        sorted(kinds),
        horizon_seconds,
    )
    out: dict[str, dict[str, int]] = {"running": {}, "due": {}}
    for r in sorted(rows, key=lambda r: r["kind"]):
        if r["n"]:
            out[r["what"]][r["kind"]] = r["n"]
    return out


async def prune(pool: asyncpg.Pool, kind: str, keep_days: int) -> int:
    """Delete finished jobs of a recurring kind older than ``keep_days`` (the heartbeat runs every minute; its history
    is only useful for recent debugging)."""
    deleted = await pool.fetchval(
        """
        WITH d AS (
            DELETE FROM crm.job
            WHERE kind = $1 AND status IN ('succeeded', 'cancelled')
              AND finished_at < now() - make_interval(days => $2)
            RETURNING 1
        )
        SELECT count(*) FROM d
        """,
        kind,
        keep_days,
    )
    return int(deleted or 0)


async def last_result(pool: asyncpg.Pool, kind: str, *, skip_reason_code: str) -> dict[str, Any] | None:
    """The result of the newest succeeded job of ``kind`` whose result is not marked ``reason_code`` =
    ``skip_reason_code`` (AA-1396: the previous run of a retention kind, a run stopped by the growth rule left out)."""
    raw = await pool.fetchval(
        """
        SELECT result::text FROM crm.job
         WHERE kind = $1 AND status = 'succeeded' AND result IS NOT NULL
           AND coalesce(result ->> 'reason_code', '') <> $2
         ORDER BY created_at DESC, id
         LIMIT 1
        """,
        kind,
        skip_reason_code,
    )
    return _payload(raw) if raw is not None else None


async def latest_run(pool: asyncpg.Pool, kind: str) -> dict[str, Any] | None:
    """The newest finished run of ``kind``, whatever its end: ``status``, ``finished_at`` and its ``result`` (counts and
    codes, ``{}`` for a failed one). AA-704: the staff view of the assistant."""
    row = await pool.fetchrow(
        """
        SELECT status, finished_at, result::text AS result FROM crm.job
         WHERE kind = $1 AND status IN ('succeeded', 'failed') AND finished_at IS NOT NULL
         ORDER BY finished_at DESC, id
         LIMIT 1
        """,
        kind,
    )
    if row is None:
        return None
    result = _payload(row["result"]) if row["result"] is not None else {}
    return {"status": row["status"], "finished_at": row["finished_at"], "result": result}


async def kind_summary(pool: asyncpg.Pool) -> list[dict[str, Any]]:
    """Per kind: queued, running, failed in the last 24 h, age of the oldest due queued row (crm.ops.v1
    ``JobKindRow``; CIS sees CRM jobs, card CRM-08). Counts only."""
    rows = await pool.fetch(
        """
        SELECT kind,
               count(*) FILTER (WHERE status = 'queued')::int AS queued,
               count(*) FILTER (WHERE status = 'running')::int AS running,
               count(*) FILTER (WHERE status = 'failed' AND finished_at > now() - interval '24 hours')::int
                   AS failed_24h,
               extract(epoch FROM now() - min(run_after) FILTER (WHERE status = 'queued' AND run_after <= now()))::int
                   AS oldest_queued_age_s
          FROM crm.job
         WHERE status IN ('queued', 'running') OR (status = 'failed' AND finished_at > now() - interval '24 hours')
         GROUP BY kind
         ORDER BY kind
        """
    )
    return [dict(r) for r in rows]


# ── AA-941: per-agency failed jobs for the L1 console (crm.job has no tenant column: payload->>'tenant_id') ────────
# Only per-agency kinds whose payload names the agency; never payload or result in the answer (they hold trip /
# submission ids). Called with the connection of an open platform context, so the read / retry and its audit event
# commit together.
RETRYABLE_KINDS: tuple[str, ...] = ("crm_intake_process", "crm_dispatch", "crm_offboard")
FAILED_JOBS_DAYS = 7
FAILED_JOBS_LIMIT = 50


async def failed_jobs(conn: asyncpg.Connection, tenant_id: str) -> list[dict[str, Any]]:
    """The agency's failed jobs of the retryable kinds, finished in the last 7 days, newest first (at most 50)."""
    rows = await conn.fetch(
        """
        SELECT id::text AS job_id, kind, attempt, max_attempts, error, finished_at
          FROM crm.job
         WHERE status = 'failed' AND kind = ANY($2::text[]) AND payload->>'tenant_id' = $1
           AND finished_at > now() - make_interval(days => $3)
         ORDER BY finished_at DESC, id
         LIMIT $4
        """,
        tenant_id,
        list(RETRYABLE_KINDS),
        FAILED_JOBS_DAYS,
        FAILED_JOBS_LIMIT,
    )
    return [dict(r) for r in rows]


async def failed_count_24h(conn: asyncpg.Connection, tenant_id: str) -> int:
    """Failed jobs of the agency (any kind whose payload names it) in the last 24 h: the usage meter."""
    return int(
        await conn.fetchval(
            """
            SELECT count(*) FROM crm.job
             WHERE status = 'failed' AND payload->>'tenant_id' = $1 AND finished_at > now() - interval '24 hours'
            """,
            tenant_id,
        )
        or 0
    )


async def retry_failed(conn: asyncpg.Connection, job_id: str, tenant_id: str) -> str | None:
    """Put one failed job of the agency back in the queue, due now, attempts reset. None when no such job (another
    agency's id, another status or kind: the same answer, so ids cannot be probed)."""
    return await conn.fetchval(
        """
        UPDATE crm.job SET status = 'queued', attempt = 0, run_after = now(), error = NULL, result = NULL,
               started_at = NULL, finished_at = NULL, locked_by = NULL, locked_until = NULL, cancel_requested = false,
               progress = progress - 'releases' - 'released'
         WHERE id = $1::uuid AND status = 'failed' AND kind = ANY($3::text[]) AND payload->>'tenant_id' = $2
        RETURNING id::text
        """,
        job_id,
        tenant_id,
        list(RETRYABLE_KINDS),
    )


# ── AA-1171: the last alert of each ops check (crm.ops.v1 1.17 GET /ops-checks) ───────────────────────────────────
# The ledger rows of app.observability.ops_alerts (kind crm_ops_alert, idempotency key crm_ops_alert:<check>:<scope>).
LAST_ALERTS_SQL = """
    SELECT split_part(idempotency_key, ':', 2) AS check_key, max(created_at) AS last_at
      FROM crm.job
     WHERE kind = $1 AND created_at >= now() - interval '7 days'
     GROUP BY 1
"""


async def last_alerts(pool: asyncpg.Pool, kind: str) -> dict[str, Any]:
    """{check: the time of its last alert ledger row in the last 7 days}."""
    return {r["check_key"]: r["last_at"] for r in await pool.fetch(LAST_ALERTS_SQL, kind)}
