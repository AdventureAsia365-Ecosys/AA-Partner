"""Per-kind facts for ``crm.job``: expected run time, the deploy-gate exemptions (ported from AA-Booking, AA-751) and
the deploy-blocking kinds (AA-993 G5).

A running job counts as **overdue** in the backlog metrics (:mod:`app.jobs.metrics`) once its current attempt has run
longer than the setting ``crm.ops.jobs_overdue_factor`` x its expected seconds. Every kind the worker handles must be
listed here (a unit test
compares this map with the handlers the lifespan registers).

``DEPLOY_BLOCKING_KINDS`` (AA-993 G5): the deploy gate is unsafe only while a row of one of these kinds is RUNNING,
or QUEUED and due within ``DEPLOY_BLOCKING_HORIZON_SECONDS``. Empty since AA-993 G4b (``crm_dispatch`` left it, see
below); the mechanism stays for a future kind that cannot be released mid-run. Queued and running rows of every other
kind are reported but do not block.

``DEPLOY_GATE_EXEMPT``: kinds the deploy gate (``GET /crm/ci/deploy-gate``) leaves out of its ``active`` /
``by_status`` / ``by_kind`` counts (information only since AA-993 G5; the reasons below date from when those counts
decided the deploy). ``crm_heartbeat`` is the
always-queued liveness kind (one row per minute slot): counting it would block every deploy, and interrupting it is
harmless. It is also idle-exempt in AA-CIS-Infra DB Migrate (``db/owners.yaml`` ``idle_exempt_kinds``), so a CIS,
Booking or TripPlanner migration is never blocked by the CRM (card CRM-04 E check). ``crm_job_retention`` is
deliberately NOT exempt: it is queued only when due (``handlers.DailyRetentionSchedule``), so it blocks only while it
really runs. The AA-940 kinds ``crm_audit_export`` (hourly) and ``crm_audit_retention`` (daily) follow the same rule,
and so do the AA-942 kinds: ``crm_lifecycle`` (daily, due-now hook), ``crm_offboard`` and ``crm_dispatch`` (one row per
event; a message's row waits its 10-second undo delay), AA-943's hourly ``crm_stage_date_rule`` and AA-944's daily
``crm_fx_fetch``, and AA-945's ``crm_mail_ingest`` (queued only while forwarded mail waits), ``crm_mail_health``
(daily) and ``crm_mail_history_import`` (one per upload).

AA-978: ``crm_membership_pull`` (the CIS membership feed) is Recurring every 20 s, so like the heartbeat it always
holds its next slot's row queued: it is exempt here and in DB Migrate (Infra ``owners.yaml`` ``idle_exempt_kinds``).
Interrupting it is harmless (each event is its own transaction, recorded once in ``crm.membership_inbox``).

AA-947: ``crm_booking_sync`` (the AA outage queue and the Booking event feed) is Recurring every 60 s, plus one-agency
nudge rows queued by the AA requests: exempt here and in DB Migrate for the same reason (Infra ``owners.yaml``
``idle_exempt_kinds``); every request and every event is its own short transaction, and a request a stopped run held
is sent again only after its lease (with the same Idempotency-Key). ``crm_catalog_sync`` (hourly, due-now hook) is not
exempt.
"""

from __future__ import annotations

HEARTBEAT = "crm_heartbeat"
JOB_RETENTION = "crm_job_retention"
# AA-936: one stored inquiry -> traveller, profile, trip at Inquiry, reply task (app.intake.process).
INTAKE_PROCESS = "crm_intake_process"
# AA-940: the hourly audit export (both Object Lock buckets, hash chain) and the daily audit retention (verify, drop).
AUDIT_EXPORT = "crm_audit_export"
AUDIT_RETENTION = "crm_audit_retention"
# AA-938: hourly delete of expired F3 placeholder maps (app.privacy.purge), queued due-now, never ahead.
PLACEHOLDER_PURGE = "crm_placeholder_purge"
# AA-942: the daily data lifecycle run (redaction, LLM-call purge, trash purge, auto-archive), the agency offboarding
# steps (export, erase) and one outbound message through the dispatcher gate.
LIFECYCLE = "crm_lifecycle"
OFFBOARD = "crm_offboard"
DISPATCH = "crm_dispatch"
# AA-943: the hourly trip date rule (booked / pre-departure -> travelling on the departure date, travelling ->
# completed on the return date; app.stages_job), queued due-now, never ahead.
STAGE_DATE_RULE = "crm_stage_date_rule"
# AA-944: the daily platform FX rates (app.fx.fetch), queued due-now once per UTC day, never ahead.
FX_FETCH = "crm_fx_fetch"
# AA-978: pull the CIS tenant.membership.v1 feed (app.cis.membership_feed), Recurring every 20 s.
MEMBERSHIP_PULL = "crm_membership_pull"
# AA-945: forwarded mail from the ingest bucket (queued per minute only while raw/ holds objects, app.mail.ingest),
# the daily mailbox health check (due-now hook, app.mail.health) and one mbox / CSV history import per upload.
MAIL_INGEST = "crm_mail_ingest"
MAIL_HEALTH = "crm_mail_health"
MAIL_IMPORT = "crm_mail_history_import"
# AA-947: the AA outage queue + the Booking /events feed (app.booking.sync), Recurring every 60 s, nudged per request;
# the hourly cache of published AA tours from CIS catalog.http.v1 (app.catalog.sync), queued due-now.
BOOKING_SYNC = "crm_booking_sync"
CATALOG_SYNC = "crm_catalog_sync"
# AA-979 P2b: tell CIS which partner-pool identity accepted a Content studio invitation (app.members.studio), one row
# per accepted invitation, queued in the accept transaction. Not deploy-gate exempt (exists only while due / retried).
STUDIO_ACTIVATION = "crm_studio_activation"
# AA-967: one portability export (the agency's or one client's ZIP, app.portability.exports), queued by the owner's
# request. Not deploy-gate exempt (exists only while queued / building).
DATA_EXPORT = "crm_data_export"
# AA-962: one slice (500 rows) of an agency's client import (app.imports.service), queued by the owner's start or by
# the slice before it. Not deploy-gate exempt (exists only while queued / running).
CLIENT_IMPORT = "crm_client_import"
# AA-956: the Module 8 ops release (app.ops_release.job): hourly for every agency (due-now hook) plus one-trip nudges
# queued when Booking confirms / cancels an AA line, a member withdraws or a trip is cancelled. Not deploy-gate exempt
# (exists only while due / queued by an event).
OPS_RELEASE_SYNC = "crm_ops_release_sync"
# AA-958: one agency's WhatsApp template sync from its own Twilio account (app.messaging.health), queued on connect and
# on Refresh; the daily SMS / WhatsApp connection check of every agency (account read + template sync), queued due-now.
# Neither is deploy-gate exempt (each exists only while due / queued by an action).
MESSAGING_TEMPLATES = "crm_messaging_templates"
MESSAGING_HEALTH = "crm_messaging_health"
# AA-959 (CRM-29a, Module 10): one workflow run's due steps (app.workflows.runner), queued when the run starts (after
# the Undo window for a member's action) and by the hourly tick for runs whose wait ended; the hourly tick
# (app.workflows.tick: date and special-date triggers, due runs, task due dates, the digest), queued due-now; and one
# agency's morning task digest (counts only, AA system mail), queued by the tick once per local day. None is
# deploy-gate exempt (each exists only while due); a run's long wait is never a queued-ahead row (the tick picks it).
WORKFLOW_RUN = "crm_workflow_run"
WORKFLOW_TICK = "crm_workflow_tick"
TASK_DIGEST = "crm_task_digest"
# S263 (AA-939 follow-up): the partner-account clean-up (app.members.accounts): partner-pool accounts that never signed
# in and that no member, live invitation or studio invitation needs any more are deleted. Queued due-now once per UTC
# day and by a test agency's delete (in its transaction). Not deploy-gate exempt (exists only while due / queued).
PARTNER_ACCOUNTS = "crm_partner_accounts"
# AA-1028 R1 slice 2: pull the CIS tenant.entitlements.v1 account feed and project each agency's plan, seats, allowed
# features and CIS lock (app.cis.entitlement_feed), queued due-now once per 2-minute slot by a maintenance hook. Not
# deploy-gate or DB Migrate exempt: a row exists only while due or running (seconds).
ENTITLEMENT_PULL = "crm_entitlement_pull"
# AA-969 part 2 (root ADR 0019 d16): the nightly export of the pilot agency alone (app.lifecycle.pilot), queued due-now
# once per UTC day; it only queues one crm_data_export row (seconds). Not deploy-gate exempt.
PILOT_BACKUP = "crm_pilot_backup"
# AA-1038 R5 slice 3 (root ADR 0019 d11): pull each agency's TripPlanner leads (lead.submitted.v1) into its intake
# (app.tripplanner.leads), queued due-now once per minute slot by a maintenance hook. Not deploy-gate or DB Migrate
# exempt: a row exists only while due or running (seconds).
TP_LEAD_PULL = "crm_tp_lead_pull"
# AA-1152 (S285 B2 option C, contract tripplanner.agency_prices.v1): publish each agency's own "from" prices to its
# TripPlanner pages (app.tripplanner.prices), queued due-now once per hour slot by a maintenance hook, plus one row for
# one agency after its owner changes its markups, rounding steps or switch. Not deploy-gate or DB Migrate exempt: a row
# exists only while due or running (seconds).
TP_PRICE_PUBLISH = "crm_tp_price_publish"
# AA-1070: one server-side PDF of a trip (confirmation, invoice, proposal, voucher; app.documents.pdf_job), queued by
# a member's request. Not deploy-gate exempt (exists only while queued / running, seconds).
PDF_RENDER = "crm_pdf_render"
# AA-1093 part 1: one AA tour's retirement or reinstatement fanned out to every agency (app.catalog.retired), queued by
# crm_catalog_sync in the transaction of the state write, one row per transition. Not deploy-gate exempt (exists only
# while queued / running, seconds).
TOUR_RETIRED_FANOUT = "crm_tour_retired_fanout"
# AA-1093 stage 2 (decision D2): the CRM step of the CIS tenant offboarding erasure saga (app.lifecycle.tenant_erase):
# pull the CIS erasure requests, then DRY RUN / apply / verify the agency's erase and report each to CIS. Queued due-now
# once per 2-minute slot by a maintenance hook. Not deploy-gate or DB Migrate exempt: a row exists only while due or
# running (an apply holds one transaction for the agency).
TENANT_ERASE = "crm_tenant_erase"
# AA-968 (CRM-36): the hourly campaign send pass (app.campaigns.send): per agency, the live campaigns' gates and today's
# clients up to the mailbox daily limit, queued due-now once per UTC hour. Not deploy-gate exempt (exists only while
# due / running); each client is one crm_dispatch row, so a released run sends nothing twice.
CAMPAIGN_TICK = "crm_campaign_tick"
# AA-1011 part 3: the one-way push of departures and tasks into the members' own Google / Microsoft 365 calendars
# (app.calendar.push): queued due-now once per hour slot by a maintenance hook, plus one row per connect / disconnect of
# one calendar (in the request's transaction). Not deploy-gate exempt (exists only while due / queued, seconds).
CALENDAR_PUSH = "crm_calendar_push"
# AA-704 slice 3: the daily purge of old questions to the agency assistant (app.assistant.purge): queued due-now by a
# maintenance hook like crm_job_retention, so not deploy-gate exempt; each batch is its own transaction, so a released
# run goes on where it stopped.
ASSISTANT_PURGE = "crm_assistant_purge"

DEFAULT_EXPECTED_SECONDS = 300

DEPLOY_GATE_EXEMPT: frozenset[str] = frozenset({HEARTBEAT, MEMBERSHIP_PULL, BOOKING_SYNC})

# AA-993 G5 (design D1.3-D1.4): the kinds whose RUNNING (or due QUEUED) row makes the deploy gate unsafe. None since
# AA-993 G4b: crm_dispatch commits a crm.dispatch_attempt row before the provider call (crm-023, app.dispatch.worker),
# so a run released after the send and before its decision is held send_uncertain by the re-claimed job instead of
# sending again. Every kind is released on shutdown and re-claimed by the new task. A kind that cannot be released
# mid-run (no checkpoint, an external side effect without a marker) goes here.
DEPLOY_BLOCKING_KINDS: frozenset[str] = frozenset()

# AA-993 G5 review: a QUEUED row of a deploy-blocking kind due within this window blocks too. The preflight runs before
# the image build + push and the old task keeps claiming until its SIGTERM minutes later, so it would claim the row and
# be stopped mid-run. 15 min covers build + push + roll.
DEPLOY_BLOCKING_HORIZON_SECONDS = 900

EXPECTED_SECONDS: dict[str, int] = {
    HEARTBEAT: 30,
    JOB_RETENTION: 900,
    INTAKE_PROCESS: 30,
    AUDIT_EXPORT: 300,
    AUDIT_RETENTION: 900,
    PLACEHOLDER_PURGE: 60,
    LIFECYCLE: 900,
    OFFBOARD: 600,
    DISPATCH: 30,
    STAGE_DATE_RULE: 120,
    FX_FETCH: 120,
    MEMBERSHIP_PULL: 30,
    MAIL_INGEST: 120,
    MAIL_HEALTH: 300,
    MAIL_IMPORT: 120,  # one slice (history_import.SLICE messages)
    BOOKING_SYNC: 60,
    CATALOG_SYNC: 300,
    STUDIO_ACTIVATION: 30,
    DATA_EXPORT: 600,
    CLIENT_IMPORT: 120,  # one slice (imports.service.SLICE rows)
    OPS_RELEASE_SYNC: 300,
    MESSAGING_TEMPLATES: 60,
    MESSAGING_HEALTH: 300,
    WORKFLOW_RUN: 60,
    WORKFLOW_TICK: 300,
    TASK_DIGEST: 120,
    PARTNER_ACCOUNTS: 300,
    ENTITLEMENT_PULL: 60,
    PILOT_BACKUP: 60,
    TP_LEAD_PULL: 120,
    TP_PRICE_PUBLISH: 300,
    PDF_RENDER: 60,
    TOUR_RETIRED_FANOUT: 120,
    TENANT_ERASE: 600,
    CAMPAIGN_TICK: 300,
    CALENDAR_PUSH: 300,
    ASSISTANT_PURGE: 300,
}


def expected_seconds(kind: str) -> int:
    return EXPECTED_SECONDS.get(kind, DEFAULT_EXPECTED_SECONDS)


def overdue_after_seconds(kind: str, factor: float) -> float:
    """Seconds after which the current attempt of a running job of ``kind`` counts as overdue: ``factor`` x its
    expected seconds. AA-1171: ``factor`` is the setting ``crm.ops.jobs_overdue_factor`` (crm-085, default 2), read by
    the caller (:mod:`app.jobs.metrics`)."""
    return float(factor) * expected_seconds(kind)
