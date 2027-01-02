"""The CRM binding of the settings registry reader (AA-1096 lane L4, crm-064; S279 thresholds audit section 5.2).

    from app import platform_settings as ps
    ps.get(ps.RATE_PUBLIC)                                   # sync: the last snapshot, never the database
    await ps.tenant_get(ctx.conn, ps.AI_BUDGET_MAX, ctx.tenant_id)   # an agency's own value (inside its context)

``reader.py`` beside this file is a byte copy of AA-CIS-App ``shared/settings/reader.py`` (pinned by
``api/settings_reader.lock.json``; ``tests/unit/test_aa1096_settings_reader_copy.py``): never edit it here. The
defaults come from ``compiled_defaults.json``, generated from the crm migration seed by
``scripts/gen_settings_defaults.py`` (CI keeps the two equal).

Resolution of ``get(key, tenant_id=None)``:
  1. the definition's emergency env override, when a definition names one (one release only, tech lead S279 Q5; none
     does since crm-068, AA-1096 l5): the process env var, or the mapping :func:`configure_env` gave (tests). A warning
     is logged and the CIS page shows "overridden by env";
  2. the approved value of the agency (``tenant_id`` given, a ``platform+tenant`` key) whose ``effective_from`` has
     come, from the per-agency cache :func:`tenant_refresh` fills. crm.setting_value is FORCE RLS: an agency's rows are
     seen only inside that agency's context (crm-064), so the process-wide snapshot holds the platform rows only and
     an agency's rows are read through the caller's own connection, inside its own context;
  3. the approved platform value;
  4. the compiled default (today's effective value).

Cache: the platform snapshot is refreshed every ``cache_s`` (30 s) by the background refresher of the API and the
worker (:func:`start_refresher`); an agency's rows are re-read when older than the same window.

Retention switches (tech lead S279 Q7): :func:`dry_run` joins a Terraform floor (``LIFECYCLE_DRY_RUN`` and the others,
env) and the admin switch: a delete runs only when both are off. The floor is never a setting.

A value read here is the platform's policy: never copy it into a module constant at import time
(``tests/unit/test_aa1096_settings_lint.py`` fails on a new policy-looking constant in the governed modules).
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import time
import uuid
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from decimal import Decimal
from pathlib import Path
from typing import Any

from app.platform_settings.reader import Definition, Resolution, SettingsReader, coerce, parse_text, validate

log = logging.getLogger(__name__)

COMPILED_DEFAULTS = Path(__file__).with_name("compiled_defaults.json")
KEY_PREFIX = "crm."
SCHEMA = "crm"

# The keys code reads (crm-064 seed). tests/unit/test_aa1096_settings_lint.py checks each enforced key has a reader.
AI_BUDGET_MAX = "crm.ai.budget_max_usd"
AI_BUDGET_DEFAULT = "crm.ai.budget_default_usd"
AI_DRAFT_MAX_TOKENS = "crm.ai.draft_reply_max_tokens"
# AA-965 (crm-070): the CRM-33b AI features (supplier confirmations, notes to options, voice profiles).
AI_SUPPLIER_CONFIRM_MAX_TOKENS = "crm.ai.supplier_confirm_max_tokens"
AI_SUPPLIER_CONFIRM_MAX_CHARS = "crm.ai.supplier_confirm_max_chars"
AI_SUPPLIER_CONFIRM_MAX_LINES = "crm.ai.supplier_confirm_max_lines"
AI_NOTES_OPTIONS_MAX_TOKENS = "crm.ai.notes_options_max_tokens"
AI_NOTES_OPTIONS_MAX_CHARS = "crm.ai.notes_options_max_chars"
AI_NOTES_OPTIONS_MAX_CANDIDATES = "crm.ai.notes_options_max_candidates"
AI_NOTES_OPTIONS_MAX_SUGGESTIONS = "crm.ai.notes_options_max_suggestions"
AI_VOICES_PER_MEMBER_MAX = "crm.ai.voice_profiles_per_member_max"
# AA-968 (crm-074): the campaigns (card CRM-36): the mailbox daily send limit and the clients per campaign.
CAMPAIGN_MAILBOX_DAILY_LIMIT = "crm.campaign.mailbox_daily_limit"
CAMPAIGN_MAX_RECIPIENTS = "crm.campaign.max_recipients"
# AA-1116 (crm-075): the member limit of an agency CIS gives no seats, and the ceiling of the projected crm.seats.
MEMBERS_DEFAULT_LIMIT = "crm.members.default_limit"
MEMBERS_MAX_LIMIT = "crm.members.max_limit"
# AA-963 (crm-071): the global search (R35): the per-agency switch (off until the independent review) and its bounds.
SEARCH_ENABLED = "crm.search.enabled"
SEARCH_RESULTS_PER_KIND = "crm.search.results_per_kind"
SEARCH_QUERY_MAX_CHARS = "crm.search.query_max_chars"
SEARCH_MIN_TEXT_CHARS = "crm.search.min_text_chars"
# AA-704 (crm-113, root ADR 0026): the agency assistant. Readers: app/assistant/ and app/llm/stage_caps.py.
ASSISTANT_ENABLED = "crm.assistant.enabled"
ASSISTANT_MONTH_CAP = "crm.assistant.month_cap_usd"
ASSISTANT_TURN_RESERVE = "crm.assistant.turn_reserve_usd"
ASSISTANT_TURNS_PER_DAY = "crm.assistant.turns_per_member_day"
ASSISTANT_QUESTION_MAX_CHARS = "crm.assistant.max_question_chars"
ASSISTANT_MAX_TOOLS = "crm.assistant.max_tools_per_turn"
ASSISTANT_TOOL_TIMEOUT_MS = "crm.assistant.tool_timeout_ms"
ASSISTANT_TOP_K = "crm.assistant.retrieval_top_k"
ASSISTANT_MIN_SCORE = "crm.assistant.retrieval_min_score"
ASSISTANT_PLAN_MAX_TOKENS = "crm.assistant.plan_max_tokens"
ASSISTANT_ANSWER_MAX_TOKENS = "crm.assistant.answer_max_tokens"
ASSISTANT_RETENTION_DAYS = "crm.assistant.turn_retention_days"
RATE_PUBLIC = "crm.rate.public_per_minute"
RATE_INTAKE = "crm.rate.intake_per_minute"
RATE_INTAKE_FORM = "crm.rate.intake_form_per_hour"
RATE_MEMBER = "crm.rate.member_per_minute"
RATE_AI = "crm.rate.ai_per_minute"
# AA-1276 (crm-106): the CRM web's own "Forgot password" page, per e-mail address (a one-way digest) per step per hour,
# and per client address per hour; read by app/routers/password_reset.py.
RATE_RESET_PER_ADDRESS = "crm.rate.password_reset_per_address_per_hour"
RATE_RESET_PER_IP = "crm.rate.password_reset_per_ip_per_hour"
REFUND_THRESHOLD_DEFAULT = "crm.payments.refund_owner_threshold_default"
INVOICE_REMINDER_EVERY_DAYS = "crm.payments.invoice_reminder_every_days"
INVOICE_REMINDER_MAX = "crm.payments.invoice_reminder_max"
# AA-1334 (crm-110): the last day of each overdue bucket on Payments; read by app/invoices/aging.py.
AGING_BUCKET_DAYS = "crm.payments.aging_bucket_days"
DISCOUNT_LIMIT_DEFAULT = "crm.agency_defaults.discount_owner_limit_pct"
MARKUP_MAX = "crm.agency_defaults.markup_max_pct"
# AA-1152 (crm-087, S285 B2 option C): the rounding step of every suggested price per currency, and the steps an owner
# may choose (app/proposals/rounding.py).
PRICE_ROUND_STEP = "crm.agency_defaults.price_round_step"
PRICE_ROUND_STEPS = "crm.agency_defaults.price_round_steps"
PRICE_CHECKS_DEFAULT = "crm.agency_defaults.price_checks_per_minute"
PRICE_CHECKS_MIN = "crm.agency_defaults.price_checks_per_minute_min"
PRICE_CHECKS_MAX = "crm.agency_defaults.price_checks_per_minute_max"
TRASH_DAYS_DEFAULT = "crm.agency_defaults.trash_days"
TRASH_DAYS_MIN = "crm.agency_defaults.trash_days_min"
TRASH_DAYS_MAX = "crm.agency_defaults.trash_days_max"
ARCHIVE_MONTHS_DEFAULT = "crm.agency_defaults.auto_archive_months"
ARCHIVE_MONTHS_MIN = "crm.agency_defaults.auto_archive_months_min"
ARCHIVE_MONTHS_MAX = "crm.agency_defaults.auto_archive_months_max"
LIFECYCLE_DRY_RUN = "crm.retention.lifecycle_dry_run"
JOB_RETENTION_DRY_RUN = "crm.retention.job_dry_run"
AUDIT_RETENTION_DRY_RUN = "crm.retention.audit_dry_run"
PARTNER_CLEANUP_DRY_RUN = "crm.retention.partner_account_cleanup_dry_run"
# AA-704 slice 3 (crm-114): the switch of the purge of old assistant questions, seeded on; app/assistant/purge.py.
ASSISTANT_PURGE_DRY_RUN = "crm.retention.assistant_dry_run"
# AA-1396 (crm-099, data standards DM-7.2): the growth stop of the live retention runs (stop above factor x the
# previous run's count, floor per kind); read by app/lifecycle/growth.py.
RETENTION_GROWTH_FACTOR = "crm.retention.growth_factor"
RETENTION_LIFECYCLE_GROWTH_FLOOR = "crm.retention.lifecycle_growth_floor"
RETENTION_AUDIT_GROWTH_FLOOR = "crm.retention.audit_growth_floor"
# AA-1398 (crm-100): the years an agency is told to keep its accounting records (floor 10, Accounting Law Art. 41(5));
# every retention sentence and the offboarding receipt use it; read by app/lifecycle/window.py.
ACCOUNTING_RETENTION_YEARS = "crm.retention.accounting_years"
# AA-1336 (crm-118): the days unmatched mail waits before the daily lifecycle run moves it to the trash; read by
# app/lifecycle/window.py.
RETENTION_UNMATCHED_MESSAGE_DAYS = "crm.retention.unmatched_message_days"
TWO_PERSON_APPROVAL = "crm.settings.two_person_approval"
# AA-970 (crm-072): the per-agency preview switch (R42): an agency on preview sees the preview features of
# web/lib/preview.ts; never privacy or price logic (api/scripts/preview_flag_lint.py).
RELEASE_PREVIEW = "crm.release.preview"
# AA-1126 (crm-076): the AI spend rules per environment (dev | prod), read by app/llm/spend_environment.py.
SPEND_ENVIRONMENT = "crm.spend.environment"
# AA-1113 (crm-077): the CRM's own monthly cap per model connection (its share of the provider budget), read by
# app/llm/connection_share.py.
AI_CONNECTION_MONTHLY_CAP = "crm.ai.connection_monthly_cap_usd"
# AA-1111 (crm-082): refuse an AA operations staff session signed in without an authenticator code, read by
# app/auth/admin_mfa.py.
ADMIN_MFA_REQUIRED = "crm.platform.admin_mfa_required"
# AA-1147 (crm-084): the agency's own services (flight, visa, insurance, fee): how many days before a line's deadline
# its task opens, and the disclaimer printed under "Services provided by <agency>"; read by app/ledger/agency_extras.py.
AGENCY_LINES_DUE_LEAD_DAYS = "crm.agency_lines.due_lead_days"
AGENCY_LINES_DISCLAIMER = "crm.agency_lines.disclaimer"
# AA-1171 (crm-085): the thresholds of the in-app ops checks (app/observability/ops_alerts.py, app/jobs/metrics.py,
# app/cis/membership_feed.py), edited on CIS Platform > Settings (CRM tab), listed by crm.ops.v1 GET /ops-checks.
OPS_JOBS_STUCK_AFTER_S = "crm.ops.jobs_stuck_after_s"
OPS_JOBS_OVERDUE_FACTOR = "crm.ops.jobs_overdue_factor"
OPS_AUDIT_EXPORT_LAG_MIN = "crm.ops.audit_export_lag_min"
OPS_AUDIT_VERIFY_LAG_H = "crm.ops.audit_verify_lag_h"
OPS_AUDIT_PARTITION_MONTHS_AHEAD = "crm.ops.audit_partition_months_ahead"
OPS_MEMBERSHIP_FEED_STUCK_FAILURES = "crm.ops.membership_feed_stuck_failures"
OPS_APP_SPEND_NEAR_PCT = "crm.ops.app_spend_near_pct"
# S291 (crm-088, C4.3 W48 findings 4 and 5): the database load of the job worker. How often the scheduled Booking
# sync re-checks an agency's accepted proposals when nothing nudged it (app/booking/proposal_checks.py) and how often
# the worker prunes the recurring kinds' history (app/jobs/worker.py, wired in app/main.py).
JOBS_PROPOSAL_CHECK_EVERY_S = "crm.jobs.booking_proposal_check_every_s"
JOBS_HISTORY_PRUNE_EVERY_S = "crm.jobs.history_prune_every_s"
# AA-1011 part 3 (crm-090): the one-way calendar push into a member's own Google / Microsoft 365 calendar
# (app/calendar/push.py): days ahead and back, writes per connection per run, tries of a connect / disconnect run.
CALENDAR_PUSH_WINDOW_DAYS = "crm.calendar_push.window_days"
CALENDAR_PUSH_PAST_DAYS = "crm.calendar_push.past_days"
CALENDAR_PUSH_BATCH_SIZE = "crm.calendar_push.batch_size"
CALENDAR_PUSH_MAX_ATTEMPTS = "crm.calendar_push.max_attempts"
# AA-1189 D6 (crm-092): the days an agency keeps the CRM after its CRM plan ended, and the renewal message the grace
# banner and the "plan ended" page show; read by app/plan_lapse.py.
PLAN_LAPSE_GRACE_DAYS = "crm.plan.lapse_grace_days"
PLAN_RENEW_MESSAGE = "crm.plan.renew_message"
# AA-1262 (crm-095): how a client reached the agency, the choices of the "New trip" drawer (lead source code, the
# preferred channel it gives a new client, an optional {en, vi} label); read by app/intake/trip_sources.py.
MEMBER_TRIP_SOURCES = "crm.intake.member_trip_sources"
# AA-1486 (crm-115): how long the hosted tour page keeps an agency's own tour text; read by
# app/intake/trip_text.py.
TRIP_PAGE_TEXT_CACHE_S = "crm.trip_page.agency_text_cache_s"
# AA-1384 (crm-096): the role mailboxes of the AA system e-mail the CRM sends (Reply-To per mail role, business owner
# decision D16); read by app/mail_roles.py.
MAIL_ROLE_MAILBOXES = "crm.platform.mail_role_mailboxes"
# AA-1433 (crm-108): the standard tabs of the advisor (agent) and the assistant while the agency owner has not chosen
# (Settings > Team > Tabs by role); read by app/role_tabs.py.
ROLE_TABS_STANDARD = "crm.role_tabs.standard"
# AA-1341 (crm-097, S300 UI audit CRM batches 2, 3, 5, 7, 8): the pipeline, report, duty-of-care, list-cap and staff
# console thresholds that were code constants. Readers: app/stages.py, app/reports/service.py, app/intake/process.py,
# app/workflows/tick.py, app/tags/model.py, app/duty/service.py, app/observability/reveal_meter.py,
# app/travel_ops/departures.py, app/proposals/pricing.py, app/proposals/inclusions.py, app/travel_ops/visas.py,
# app/ops_release/staff.py, app/support/sessions.py; the JSON shapes in app/thresholds.py.
PIPELINE_QUIET_DAYS = "crm.pipeline.quiet_days"
PIPELINE_STALLED_DAYS = "crm.pipeline.stalled_days"
PIPELINE_FIRST_REPLY_HOURS = "crm.pipeline.first_reply_hours"
PIPELINE_DIGEST_HOUR = "crm.pipeline.digest_hour"
REPORTS_SUCCESS_TARGETS = "crm.reports.success_targets"
REPORTS_READY_AGAIN_MONTHS = "crm.reports.ready_again_months"
DUTY_REVEAL_REASON_THRESHOLD = "crm.duty.reveal_reason_threshold"
DUTY_REVEAL_HOURLY_LIMIT = "crm.duty.reveal_hourly_limit"
DUTY_WINDOW_CHOICES = "crm.duty.window_choices_days"
DUTY_WINDOW_DEFAULT = "crm.duty.window_default_days"
LIMIT_PRICE_RULES = "crm.limits.price_rules_max"
LIMIT_INCLUSION_LINES = "crm.limits.inclusion_lines_max"
LIMIT_INCLUSION_LIBRARY = "crm.limits.inclusion_library_max"
LIMIT_VISA_DOCUMENTS = "crm.limits.visa_documents_max"
STAFF_BOARD_WINDOW_CHOICES = "crm.staff_console.board_window_choices_days"
STAFF_BOARD_WINDOW_DEFAULT = "crm.staff_console.board_window_default_days"
STAFF_BOARD_PAST_DAYS = "crm.staff_console.board_past_days"
STAFF_PURGE_WARNING_DAYS = "crm.staff_console.purge_warning_days"
STAFF_BREAKGLASS_DEFAULT_MINUTES = "crm.staff_console.breakglass_default_minutes"
STAFF_BREAKGLASS_MAX_MINUTES = "crm.staff_console.breakglass_max_minutes"  # AA-1340 (crm-117)
# AA-1389 (crm-098, root ADR 0025 6.7): the serve switch and limits of the cross-app open-item counts route
# GET /crm/workqueue/v1/counts; read by app/auth/workqueue_guard.py.
WORKQUEUE_SERVE_ENABLED = "crm.ops.workqueue.serve_enabled"
WORKQUEUE_SERVE_PER_MINUTE = "crm.ops.workqueue.serve_per_minute"
WORKQUEUE_SERVE_PER_CLIENT_PER_MINUTE = "crm.ops.workqueue.serve_per_client_per_minute"
# AA-1390 (crm-NEXT_crm): the switch and limits of the relay GET /crm/staff/v1/today/peers, which asks CIS and Booking
# for the same counts; read by app/workqueue_relay_settings.py.
WORKQUEUE_RELAY_ENABLED = "crm.ops.workqueue.relay_enabled"
WORKQUEUE_RELAY_FRESH_S = "crm.ops.workqueue.relay_fresh_s"
WORKQUEUE_RELAY_STALE_MAX_S = "crm.ops.workqueue.relay_stale_max_s"
WORKQUEUE_RELAY_TIMEOUT_MS = "crm.ops.workqueue.relay_timeout_ms"
WORKQUEUE_RELAY_MAX_PARALLEL = "crm.ops.workqueue.relay_max_parallel"

# The platform ranges of the agency-owner settings: (new-agency default, lowest an owner may pick, highest). The
# registry service refuses a change that would break min <= default <= max (422 range_inconsistent);
# :func:`int_range` and :func:`clamped_default` are the backstop of a reader that still meets a broken group.
RANGE_GROUPS: tuple[tuple[str, str, str], ...] = (
    (TRASH_DAYS_DEFAULT, TRASH_DAYS_MIN, TRASH_DAYS_MAX),
    (ARCHIVE_MONTHS_DEFAULT, ARCHIVE_MONTHS_MIN, ARCHIVE_MONTHS_MAX),
    (PRICE_CHECKS_DEFAULT, PRICE_CHECKS_MIN, PRICE_CHECKS_MAX),
)

# An agency's approved rows, read in its own context (RLS). One statement, the newest approved row in force per key.
TENANT_SQL = """
SELECT DISTINCT ON (v.key) v.key, v.value::text AS value_text, v.version
  FROM crm.setting_value v
 WHERE v.tenant_id = $1 AND v.status = 'approved' AND v.effective_from <= now()
 ORDER BY v.key, v.effective_from DESC, v.version DESC
"""
TENANT_CACHE_MAX = 5000  # technical-constant: per-process memory bound of the agency cache (oldest dropped)


def load_definitions(path: Path = COMPILED_DEFAULTS) -> list[dict[str, Any]]:
    return list(json.loads(path.read_text(encoding="utf-8"))["definitions"])


# The operator's guide of each key ({"en": {what, raise, lower, when, example}, "vi": ...}), shown by CIS Platform >
# Settings (CRM tab) in the CIS 416 shape. A hand-edited file beside the compiled defaults (crm.setting_definition has
# no guide column; the reader never needs it); tests/unit/test_aa1096_settings_guides.py keeps it complete.
GUIDES_FILE = Path(__file__).with_name("guides.json")
GUIDES: dict[str, dict[str, Any]] = dict(json.loads(GUIDES_FILE.read_text(encoding="utf-8"))["guides"])


def guide(key: str) -> dict[str, Any] | None:
    """The guide of ``key`` (None when it has none yet: the guide lint fails on it)."""
    return GUIDES.get(key)


async def _alert(key: str, problem: str, raw: Any, version: int | None) -> None:
    """A stored value broke its definition: one AA ops e-mail per key and version (the reader logged it already)."""
    from app.observability import ops_alerts

    ops_alerts.emit("setting_value_refused", f"{key}:{version}", key=key, version=version)


READER = SettingsReader(load_definitions(), key_prefix=KEY_PREFIX, schema=SCHEMA, alert=_alert)


@dataclass
class _TenantRows:
    rows: dict[str, tuple[Any, int]]  # key -> (value, version)
    loaded_at: float


_TENANT: dict[str, _TenantRows] = {}
_clock: Callable[[], float] = time.monotonic


def configure_env(environ: Mapping[str, str] | None) -> None:
    """The env the reader reads a definition's emergency override from (tests; None = the process env). Since crm-068
    no definition names one: this only matters for a future one-release override."""
    READER.environ = None if environ is None else dict(environ)


def definition(key: str) -> Definition:
    return READER.definition(key)


def keys() -> list[str]:
    return READER.keys()


def resolve(key: str, tenant_id: uuid.UUID | str | None = None) -> Resolution:
    """The value in force and where it comes from (env / tenant / platform / default)."""
    d = READER.definition(key)
    base = READER.resolve(key)
    if base.source == "env" or tenant_id is None or not d.tenant_scoped:
        return base
    cached = _TENANT.get(str(tenant_id))
    hit = cached.rows.get(key) if cached is not None else None
    if hit is None:
        return base
    return Resolution(key, coerce(d, hit[0]), "tenant", version=hit[1], env_ignored=base.env_ignored)


def get(key: str, tenant_id: uuid.UUID | str | None = None) -> Any:
    """The value in force (sync: the last snapshot and the agency cache, never the database)."""
    return resolve(key, tenant_id).value


async def aget(key: str) -> Any:
    """``get`` after a platform refresh when the snapshot is older than the cache window."""
    await READER.refresh()
    return READER.get(key)


def _tenant_stale(tenant_id: str) -> bool:
    cached = _TENANT.get(tenant_id)
    return cached is None or _clock() - cached.loaded_at >= READER.max_age_s


async def tenant_refresh(conn: Any, tenant_id: uuid.UUID | str, *, force: bool = False) -> bool:
    """Re-read one agency's approved rows through ``conn`` (a connection inside that agency's context: its request,
    job or platform transaction) when older than the cache window. True when fresh after the call. A read error (the
    crm-064 tables missing, a statement error) keeps the last good rows (or none: the platform value applies) and runs
    in a savepoint, so the caller's transaction stays usable."""
    tid = str(tenant_id)
    if not force and not _tenant_stale(tid):
        return True
    try:
        async with conn.transaction():
            fetched = await conn.fetch(TENANT_SQL, uuid.UUID(tid))
    except Exception as exc:  # noqa: BLE001 — a settings read never breaks the request that asked for it
        log.warning("settings_tenant_refresh_failed tenant_id=%s error=%s", tid, type(exc).__name__)
        old = _TENANT.get(tid)
        _TENANT[tid] = _TenantRows(old.rows if old else {}, _clock())  # retry after one window
        return False
    rows: dict[str, tuple[Any, int]] = {}
    for r in fetched:
        try:
            d = READER.definition(r["key"])
        except KeyError:
            continue  # a key a newer migration added
        try:
            value = json.loads(r["value_text"])
        except (TypeError, ValueError):
            value, problem = None, "stored value is not JSON"
        else:
            problem = validate(d, value)
        if problem is None and not d.tenant_scoped:
            problem = f"an agency value of a {d.scope_kind} setting"
        if problem:
            log.error(
                "setting_value_refused key=%s tenant_id=%s version=%s problem=%s", d.key, tid, r["version"], problem
            )
            await _alert(d.key, problem, r["value_text"], r["version"])
            continue
        rows[d.key] = (value, int(r["version"]))
    if len(_TENANT) >= TENANT_CACHE_MAX and tid not in _TENANT:
        _TENANT.pop(next(iter(_TENANT)))
    _TENANT[tid] = _TenantRows(rows, _clock())
    return True


async def tenant_get(conn: Any, key: str, tenant_id: uuid.UUID | str) -> Any:
    """An agency's value of ``key`` (its own override of a platform+tenant key, else the platform value), read through
    ``conn`` inside that agency's context."""
    if READER.definition(key).tenant_scoped:
        await tenant_refresh(conn, tenant_id)
    return get(key, tenant_id)


async def tenant_get_fail_closed(conn: Any, key: str, tenant_id: uuid.UUID | str, closed: Any) -> Any:
    """A security switch that must fail CLOSED (``crm.search.enabled``, AA-963 review): the agency's rows are re-read
    now (``force``, one small indexed read in a savepoint of ``conn``, so an approval in another task counts at once),
    and ``closed`` is the answer when that read fails, or when the value would come from a platform snapshot whose last
    refresh failed (the last good snapshot may hold a value that was switched off since). :func:`tenant_get` keeps the
    last good rows instead, which is right for limits and wrong for a switch that exposes records."""
    if READER.definition(key).tenant_scoped and not await tenant_refresh(conn, tenant_id, force=True):
        return closed
    found = resolve(key, tenant_id)
    if found.source in ("platform", "default") and READER.last_error is not None:
        return closed
    return found.value


def forget_tenant(tenant_id: uuid.UUID | str | None = None) -> None:
    """Drop the cached rows of one agency (after an approval in this process), or of every agency."""
    if tenant_id is None:
        _TENANT.clear()
    else:
        _TENANT.pop(str(tenant_id), None)


def invalidate() -> None:
    """The next read of the snapshot and of every agency goes to the database."""
    READER.invalidate()
    forget_tenant()


def as_decimal(value: Any) -> Decimal:
    """A numeric setting as a Decimal without a float tail: 10.0 -> 10, 2.5 -> 2.5 (money, percentages)."""
    number = Decimal(str(value))
    return number.to_integral_value() if number == number.to_integral_value() else number


def decimal(key: str, tenant_id: uuid.UUID | str | None = None) -> Decimal:
    """``get`` as a Decimal (see :func:`as_decimal`)."""
    return as_decimal(get(key, tenant_id))


def range_group(key: str) -> tuple[str, str, str] | None:
    """The (default, min, max) group ``key`` belongs to, or None."""
    return next((g for g in RANGE_GROUPS if key in g), None)


_INVERTED_SEEN: set[tuple[str, int, int]] = set()


def int_range(min_key: str, max_key: str) -> tuple[int, int]:
    """The (lowest, highest) an agency owner may pick. The registry refuses min > max; should a group still be
    inverted (a value written around the service), the two ends are swapped and logged once, so the owner's setting
    stays editable instead of refusing every value."""
    lo, hi = int(get(min_key)), int(get(max_key))
    if lo <= hi:
        return lo, hi
    if (min_key, lo, hi) not in _INVERTED_SEEN:
        _INVERTED_SEEN.add((min_key, lo, hi))
        log.error("setting_range_inverted min_key=%s min=%s max_key=%s max=%s", min_key, lo, max_key, hi)
    return hi, lo


def clamped_default(default_key: str) -> int:
    """The new-agency default of a range group, never outside the range the platform allows today."""
    group = range_group(default_key)
    if group is None or group[0] != default_key:
        raise KeyError(f"{default_key} is not the default of a range group")
    lo, hi = int_range(group[1], group[2])
    return max(lo, min(hi, int(get(default_key))))


def limit(key: str) -> Callable[[], int]:
    """A limiter's limit read at each call (:class:`app.ratelimit.FixedWindowLimiter` takes a callable)."""
    return lambda: int(get(key))


def flag(value: bool | Callable[[], bool]) -> bool:
    """A switch that is a plain bool or a callable read now (:func:`dry_run`)."""
    return bool(value()) if callable(value) else bool(value)


def dry_run(floor: bool, key: str) -> Callable[[], bool]:
    """Two keys on a delete (tech lead S279 Q7): dry while the Terraform floor (env) is on OR the admin switch is on."""
    return lambda: bool(floor) or bool(get(key))


def install(pool: Any) -> None:
    READER.install(pool)


async def loaded(pool: Any) -> bool:
    """False while this process never read the approved values: every read then serves a compiled default. Tries one
    read first. A last good snapshot counts as loaded."""
    return READER._snapshot is not None or await READER.refresh(force=True, pool=pool)


def confirmed() -> bool:
    """False while the values in force are not what the database holds: it was never read, or the last read failed (the
    compiled defaults or the last good snapshot are then served). For a switch that must be off when in doubt."""
    return READER._snapshot is not None and READER.last_error is None


async def _refresh_forever(get_pool: Callable[[], Awaitable[Any]]) -> None:
    while True:  # the pool is created on first use (app.db.Database.pool); a failed connect retries next window
        try:
            READER.install(await get_pool())
            break
        except Exception as exc:  # noqa: BLE001 — the defaults stay in force until the database answers
            log.warning("settings_pool_unavailable error=%s", type(exc).__name__)
            await asyncio.sleep(READER.max_age_s)
    await READER.run_refresher()


def start_refresher(get_pool: Callable[[], Awaitable[Any]]) -> asyncio.Task[None] | None:
    """Refresh the platform snapshot in the background through the pool ``get_pool`` returns (``Database.pool``).
    None under ENVIRONMENT=test: tests read the defaults (or monkeypatch :func:`get`)."""
    if os.environ.get("ENVIRONMENT") == "test":
        return None
    return asyncio.create_task(_refresh_forever(get_pool), name="crm-settings-refresher")


async def stop_refresher(task: asyncio.Task[None] | None) -> None:
    if task is None:
        return
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)


__all__ = [
    "COMPILED_DEFAULTS",
    "Definition",
    "GUIDES",
    "KEY_PREFIX",
    "READER",
    "RANGE_GROUPS",
    "Resolution",
    "aget",
    "as_decimal",
    "clamped_default",
    "coerce",
    "configure_env",
    "decimal",
    "definition",
    "dry_run",
    "flag",
    "forget_tenant",
    "get",
    "guide",
    "install",
    "int_range",
    "invalidate",
    "keys",
    "limit",
    "load_definitions",
    "parse_text",
    "range_group",
    "resolve",
    "start_refresher",
    "stop_refresher",
    "tenant_get",
    "tenant_refresh",
    "validate",
]
