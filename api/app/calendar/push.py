"""``crm_calendar_push`` (AA-1011 part 3): the one-way push of a member's departures and tasks into their own Google /
Microsoft 365 calendar (crm-089 ``crm.calendar_connection``; the provider APIs in :mod:`app.calendar.oauth_sync`).

**What is pushed**: the ``departure`` and ``task`` events of :func:`app.calendar.events.events` (the same source as the
in-app calendar and the ICS feed), the member's own (scope ``mine``) or the agency's (scope ``agency``), from
``crm.calendar_push.past_days`` before today to ``crm.calendar_push.window_days`` after it (the agency's timezone).
Each event gets a title the member reads at a glance and a one-line link back to the CRM on the agency host
(:mod:`app.calendar.push_text`, S310: "Departure: <trip title> (<n> travellers)", "Task: <task kind> · <trip title>";
only what the CRM shows the member on that trip, never a client record's name, an e-mail or an amount).

**How (idempotent by external event id)**: one run lists the CRM's own events of the connection in the window (each
carries its CRM key and a digest of what was written, :class:`app.calendar.oauth_sync.RemoteEvent`), then creates the
missing ones, updates the changed ones and deletes the ones the CRM no longer has (a cancelled trip, a done task, a
moved date), at most ``crm.calendar_push.batch_size`` writes a run; the rest waits for the next run. Nothing about the
events is stored in the CRM: a run that stopped half way is finished by the next one. Events outside the window are
left as they are.

**Disconnect** (status ``revoked``, :func:`app.calendar.connections.disconnect`), or a member who is no longer active:
the run deletes every CRM event of the connection (any date), then deletes the credential (the connection row goes
with it, crm-089 cascade). It never revokes the grant at the provider: the calendar shares the mailbox's OAuth client,
and a Google revoke cancels the whole grant of that account and client, the member's Gmail mailbox included
(:mod:`app.calendar.oauth_sync`). A provider outage retries the run up to
``crm.calendar_push.max_attempts``; the last attempt (and a refused token) deletes the credential anyway, so a
disconnect never leaves a token behind (events left in the calendar are counted).

**When**: once per hour slot for every connection of every agency (due-now hook :class:`HourlyCalendarPush`, the next
slot is the retry), and at once for one connection after a connect or a disconnect (:func:`enqueue_connection`).

A refused token (``invalid_grant``, 401) or a missing permission leaves the connection active with its
``failure_class`` (the card asks for a reconnect); a good run clears it. Results and logs carry ids, codes and counts
only: never a token, an address or an event text (S310, :func:`result`): the connection id and provider, the counts,
the CRM ids of the events created / updated / deleted (trip ids for departures, task ids for tasks, at most
:data:`IDS_CAP` each), and on a failure the failure class with the provider's reason code and HTTP status
(``provider_reason`` ``insufficientPermissions``, ``provider_status`` 403;
:func:`app.calendar.oauth_sync.provider_reason`).
"""

from __future__ import annotations

import dataclasses
import datetime as dt
import logging
import uuid
from collections import Counter
from collections.abc import Callable
from typing import Any

import asyncpg

from app import plan_lapse
from app import platform_settings as ps
from app.audit_export import registry
from app.calendar import events as calendar_events
from app.calendar import ics, oauth_sync, push_text
from app.errors import Forbidden, NotFound
from app.jobs import queue
from app.jobs.kinds import CALENDAR_PUSH
from app.jobs.queue import Job
from app.mail.providers import AuthRevoked, ProviderError, Transient
from app.tenancy import SystemContext, system_tx
from app.vault import KeyProvider, Vault

log = logging.getLogger(__name__)

ACTOR = "job:crm_calendar_push"
SCHEDULER = "scheduler:crm_calendar_push"
SLOT_SECONDS = 3600  # technical-constant: the hourly sweep (the connect / disconnect nudges run at once)
SWEEP_ATTEMPTS = 1  # technical-constant: a sweep row is not retried, the next slot is its retry
HISTORY_DAYS = 7  # technical-constant: finished rows of this kind kept for the job page
PUSH_KINDS = ("departure", "task")
MODES = ("connect", "disconnect")

CONNECTION_SQL = """
SELECT c.calendar_connection_id, c.member_id, c.provider, c.scope, c.status, c.credential_id, ic.secret_enc,
       (m.status = 'active' AND m.deleted_at IS NULL) AS member_active
  FROM crm.calendar_connection c
  JOIN crm.integration_credential ic ON ic.integration_credential_id = c.credential_id
  JOIN crm.member m ON m.member_id = c.member_id
 WHERE c.calendar_connection_id = $1
"""
LIST_SQL = "SELECT calendar_connection_id FROM crm.calendar_connection ORDER BY created_at, calendar_connection_id"
ROTATE_SQL = """
UPDATE crm.integration_credential SET secret_enc = $2, last_ok_at = now() WHERE integration_credential_id = $1
"""
RESULT_SQL = """
UPDATE crm.calendar_connection
   SET last_sync_at = now(), last_ok_at = CASE WHEN $2::text IS NULL THEN now() ELSE last_ok_at END,
       failure_class = $2, event_count = coalesce($3, event_count)
 WHERE calendar_connection_id = $1 AND status = 'active'
"""
DELETE_CREDENTIAL_SQL = "DELETE FROM crm.integration_credential WHERE integration_credential_id = $1"
FAILURE_CLASSES = frozenset({"auth_revoked", "permission_missing", "vendor_rejected", "rate_limited", "unreachable"})
# AA's own OAuth client refused at the token endpoint (a configuration of AA, not the member's grant): the refresh
# raises Transient (the mailbox keeps that class); the push records vendor_rejected so the card asks no reconnect.
AA_CLIENT_REASONS = frozenset({"invalid_client", "unauthorized_client"})
IDS_CAP = 50  # technical-constant: CRM ids listed per action in a job result (the counts give the totals)
# The CRM event key -> the id key of the job result: departure-<trip id>, task-<task id> (events.py ``id``).
KEY_IDS = {"departure": "trip_ids", "task": "task_ids"}
ACTIONS = ("created", "updated", "deleted")


@dataclasses.dataclass(frozen=True)
class Limits:
    window_days: int
    past_days: int
    batch_size: int

    @classmethod
    def read(cls) -> Limits:
        return cls(
            window_days=int(ps.get(ps.CALENDAR_PUSH_WINDOW_DAYS)),
            past_days=int(ps.get(ps.CALENDAR_PUSH_PAST_DAYS)),
            batch_size=int(ps.get(ps.CALENDAR_PUSH_BATCH_SIZE)),
        )


@dataclasses.dataclass
class Plan:
    creates: list[oauth_sync.PushEvent]
    updates: list[tuple[str, oauth_sync.PushEvent]]
    deletes: list[oauth_sync.RemoteEvent]

    @property
    def size(self) -> int:
        return len(self.creates) + len(self.updates) + len(self.deletes)


def plan(desired: list[oauth_sync.PushEvent], remote: list[oauth_sync.RemoteEvent]) -> Plan:
    """What makes the calendar match ``desired``: creates, updates (the digest changed), deletes (not desired any more,
    or a second copy of one key)."""
    wanted = {e.key: e for e in desired}
    seen: set[str] = set()
    out = Plan(creates=[], updates=[], deletes=[])
    for r in remote:
        if r.key not in wanted or r.key in seen:
            out.deletes.append(r)
            continue
        seen.add(r.key)
        if r.digest != wanted[r.key].digest():
            out.updates.append((r.event_id, wanted[r.key]))
    out.creates = [e for k, e in wanted.items() if k not in seen]
    return out


def to_push(event: dict[str, Any], tz: dt.tzinfo, web_origin: str, locale: str | None = None) -> oauth_sync.PushEvent:
    starts = event.get("starts_at")
    return oauth_sync.PushEvent(
        key=str(event["id"]),
        summary=push_text.title(event, locale),
        description=push_text.description(event, web_origin, locale),
        all_day=bool(event.get("all_day", True)),
        day=event["date"],
        starts_at=starts,
        ends_at=(starts + dt.timedelta(minutes=ics.TASK_MINUTES)) if starts is not None else None,
        timezone=str(tz),
    )


async def desired_events(
    ctx: SystemContext, row: Any, limits: Limits, now: dt.datetime, web_origin: str
) -> tuple[list[oauth_sync.PushEvent], dt.datetime, dt.datetime]:
    """The connection's events in its window, and the window as times (for the provider's list)."""
    tz = calendar_events.zone(await ctx.conn.fetchval(calendar_events.TZ_SQL, calendar_events.DEFAULT_TZ))
    today = now.astimezone(tz).date()
    first, last = today - dt.timedelta(days=limits.past_days), today + dt.timedelta(days=limits.window_days)
    member = row["member_id"] if row["scope"] == "mine" else None
    items = await calendar_events.events(ctx, start=first, end=last, member_id=member, tz=tz)
    pushed = [to_push(e, tz, web_origin) for e in items if e["kind"] in PUSH_KINDS]
    since = dt.datetime.combine(first, dt.time.min, tz)
    until = dt.datetime.combine(last + dt.timedelta(days=1), dt.time.min, tz)
    return pushed, since, until


@dataclasses.dataclass
class Runtime:
    keys: KeyProvider | None
    clients: dict[str, Any]
    web_origin: str = ""


@dataclasses.dataclass
class _Loaded:
    row: Any
    secret: dict[str, Any]
    remove: bool
    desired: list[oauth_sync.PushEvent]
    since: dt.datetime | None
    until: dt.datetime | None
    rotated: dict[str, Any] | None = None


async def _load(
    pool: asyncpg.Pool, runtime: Runtime, tenant_id: uuid.UUID, connection_id: uuid.UUID, now: dt.datetime
) -> _Loaded | None:
    async with system_tx(pool, tenant_id, actor=ACTOR) as ctx:
        row = await ctx.conn.fetchrow(CONNECTION_SQL, connection_id)
        if row is None:
            return None
        vault = Vault(runtime.keys, ctx)  # type: ignore[arg-type]
        secret = await oauth_sync.open_secret(vault, row["credential_id"], row["secret_enc"])
        remove = row["status"] != "active" or not row["member_active"]
        if remove:
            return _Loaded(row, secret, True, [], None, None)
        await plan_lapse.guard_job(ctx, CALENDAR_PUSH)  # AA-1189 D6: a removal still runs, a push does not
        desired, since, until = await desired_events(ctx, row, Limits.read(), now, runtime.web_origin)
        return _Loaded(row, secret, False, desired, since, until)


@dataclasses.dataclass
class Progress:
    """What one run wrote so far, by CRM event key (kept when a provider error stops the run half way)."""

    created: list[str] = dataclasses.field(default_factory=list)
    updated: list[str] = dataclasses.field(default_factory=list)
    deleted: list[str] = dataclasses.field(default_factory=list)

    @property
    def total(self) -> int:
        return len(self.created) + len(self.updated) + len(self.deleted)


async def _apply(
    client: Any, token: str, connection_id: uuid.UUID, todo: Plan, budget: int, done: Progress
) -> Progress:
    for event in todo.creates:
        if done.total >= budget:
            return done
        await client.create(token, connection_id, event)
        done.created.append(event.key)
    for external, event in todo.updates:
        if done.total >= budget:
            return done
        await client.update(token, connection_id, external, event)
        done.updated.append(event.key)
    for remote in todo.deletes:
        if done.total >= budget:
            return done
        await client.delete(token, remote.event_id)
        done.deleted.append(remote.key)
    return done


def _key_id(key: str) -> tuple[str, str] | None:
    """``departure-<uuid>`` -> (``trip_ids``, uuid); None for a key of another shape (never put in a result)."""
    kind, _, raw = key.partition("-")
    try:
        return (KEY_IDS[kind], str(uuid.UUID(raw))) if kind in KEY_IDS else None
    except ValueError:
        return None


def result(loaded: Any, outcome: str, done: Progress | None = None, **extra: Any) -> dict[str, Any]:
    """A job result of one connection: ids, codes and counts only (``app.jobs.payload_guard``), e.g.
    ``{"outcome": "pushed", "calendar_connection_id", "provider": "google", "created_count": 2, ...,
    "created_trip_ids": [...], "deleted_task_ids": [...]}``."""
    row = loaded.row
    out: dict[str, Any] = {"outcome": outcome, "calendar_connection_id": str(row["calendar_connection_id"]),
                           "provider": row["provider"]}  # fmt: skip
    if done is not None:
        for action in ACTIONS:
            keys = getattr(done, action)
            out[f"{action}_count"] = len(keys)
            for key in keys:
                parsed = _key_id(key)
                if parsed is not None and len(out.setdefault(f"{action}_{parsed[0]}", [])) < IDS_CAP:
                    out[f"{action}_{parsed[0]}"].append(parsed[1])
    return out | {k: v for k, v in extra.items() if v is not None}


async def _finish(
    pool: asyncpg.Pool,
    runtime: Runtime,
    tenant_id: uuid.UUID,
    loaded: _Loaded,
    *,
    failure: str | None,
    count: int | None,
) -> None:
    async with system_tx(pool, tenant_id, actor=ACTOR) as ctx:
        credential = loaded.row["credential_id"]
        if loaded.remove:
            await ctx.conn.execute(DELETE_CREDENTIAL_SQL, credential)  # the connection goes with it (crm-089)
            ctx.audit("calendar_disconnect", "allowed", "calendar_connection",
                      str(loaded.row["calendar_connection_id"]), reason="credential_deleted")  # fmt: skip
            return
        await _rotate(ctx, runtime, loaded)
        await ctx.conn.execute(RESULT_SQL, loaded.row["calendar_connection_id"], failure, count)


async def _rotate(ctx: SystemContext, runtime: Runtime, loaded: _Loaded) -> None:
    """Store the refresh token the provider rotated (Microsoft on every refresh, Google sometimes)."""
    if loaded.rotated is not None:
        vault = Vault(runtime.keys, ctx)  # type: ignore[arg-type]
        sealed = await oauth_sync.seal_secret(vault, loaded.row["credential_id"], loaded.rotated)
        await ctx.conn.execute(ROTATE_SQL, loaded.row["credential_id"], sealed)


async def _push(
    pool: asyncpg.Pool, runtime: Runtime, tenant_id: uuid.UUID, loaded: _Loaded, client: Any, done: Progress
) -> dict[str, Any]:
    connection_id = loaded.row["calendar_connection_id"]
    token, loaded.rotated = await client.access_token(loaded.secret)
    remote = await client.list_ours(token, connection_id, loaded.since, loaded.until)
    todo = plan(loaded.desired, remote)
    # A removal deletes every listed event in one run (the token goes at its end); a push stays within the batch.
    budget = todo.size if loaded.remove else Limits.read().batch_size
    await _apply(client, token, connection_id, todo, budget, done)
    left = todo.size - done.total
    if loaded.remove:
        await _finish(pool, runtime, tenant_id, loaded, failure=None, count=None)
        return result(loaded, "removed", done, left_count=left)
    count = max(len(remote) + len(done.created) - len(done.deleted), 0)
    await _finish(pool, runtime, tenant_id, loaded, failure=None, count=count)
    return result(loaded, "pushed", done, left_count=left)


async def _failed(
    pool: asyncpg.Pool,
    runtime: Runtime,
    tenant_id: uuid.UUID,
    loaded: _Loaded,
    exc: ProviderError,
    final: bool,
    done: Progress,
) -> dict[str, Any]:
    transient = isinstance(exc, Transient)
    code = exc.code if exc.code in FAILURE_CLASSES else ("unreachable" if transient else "vendor_rejected")
    if exc.provider_reason in AA_CLIENT_REASONS:
        code = "vendor_rejected"
    log.warning("calendar_push_provider_error connection_id=%s provider=%s reason_code=%s provider_status=%s "
                "provider_reason=%s removal=%s final=%s done=%d", loaded.row["calendar_connection_id"],
                loaded.row["provider"], code, exc.provider_status, exc.provider_reason, loaded.remove, final,
                done.total)  # fmt: skip
    why = {"reason_code": code, "provider_reason": exc.provider_reason, "provider_status": exc.provider_status}
    if loaded.remove:
        if transient and not final:
            async with system_tx(pool, tenant_id, actor=ACTOR) as ctx:
                await _rotate(ctx, runtime, loaded)
            raise exc  # retried; the last attempt deletes the token whatever happens
        await _finish(pool, runtime, tenant_id, loaded, failure=None, count=None)
        return result(loaded, "removed_with_error", done, **why)
    await _finish(pool, runtime, tenant_id, loaded, failure=code, count=None)
    return result(loaded, "auth_failed" if isinstance(exc, AuthRevoked) else "failed", done, **why)


async def sync_connection(
    pool: asyncpg.Pool,
    runtime: Runtime,
    tenant_id: uuid.UUID,
    connection_id: uuid.UUID,
    *,
    now: dt.datetime,
    final_attempt: bool = True,
) -> dict[str, Any]:
    """One connection: push (or remove), then record the result. Returns ``{"outcome", <counts>}``. Raises
    :class:`Transient` only when the run should be retried (a removal before its last attempt)."""
    loaded = await _load(pool, runtime, tenant_id, connection_id, now)
    if loaded is None:
        return {"outcome": "gone"}
    client = runtime.clients.get(loaded.row["provider"])
    if client is None or not client.configured:
        if loaded.remove:  # nothing can reach the calendar: the token goes at once
            await _finish(pool, runtime, tenant_id, loaded, failure=None, count=None)
            return result(loaded, "removed_not_configured")
        return result(loaded, "not_configured")
    done = Progress()
    try:
        return await _push(pool, runtime, tenant_id, loaded, client, done)
    except ProviderError as exc:
        return await _failed(pool, runtime, tenant_id, loaded, exc, final_attempt, done)


async def _connections(pool: asyncpg.Pool, tenant_id: uuid.UUID) -> list[uuid.UUID]:
    async with system_tx(pool, tenant_id, actor=ACTOR) as ctx:
        return [r["calendar_connection_id"] for r in await ctx.conn.fetch(LIST_SQL)]


class CalendarPush:
    """The ``crm_calendar_push`` handler. A row naming one connection (``tenant_id`` + ``calendar_connection_id``,
    a connect or a disconnect) runs it; a slot row runs every connection of every agency."""

    def __init__(self, runtime: Runtime, now: Callable[[], dt.datetime] = lambda: dt.datetime.now(dt.UTC)) -> None:
        self._runtime = runtime
        self._now = now

    async def __call__(self, pool: asyncpg.Pool, job: Job) -> dict[str, Any]:
        if self._runtime.keys is None:
            log.info("calendar_push not_configured")
            return {"status": "not_configured"}
        payload = job.payload or {}
        if payload.get("calendar_connection_id") and payload.get("tenant_id"):
            return await self._one(pool, job, uuid.UUID(payload["tenant_id"]),
                                   uuid.UUID(payload["calendar_connection_id"]))  # fmt: skip
        return await self._sweep(pool)

    async def _one(
        self, pool: asyncpg.Pool, job: Job, tenant_id: uuid.UUID, connection_id: uuid.UUID
    ) -> dict[str, Any]:
        try:
            result = await sync_connection(pool, self._runtime, tenant_id, connection_id, now=self._now(),
                                           final_attempt=job.attempt >= job.max_attempts)  # fmt: skip
        except (Forbidden, NotFound):  # the agency is locked or gone: nothing to do for it now
            return {"status": "ok", "outcome": "skipped_agency", "calendar_connection_id": str(connection_id)}
        _log_one(connection_id, result)
        return {"status": "ok", "calendar_connection_id": str(connection_id), **result}

    async def _sweep(self, pool: asyncpg.Pool) -> dict[str, Any]:
        tally = _Sweep()
        for agency in await registry.agencies(pool):
            try:
                ids = await _connections(pool, agency.tenant_id)
            except (Forbidden, NotFound):
                continue
            for connection_id in ids:
                try:
                    result = await sync_connection(
                        pool, self._runtime, agency.tenant_id, connection_id, now=self._now()
                    )
                    _log_one(connection_id, result)
                    tally.add(connection_id, result)
                except (Forbidden, NotFound):
                    tally.outcomes["skipped_agency"] += 1
                except Exception as exc:  # noqa: BLE001 — one connection's error must not hold every later one
                    tally.errors[type(exc).__name__] += 1
                    tally.failed.append(str(connection_id))
                    log.error("calendar_push_failed connection_id=%s error_class=%s", connection_id, type(exc).__name__)
        out = tally.result()
        log.info("calendar_push_summary %s", " ".join(f"{k}={v}" for k, v in out.items() if not k.endswith("_ids")))
        return out


def _log_one(connection_id: uuid.UUID, result: dict[str, Any]) -> None:
    """One line per connection run: codes and counts (the ids stay in the job result)."""
    log.info("calendar_push_one connection_id=%s provider=%s outcome=%s created=%s updated=%s deleted=%s left=%s "
             "reason_code=%s provider_status=%s provider_reason=%s", connection_id, result.get("provider"),
             result.get("outcome"), result.get("created_count"), result.get("updated_count"),
             result.get("deleted_count"), result.get("left_count"), result.get("reason_code"),
             result.get("provider_status"), result.get("provider_reason"))  # fmt: skip


@dataclasses.dataclass
class _Sweep:
    """The sweep's result: outcomes, writes and failure classes as counts, the failed connections' ids, the most
    common provider reason (each connection's own line is in the log)."""

    outcomes: Counter[str] = dataclasses.field(default_factory=Counter)
    writes: Counter[str] = dataclasses.field(default_factory=Counter)
    reasons: Counter[str] = dataclasses.field(default_factory=Counter)
    provider_reasons: Counter[str] = dataclasses.field(default_factory=Counter)
    errors: Counter[str] = dataclasses.field(default_factory=Counter)
    failed: list[str] = dataclasses.field(default_factory=list)

    def add(self, connection_id: uuid.UUID, result: dict[str, Any]) -> None:
        self.outcomes[str(result.get("outcome"))] += 1
        for action in ACTIONS:
            self.writes[action] += int(result.get(f"{action}_count") or 0)
        if result.get("reason_code"):
            self.reasons[str(result["reason_code"])] += 1
            self.failed.append(str(connection_id))
        if result.get("provider_reason"):
            self.provider_reasons[str(result["provider_reason"])] += 1

    def result(self) -> dict[str, Any]:
        top = self.provider_reasons.most_common(1)
        return {
            "status": "ok" if not self.errors else "partial",
            **{f"{k}_count": v for k, v in sorted(self.outcomes.items())},
            **{f"{action}_count": self.writes[action] for action in ACTIONS},
            **{f"reason_{k}_count": v for k, v in sorted(self.reasons.items())},
            "error_count": sum(self.errors.values()),
            "reason_code": self.errors.most_common(1)[0][0][:64] if self.errors else None,
            "provider_reason": top[0][0] if top else None,
            "failed_calendar_connection_ids": self.failed[:IDS_CAP],
        }


def build_handler(runtime: Runtime) -> CalendarPush:
    return CalendarPush(runtime)


async def enqueue_connection(conn: Any, tenant_id: uuid.UUID, connection_id: uuid.UUID, mode: str) -> None:
    """One run of one connection now (a connect or a disconnect), in the caller's transaction."""
    if mode not in MODES:
        raise ValueError(mode)
    stamp = int(dt.datetime.now(dt.UTC).timestamp())
    await queue.enqueue(conn, CALENDAR_PUSH, {"tenant_id": str(tenant_id), "calendar_connection_id": str(connection_id),
                                              "mode": mode},
                        idempotency_key=f"{CALENDAR_PUSH}:{connection_id}:{mode}:{stamp}",
                        max_attempts=int(ps.get(ps.CALENDAR_PUSH_MAX_ATTEMPTS)), created_by=SCHEDULER)  # fmt: skip


def schedule_key(now: dt.datetime) -> str:
    return f"{CALENDAR_PUSH}:slot:{int(now.timestamp()) // SLOT_SECONDS}"


class HourlyCalendarPush:
    """Worker maintenance hook: one ``crm_calendar_push`` sweep per hour slot, due now, never ahead."""

    def __init__(self, now: Callable[[], dt.datetime] = lambda: dt.datetime.now(dt.UTC)) -> None:
        self._now = now
        self._done_slot: str | None = None

    async def __call__(self, pool: asyncpg.Pool) -> str | None:
        key = schedule_key(self._now())
        if self._done_slot == key:
            return None
        job_id = await queue.enqueue(pool, CALENDAR_PUSH, {"purpose": "slot_schedule"}, idempotency_key=key,
                                     max_attempts=SWEEP_ATTEMPTS, created_by=SCHEDULER)  # fmt: skip
        await queue.prune(pool, CALENDAR_PUSH, HISTORY_DAYS)
        self._done_slot = key
        return job_id
