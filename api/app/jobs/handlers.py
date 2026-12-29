"""The ``crm.job`` kinds of the skeleton (AA-933): the liveness heartbeat and the job-table retention.

- ``crm_heartbeat`` (every 60 s, one row per minute slot): proves the worker claims and finishes jobs. A due heartbeat
  that stays queued is the "worker stopped" signal (``OldestQueuedAgeSeconds``). Idle-exempt in DB Migrate.
- ``crm_intake_process`` (AA-936, queued by the public intake route with each stored submission): see
  :mod:`app.intake.process`.
- ``crm_placeholder_purge`` (AA-938, hourly, :class:`app.privacy.purge.HourlyPlaceholderPurge`): expired F3
  placeholder maps (24 h), every agency in one DELETE through the crm-009 purge policy.
- ``crm_stage_date_rule`` (AA-943, hourly, :class:`app.stages_job.HourlyStageDateRule`): the trip date rule.
- ``crm_fx_fetch`` (AA-944, daily, :class:`app.fx.fetch.DailyFxSchedule`): the platform FX rates (``FX_PROVIDER``).
- ``crm_membership_pull`` (AA-978, every 20 s, Recurring): the CIS membership feed, :mod:`app.cis.membership_feed`.
  Deploy-gate and DB Migrate idle exempt, like the heartbeat.
- ``crm_booking_sync`` (AA-947, every 60 s, Recurring, plus one-agency nudges): the AA outage queue and the Booking
  event feed, :mod:`app.booking.sync`. Exempt like the membership pull. ``crm_catalog_sync`` (AA-947, hourly,
  :class:`app.catalog.sync.HourlyCatalogSync`): the AA tour cache. ``crm_tour_retired_fanout`` (AA-1093, one row per
  tour retirement or reinstatement the catalog sync stored): the flags and tasks of :mod:`app.catalog.retired`.
- ``crm_ops_release_sync`` (AA-956, hourly, :class:`app.ops_release.job.HourlyOpsReleaseSync`, plus one-trip nudges):
  the Module 8 ops release (create, refresh, T-21 alert, withdraw, purge with a receipt).
- ``crm_calendar_push`` (AA-1011, hourly, :class:`app.calendar.push.HourlyCalendarPush`, plus one row per calendar
  connect / disconnect): the one-way push of departures and tasks into the members' own calendars.
- ``crm_campaign_tick`` (AA-968, CRM-36, hourly, :class:`app.campaigns.send.HourlyCampaignTick`): the live campaigns'
  gates and today's clients up to the mailbox daily limit, one ``crm_dispatch`` row each.
- ``crm_workflow_run`` / ``crm_workflow_tick`` / ``crm_task_digest`` (AA-959, CRM-29a): one workflow run's due
  steps (:mod:`app.workflows.runner`), the hourly tick (:class:`app.workflows.tick.HourlyWorkflowTick`: date and
  special-date triggers, due runs, task dates, the digest) and one agency's morning digest
  (:mod:`app.workflows.digest`).
- ``crm_job_retention`` (daily, :class:`DailyRetentionSchedule`): data standards §7 row ``crm.job`` — succeeded rows
  30 days, cancelled 90 days after ``finished_at``; queued / running never. **Failed rows are kept**: §7 says "archive
  before delete: failed rows only", and the CRM has no archive bucket yet (CRM-04 rest), so nothing that must be
  archived is deleted. A row that another job points at (``parent_job_id``) is kept. DM-7.2: the first runs are DRY RUN
  (counts only) while ``JOB_RETENTION_DRY_RUN`` is on, the default; turning it off is an ops decision recorded in the
  runbook. Deletes go in batches of :data:`BATCH_SIZE` (at most :data:`MAX_BATCHES` per run).

Why the retention kind is not a :class:`~app.jobs.worker.Recurring` kind: a Recurring kind always holds its NEXT
slot's row, queued with a future ``run_after``. The deploy gate (``queue.active_count``) and AA-CIS-Infra DB Migrate
(``db/run_migration.py`` ``JOB_BUSY_SQL``: "any queued (any run_after)") count such a row as busy, and only the
heartbeat is exempt there, so a queued-ahead daily row would block every deploy and every DB Migrate apply of every
owner. The daily run is instead queued by a maintenance hook (AA-Booking ``retention/jobs.py`` ``DailySchedule``,
AA-825) only once it is due, so the row exists only between "due" and "finished".
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from datetime import UTC, date, datetime
from typing import TYPE_CHECKING, Any

import asyncpg

from app.jobs import queue
from app.jobs.kinds import (
    ASSISTANT_PURGE,
    AUDIT_EXPORT,
    AUDIT_RETENTION,
    BOOKING_SYNC,
    CALENDAR_PUSH,
    CAMPAIGN_TICK,
    CATALOG_SYNC,
    CLIENT_IMPORT,
    DATA_EXPORT,
    DISPATCH,
    ENTITLEMENT_PULL,
    FX_FETCH,
    HEARTBEAT,
    INTAKE_PROCESS,
    JOB_RETENTION,
    LIFECYCLE,
    MAIL_HEALTH,
    MAIL_IMPORT,
    MAIL_INGEST,
    MEMBERSHIP_PULL,
    MESSAGING_HEALTH,
    MESSAGING_TEMPLATES,
    OFFBOARD,
    OPS_RELEASE_SYNC,
    PARTNER_ACCOUNTS,
    PDF_RENDER,
    PILOT_BACKUP,
    PLACEHOLDER_PURGE,
    STAGE_DATE_RULE,
    STUDIO_ACTIVATION,
    TASK_DIGEST,
    TENANT_ERASE,
    TOUR_RETIRED_FANOUT,
    TP_LEAD_PULL,
    TP_PRICE_PUBLISH,
    WORKFLOW_RUN,
    WORKFLOW_TICK,
)
from app.jobs.queue import Job
from app.jobs.worker import Handler, MaintenanceHook, Recurring
from app.platform_settings import flag

if TYPE_CHECKING:  # pragma: no cover
    from app.audit_export.archive import AuditArchive
    from app.booking.client import BookingClient
    from app.campaigns.audience import Links as CampaignLinks
    from app.catalog.client import CatalogConfig
    from app.cis.activation import ActivationConfig
    from app.cis.membership_feed import FeedConfig
    from app.dispatch.worker import Sender
    from app.documents.store import DocumentStore
    from app.mail.state import MailRuntime
    from app.mail.store import IngestStore
    from app.members.directory import PartnerDirectory
    from app.messaging.state import MessagingRuntime
    from app.tripplanner.leads import LeadPullConfig
    from app.vault import KeyProvider

log = logging.getLogger(__name__)

SUCCEEDED_DAYS = 30
CANCELLED_DAYS = 90
FAILED_DAYS = 90
BATCH_SIZE = 1000
MAX_BATCHES = 50
# The daily run's history (its own rows) is pruned after this many days, as the Recurring kind's keep_days was.
RETENTION_HISTORY_DAYS = 30
RETENTION_MAX_ATTEMPTS = 3
SCHEDULER = "scheduler:crm-retention"

ELIGIBLE_SQL = """
SELECT j.id FROM crm.job j
 WHERE ((j.status = 'succeeded' AND j.finished_at < now() - make_interval(days => $1))
     OR (j.status = 'cancelled' AND j.finished_at < now() - make_interval(days => $2)))
   AND NOT EXISTS (SELECT 1 FROM crm.job c WHERE c.parent_job_id = j.id)
 ORDER BY j.finished_at, j.id
 LIMIT $3
"""

COUNT_SQL = """
SELECT count(*) FILTER (WHERE status = 'succeeded' AND finished_at < now() - make_interval(days => $1))::int AS s,
       count(*) FILTER (WHERE status = 'cancelled' AND finished_at < now() - make_interval(days => $2))::int AS c,
       count(*) FILTER (WHERE status = 'failed' AND finished_at < now() - make_interval(days => $3))::int AS f
  FROM crm.job
"""


async def heartbeat(_pool: asyncpg.Pool, _job: Job) -> dict[str, Any] | None:
    return None


def build_job_retention(dry_run: bool | Callable[[], bool]) -> Handler:
    async def job_retention(pool: asyncpg.Pool, _job: Job) -> dict[str, Any]:
        dry = flag(dry_run)  # AA-1096 L4: the Terraform floor and the admin switch, read at each run
        counts = await pool.fetchrow(COUNT_SQL, SUCCEEDED_DAYS, CANCELLED_DAYS, FAILED_DAYS)
        result: dict[str, Any] = {
            "dry_run": dry,
            "succeeded_count": counts["s"],
            "cancelled_count": counts["c"],
            "failed_kept_count": counts["f"],
            "deleted_count": 0,
        }
        if dry:
            return result
        deleted = 0
        for _ in range(MAX_BATCHES):
            async with pool.acquire() as conn, conn.transaction():
                ids = [r["id"] for r in await conn.fetch(ELIGIBLE_SQL, SUCCEEDED_DAYS, CANCELLED_DAYS, BATCH_SIZE)]
                if not ids:
                    break
                status = await conn.execute("DELETE FROM crm.job WHERE id = ANY($1::uuid[])", ids)
                deleted += int(status.split()[-1])
            if len(ids) < BATCH_SIZE:
                break
        result["deleted_count"] = deleted
        return result

    return job_retention


def build_handlers(
    *,
    retention_dry_run: bool | Callable[[], bool],
    keys: KeyProvider | None = None,
    audit_archive: AuditArchive | None = None,
    audit_retention_dry_run: bool | Callable[[], bool] = True,
    documents: DocumentStore | None = None,
    lifecycle_dry_run: bool | Callable[[], bool] = True,
    dek_cache_ttl_s: int = 300,
    sender: Sender | None = None,
    fx_provider: str = "synthetic",
    membership_feed: FeedConfig | None = None,
    directory: PartnerDirectory | None = None,
    mail_runtime: MailRuntime | None = None,
    ingest_store: IngestStore | None = None,
    ingest_domain: str = "",
    booking_client: BookingClient | None = None,
    catalog: CatalogConfig | None = None,
    studio_activation: ActivationConfig | None = None,
    messaging_runtime: MessagingRuntime | None = None,
    partner_account_cleanup_dry_run: bool | Callable[[], bool] = True,
    entitlement_feed: FeedConfig | None = None,
    tp_leads: LeadPullConfig | None = None,
    tenant_erasure: FeedConfig | None = None,
    tenant_erase_apply_enabled: bool | Callable[[], bool] = False,
    environment: str = "test",
    campaign_links: CampaignLinks | None = None,
    assistant_purge_dry_run: bool | Callable[[], bool] = True,
) -> dict[str, Handler]:
    """Every kind the worker runs. ``keys``: the field-encryption provider the intake kind needs (AA-936); without
    it ``crm_intake_process`` jobs are retried until the provider is configured. ``audit_archive``: the two audit
    buckets (AA-940); without them the export keeps the partitions only and the retention never drops anything.
    AA-942: ``documents`` (the bucket the purges and the offboarding export use), ``lifecycle_dry_run``
    (``LIFECYCLE_DRY_RUN``), ``dek_cache_ttl_s`` (reported on the offboarding receipt), ``sender`` (none until CRM-17:
    messages that pass the dispatcher gate are held). AA-944: ``fx_provider`` (``FX_PROVIDER``, synthetic or live).
    AA-978: ``membership_feed`` (CIS_API_URL + the M2M token; None = the pull logs not_configured) and ``directory``
    (members the feed disables are signed out of the partner pool).
    AA-945: ``mail_runtime`` (providers, system mailer, directory: the mailbox health check), ``ingest_store`` +
    ``ingest_domain`` (``CRM_INGEST_BUCKET`` / ``CRM_INGEST_DOMAIN``: the forward-in ingest and the history import;
    without them the ingest answers not_configured and the import is retried).
    AA-947: ``booking_client`` (``BOOKING_API_URL`` + the M2M token: the AA outage queue and the Booking feed; None =
    the sync logs not_configured) and ``catalog`` (``CIS_API_URL`` + the token: the AA tour cache).
    AA-979: ``studio_activation`` (``CIS_API_URL`` + the token: CIS activateInvitation; None = the job is retried).
    AA-958: ``messaging_runtime`` (the SMS / WhatsApp providers: the template sync and the daily connection check).
    S263 (AA-939 follow-up): ``partner_account_cleanup_dry_run`` (``PARTNER_ACCOUNT_CLEANUP_DRY_RUN``) for the
    partner-account clean-up, which uses ``directory``.
    AA-1028: ``entitlement_feed`` (CIS_API_URL + the M2M token, the same as the membership feed; None = the pull logs
    not_configured). AA-1038: ``tp_leads`` (TRIPPLANNER_API_URL + the M2M token: the TripPlanner lead pull; None =
    not_configured). AA-1093 stage 2: ``tenant_erasure`` (CIS_API_URL + the M2M token, scope cis.tenant/erasure; None
    = not_configured), ``tenant_erase_apply_enabled`` (``TENANT_ERASE_APPLY_ENABLED``, the Terraform kill switch of
    the CRM erase apply) and ``environment`` (outside prod only a synthetic tenant is applied). AA-968:
    ``campaign_links`` (the client host and the TripPlanner site origins the campaign gate and the unsubscribe links
    use; None = nothing configured, every live campaign is held ``not_configured``). AA-704:
    ``assistant_purge_dry_run`` (``LIFECYCLE_DRY_RUN`` or the setting ``crm.retention.assistant_dry_run``)."""
    from app.assistant import purge as assistant_purge
    from app.audit_export import export as audit_export
    from app.audit_export import retention as audit_retention
    from app.booking.sync import BookingSync
    from app.calendar import push as calendar_push
    from app.campaigns import audience as campaign_audience
    from app.campaigns import send as campaign_send
    from app.catalog import retired as tour_retired
    from app.catalog.sync import CatalogSync
    from app.cis.entitlement_feed import EntitlementFeed
    from app.cis.membership_feed import MembershipFeed
    from app.dispatch import worker as dispatch_worker
    from app.documents import pdf_job
    from app.fx import fetch as fx_fetch
    from app.imports import service as client_imports
    from app.intake.process import build_handler as build_intake_handler
    from app.lifecycle import job as lifecycle_job
    from app.lifecycle import offboarding, tenant_erase
    from app.lifecycle import pilot as pilot_backup
    from app.mail import health as mail_health
    from app.mail import history_import
    from app.mail import ingest as mail_ingest
    from app.mail.state import MailRuntime as _MailRuntime
    from app.members import accounts as partner_accounts
    from app.members import studio
    from app.messaging import health as messaging_health
    from app.messaging.state import MessagingRuntime as _MessagingRuntime
    from app.ops_release import job as ops_release_job
    from app.portability import exports as portability_exports
    from app.privacy.purge import purge_expired_maps
    from app.stages_job import date_rule
    from app.tripplanner.leads import LeadPull
    from app.tripplanner.prices import PricePublish
    from app.workflows import digest as task_digest
    from app.workflows import runner as workflow_runner
    from app.workflows import tick as workflow_tick

    text_runtime = messaging_runtime or _MessagingRuntime(keys=keys)
    mail = mail_runtime or _MailRuntime(keys=keys)
    return {
        HEARTBEAT: heartbeat,
        JOB_RETENTION: build_job_retention(retention_dry_run),
        INTAKE_PROCESS: build_intake_handler(keys),
        AUDIT_EXPORT: audit_export.build_handler(audit_archive),
        AUDIT_RETENTION: audit_retention.build_handler(audit_archive, dry_run=audit_retention_dry_run),
        PLACEHOLDER_PURGE: purge_expired_maps,
        LIFECYCLE: lifecycle_job.build_handler(dry_run=lifecycle_dry_run, keys=keys, store=documents),
        OFFBOARD: offboarding.build_handler(
            keys=keys, store=documents, dry_run=lifecycle_dry_run, dek_cache_ttl_s=dek_cache_ttl_s
        ),
        DISPATCH: dispatch_worker.build_handler(sender),
        STAGE_DATE_RULE: date_rule,
        FX_FETCH: fx_fetch.build_handler(fx_provider),
        MEMBERSHIP_PULL: MembershipFeed(membership_feed, directory),
        MAIL_INGEST: mail_ingest.build_handler(ingest_store, documents, keys, ingest_domain),
        MAIL_HEALTH: mail_health.build_handler(mail),
        MAIL_IMPORT: history_import.build_handler(ingest_store, documents, keys, ingest_domain),
        BOOKING_SYNC: BookingSync(booking_client),
        CATALOG_SYNC: CatalogSync(catalog),
        STUDIO_ACTIVATION: studio.build_handler(studio_activation),
        DATA_EXPORT: portability_exports.build_handler(keys=keys, store=documents),
        CLIENT_IMPORT: client_imports.build_handler(ingest_store, keys),
        OPS_RELEASE_SYNC: ops_release_job.build_handler(keys),
        MESSAGING_TEMPLATES: messaging_health.build_templates_handler(text_runtime),
        MESSAGING_HEALTH: messaging_health.build_health_handler(text_runtime),
        WORKFLOW_RUN: workflow_runner.build_handler(keys),
        WORKFLOW_TICK: workflow_tick.build_handler(keys),
        TASK_DIGEST: task_digest.build_handler(mail_runtime),
        PARTNER_ACCOUNTS: partner_accounts.build_handler(directory, dry_run=partner_account_cleanup_dry_run),
        ENTITLEMENT_PULL: EntitlementFeed(entitlement_feed),
        PILOT_BACKUP: pilot_backup.build_handler(),
        TP_LEAD_PULL: LeadPull(tp_leads, keys),
        TP_PRICE_PUBLISH: PricePublish(tp_leads, booking_client),  # AA-1152: the agency's planner prices
        PDF_RENDER: pdf_job.build_handler(keys, documents),
        TOUR_RETIRED_FANOUT: tour_retired.build_handler(keys),
        TENANT_ERASE: tenant_erase.TenantErase(
            tenant_erasure,
            keys=keys,
            store=documents,
            apply_enabled=tenant_erase_apply_enabled,
            environment=environment,
        ),
        CAMPAIGN_TICK: campaign_send.build_handler(
            keys, campaign_links or campaign_audience.Links(client_origin=None, tripplanner_origin=None)
        ),
        # AA-1011: the calendar clients ride on the mail runtime (the same OAuth clients, MAIL_OAUTH).
        CALENDAR_PUSH: calendar_push.build_handler(
            calendar_push.Runtime(keys=mail.keys or keys, clients=mail.calendars, web_origin=mail.web_origin)
        ),
        ASSISTANT_PURGE: assistant_purge.build_handler(dry_run=assistant_purge_dry_run),
    }


def schedule_key(day: date) -> str:
    return f"{JOB_RETENTION}:schedule:{day.isoformat()}"


class DailyRetentionSchedule:
    """Worker maintenance hook: queues one ``crm_job_retention`` run per UTC day, **due now**, on the first maintenance
    pass at or after ``utc_hour`` (``JOB_RETENTION_UTC_HOUR``). Never queues ahead: no future-dated row ever sits in
    crm.job (see the module docstring). Idempotent across workers and restarts (idempotency key per day); the
    in-memory day only saves the INSERT on later passes. Port of AA-Booking ``DailySchedule`` (AA-825)."""

    def __init__(self, utc_hour: int, now: Callable[[], datetime] = lambda: datetime.now(UTC)) -> None:
        if not 0 <= utc_hour <= 23:
            raise ValueError(f"utc_hour must be 0..23, got {utc_hour}")
        self._utc_hour = utc_hour
        self._now = now
        self._done_day: date | None = None

    async def __call__(self, pool: asyncpg.Pool) -> str | None:
        now = self._now()
        today = now.date()
        if now.hour < self._utc_hour or self._done_day == today:
            return None
        job_id = await queue.enqueue(
            pool,
            JOB_RETENTION,
            {"purpose": "daily_schedule"},
            idempotency_key=schedule_key(today),
            max_attempts=RETENTION_MAX_ATTEMPTS,
            created_by=SCHEDULER,
        )
        await queue.prune(pool, JOB_RETENTION, RETENTION_HISTORY_DAYS)
        self._done_day = today
        if job_id:
            log.info("job retention: queued the scheduled run for %s", today)
        return job_id


def build_hooks(
    *, retention_utc_hour: int, now: Callable[[], datetime] | None = None, ingest_store: IngestStore | None = None
) -> tuple[MaintenanceHook, ...]:
    """The due-now schedules. ``now``: a fixed clock for tests (default: the real UTC clock). AA-945:
    ``ingest_store`` (the forward-in scan; none = no scan)."""
    from app.assistant.purge import DailyAssistantPurge
    from app.audit_export.export import HourlyAuditExportSchedule
    from app.audit_export.retention import DailyAuditRetentionSchedule
    from app.calendar.push import HourlyCalendarPush
    from app.campaigns.send import HourlyCampaignTick
    from app.catalog.sync import HourlyCatalogSync
    from app.cis.entitlement_feed import EntitlementPullSchedule
    from app.fx.fetch import DailyFxSchedule
    from app.lifecycle.job import DailyLifecycleSchedule
    from app.lifecycle.pilot import DailyPilotBackupSchedule
    from app.lifecycle.tenant_erase import TenantEraseSchedule
    from app.mail.health import DailyMailHealthSchedule
    from app.mail.ingest import MailIngestScan
    from app.members.accounts import DailyPartnerAccountSchedule
    from app.messaging.health import DailyMessagingHealthSchedule
    from app.ops_release.job import HourlyOpsReleaseSync
    from app.privacy.purge import HourlyPlaceholderPurge
    from app.stages_job import HourlyStageDateRule
    from app.tripplanner.leads import LeadPullSchedule
    from app.tripplanner.prices import PricePublishSchedule
    from app.workflows.tick import HourlyWorkflowTick

    clock = now or (lambda: datetime.now(UTC))
    return (
        DailyRetentionSchedule(retention_utc_hour, clock),
        HourlyAuditExportSchedule(clock),
        DailyAuditRetentionSchedule(retention_utc_hour, clock),
        HourlyPlaceholderPurge(clock),
        DailyLifecycleSchedule(retention_utc_hour, clock),
        HourlyStageDateRule(clock),
        DailyFxSchedule(now=clock),
        DailyMailHealthSchedule(retention_utc_hour, clock),
        MailIngestScan(ingest_store, clock),
        HourlyCatalogSync(clock),
        HourlyOpsReleaseSync(clock),
        DailyMessagingHealthSchedule(retention_utc_hour, clock),
        HourlyWorkflowTick(clock),
        DailyPartnerAccountSchedule(retention_utc_hour, clock),
        EntitlementPullSchedule(clock),  # AA-1028: the CIS account feed, every 2 minutes
        DailyPilotBackupSchedule(retention_utc_hour, clock),  # AA-969 d16: the pilot agency's nightly export
        LeadPullSchedule(clock),  # AA-1038: TripPlanner leads, every minute
        PricePublishSchedule(clock),  # AA-1152: the agencies' planner prices, every hour
        TenantEraseSchedule(clock),  # AA-1093 stage 2: the CIS tenant erasure saga, every 2 minutes
        HourlyCampaignTick(clock),  # AA-968: the campaign send pass, every hour
        HourlyCalendarPush(clock),  # AA-1011: the members' own calendars, every hour
        DailyAssistantPurge(retention_utc_hour, clock),  # AA-704: old questions to the assistant, daily
    )


# Only deploy-gate and DB Migrate idle exempt kinds queue their next slot ahead: the heartbeat and (AA-978) the CIS
# membership pull. A daily or slower kind goes through a due-now maintenance hook instead (DailyRetentionSchedule):
# never add one here. The worker schedules the next slot at each maintenance pass (about every 30 s when idle), so a
# CIS change reaches the CRM within about a minute.
RECURRING: tuple[Recurring, ...] = (
    Recurring(HEARTBEAT, every_seconds=60, keep_days=2),
    Recurring(MEMBERSHIP_PULL, every_seconds=20, keep_days=1),
    Recurring(BOOKING_SYNC, every_seconds=60, keep_days=1),
)
SCHEDULED_KINDS: frozenset[str] = frozenset(
    {
        JOB_RETENTION,
        AUDIT_EXPORT,
        AUDIT_RETENTION,
        PLACEHOLDER_PURGE,
        LIFECYCLE,
        STAGE_DATE_RULE,
        FX_FETCH,
        MAIL_INGEST,
        MAIL_HEALTH,
        CATALOG_SYNC,
        OPS_RELEASE_SYNC,
        MESSAGING_HEALTH,
        WORKFLOW_TICK,
        PARTNER_ACCOUNTS,  # S263: daily; a test agency's delete also queues one run for its accounts
        ENTITLEMENT_PULL,  # AA-1028: every 2-minute slot, due now
        PILOT_BACKUP,  # AA-969 d16: daily, due now
        TP_LEAD_PULL,  # AA-1038: every minute slot, due now
        TP_PRICE_PUBLISH,  # AA-1152: every hour slot, due now (+ one row per owner change)
        TENANT_ERASE,  # AA-1093 stage 2: every 2-minute slot, due now
        CAMPAIGN_TICK,  # AA-968: hourly, due now
        CALENDAR_PUSH,  # AA-1011: hourly, due now (+ one row per calendar connect / disconnect)
        ASSISTANT_PURGE,  # AA-704: daily, due now
    }
)
# Kinds queued by request code, one row per event (AA-936: each stored inquiry), never scheduled.
# AA-979: one crm_studio_activation row per accepted Content studio invitation.
EVENT_KINDS: frozenset[str] = frozenset(
    # AA-967: one per export; AA-962: one per import slice.
    # AA-958: one template sync per connect / Refresh.
    # AA-959: one workflow run's due steps (its start, or the tick after a wait); one agency's morning digest.
    {
        INTAKE_PROCESS,
        OFFBOARD,
        DISPATCH,
        MAIL_IMPORT,
        STUDIO_ACTIVATION,
        DATA_EXPORT,
        CLIENT_IMPORT,
        MESSAGING_TEMPLATES,
        WORKFLOW_RUN,
        TASK_DIGEST,
        PDF_RENDER,  # AA-1070: one per member's PDF request
        TOUR_RETIRED_FANOUT,  # AA-1093: one per AA tour retirement or reinstatement, queued by crm_catalog_sync
    }
)
