"""``crm_lifecycle``: the daily data lifecycle run of every agency (AA-942; design §3.5, §3.6, R21, R23).

Queued **due now** once per UTC day from ``JOB_RETENTION_UTC_HOUR`` by :class:`DailyLifecycleSchedule` (never queued
ahead: the deploy gate and the DB Migrate idle check count a queued row as busy). For every agency of the registry
(active or locked; an offboarding / offboarded one is the offboarding job's), in one transaction per agency:

1. **Form submissions** past ``redact_after`` (90 days): payload redacted (``payload_enc`` NULL, row kept), unless the
   row is held (crm-010 hold rule 4d, ``crm.hold_row``: its trip or its traveller is held). A hold placed between the
   check and the update makes the hold guard trigger refuse it (rule 4h, CRM10): the agency counts as failed and the
   next run retries. (No table lock here: the SHARE lock is only taken by ``crm.erase_subject``.)
2. **LLM calls** older than 180 days: deleted (``crm.lifecycle_purge_expired``; the daily rollup stays), with the
   crm-009 placeholder maps they still have, not under an agency hold. The same call deletes the agency's CIS
   membership inbox rows received more than 90 days ago (crm-018, DM-7; AA-978 follow-up).
3. **Trash** past ``purge_after``: relationships, tasks, notes, documents, trips, then clients, each through
   ``crm.erase_subject`` in its own savepoint (a hold, a delete block or a client still on a live trip keeps that one
   item and is counted). AA-1268: a relationship is a pair of rows (crm-006 ``traveler_relation_mirror``: erasing one
   deletes its inverse in the same statement), both trashed with the same ``purge_after``; once one row of a pair is
   purged (or, in a DRY RUN, would be), its inverse is counted ``trash_relation_already_gone`` and not erased again. An
   item the erase no longer finds (CRM13, removed earlier in the same run) is counted ``trash_<kind>_already_gone``:
   nothing was kept. AA-1398 (crm-100, crm-101): a trip, booking line or agency supplier that carries an accounting
   record (``crm.accounting_delete_blockers``: a numbered invoice, a payment, an executed refund, a charge, a
   commission, a supplier bill) or a document that is an accounting voucher (``crm.document_is_accounting_voucher``)
   is never erased. Such an item can only be in the trash if it was trashed before crm-100 / crm-101 (the trash
   refuses it since): the run moves it back out of the trash (``deleted_at`` cleared, a ``restore`` event with reason
   ``accounting_record``) and counts ``trash_restored_accounting_record``, so it is visible again instead of sitting in
   a trash it can neither leave nor be restored from (the restore window passed). A DRY RUN only counts it. The
   database refuses its erase too (CRM11 for a trip, CRM58 for the cascade of a line or a supplier). AA-1336: an
   unmatched mail conversation is trash too. One that was linked to a client or trip while it waited, or that is not a
   mail conversation, is never erased: it moves back out of the trash and is counted
   ``trash_restored_conversation_linked`` or ``trash_restored_channel_not_supported`` (a DRY RUN only counts it).
4. **Auto-archive**: a client with no trip activity for ``auto_archive_months`` and no open trip is archived with
   reason ``auto_inactive``; the owner then decides on Settings > Data and privacy whether to delete it.
5. **Old unmatched mail** (AA-1336): an e-mail conversation that belongs to nobody (no client, trip, supplier or sales
   partner) and saw no change for ``crm.retention.unmatched_message_days`` days moves to the trash, oldest first, with
   the agency's ``trash_days`` window; the owner can restore it (a restore starts a full new period). Never a direct
   erase, and never an SMS / WhatsApp conversation (the sender's STOP lives only on that row). A move is no deletion,
   so it is no candidate of the growth stop: counted ``unmatched_trashed``, with every conversation past the setting
   under ``unmatched_waiting`` (uncapped). What one run moves comes due for deletion together after ``trash_days``, so
   a run moves at most half of ``crm.retention.lifecycle_growth_floor`` (:func:`sweep_cap`): a backlog leaves over
   several days and never trips the growth stop by itself.
6. One ``crm.lifecycle_run`` row and one ``lifecycle_run`` audit event per agency (counts only).

**The pilot agency: only its own deletions run** (AA-969, root ADR 0019 d16): for an agency whose
``crm.tenant.is_pilot`` is set (the CIS pilot marker, crm-044), the AA-initiated clean-up is skipped (steps 1, 2, 4
and 5: redaction, the LLM call / inbox purge, auto-archive, the unmatched mail) and the agency is counted
``pilot_skipped``; step 3 still runs, because the trash purge carries out the agency's own deletions on the agency's
own window (``trash_days``, 1 to 30 days, shorter than the pilot). Its ``lifecycle_run`` row and audit event are
written as for any agency. The skipped windows (90 / 180 days, months of inactivity) are longer than the pilot (at
most 8 weeks), so the skip changes nothing for data written during the pilot; only unmatched mail under a setting
below 8 weeks waits longer. Once CIS clears the marker the next daily run treats the agency like any other
(:mod:`app.lifecycle.pilot`).

**DRY RUN** while ``LIFECYCLE_DRY_RUN`` is on (the default): every step counts and nothing changes. Logs carry counts
and codes only; the job result is counts (ids-only payload guard).

**Growth stop** (data standards DM-7.2, AA-1396, :mod:`app.lifecycle.growth`): every agency run (live or DRY RUN)
first counts its **candidates**, every item due under each deleting step, uncapped (:func:`due`: one ``count(*)`` per
capped step, the LLM call / inbox purge in count mode). ``BATCH`` limits only what one run deletes per step, never the
count, so a surge in a single step (100k submissions due at once) is seen whole, as the CIS / Booking kinds count every
row due and limit only the deletion. The ``due_*`` counts go into the run's ``crm.lifecycle_run`` row, so the next
run's baseline is the same measure. When a live run's candidates are above ``crm.retention.growth_factor`` x the
agency's previous run (its newest ``crm_lifecycle`` row, live or DRY RUN) and above
``crm.retention.lifecycle_growth_floor``, it deletes nothing for that agency, writes a DRY RUN row of kind
``crm_lifecycle_stopped`` with the due counts, puts ``reason_code`` ``growth_stopped`` and the agency id under
``growth_stopped_tenant_ids`` in the job result, logs ``lifecycle_growth_stopped`` with the counts and raises the
``retention_growth_stopped`` ops alert (once per agency and UTC day). The other agencies run as usual.
"""

from __future__ import annotations

import json
import logging
from collections import Counter
from collections.abc import Callable
from datetime import UTC, date, datetime
from typing import TYPE_CHECKING, Any

import asyncpg

from app import platform_settings as ps
from app.audit_export import registry
from app.documents.store import DocumentStore
from app.errors import Forbidden, NotFound, ServiceError
from app.jobs import queue
from app.jobs.kinds import LIFECYCLE
from app.jobs.queue import Job
from app.jobs.worker import Handler
from app.lifecycle import erase, growth
from app.lifecycle.pilot import is_pilot
from app.lifecycle.window import trash_days, unmatched_message_days
from app.observability import ops_alerts
from app.platform_settings import flag
from app.tenancy import LifecycleContext, lifecycle_tx
from app.vault import Vault

if TYPE_CHECKING:  # pragma: no cover
    from app.vault import KeyProvider

log = logging.getLogger(__name__)

ACTOR = "job:crm_lifecycle"
SCHEDULER = "scheduler:crm-lifecycle"
MAX_ATTEMPTS = 3
HISTORY_DAYS = 30
BATCH = 500
OPEN_STAGES = ("inquiry", "qualifying", "proposal", "booked", "pre_departure", "travelling")
# AA-944: planning lines before their trips; suppliers last (a purge refuses one that any line still names).
# AA-1336: an unmatched e-mail conversation hangs off nothing, it only has to go before the trips and clients.
TRASH_ORDER = (
    "relation",
    "task",
    "note",
    "document",
    "conversation",
    "booking_line",
    "trip",
    "traveler",
    "agency_supplier",
)
# AA-1398 (crm-100): the trash kinds whose erase can reach an accounting record (asked before each erase); crm-101: a
# document that is an accounting voucher.
ACCOUNTING_KINDS = ("trip", "booking_line", "agency_supplier")
ACCOUNTING_SQL = "SELECT crm.accounting_delete_blockers($1, $2)"
VOUCHER_SQL = "SELECT crm.document_is_accounting_voucher($1)"
# AA-1336: the purge deletes only an e-mail conversation that still belongs to nobody (asked again under a lock).
CONVERSATION_KEEP_SQL = """
SELECT CASE WHEN num_nonnulls(trip_id, traveler_id, agency_supplier_id, sales_partner_id) > 0 THEN 'conversation_linked'
            WHEN channel <> 'email' THEN 'channel_not_supported' END
  FROM crm.conversation WHERE conversation_id = $1 FOR UPDATE
"""
RESTORE_SQL = {
    kind: f"UPDATE crm.{table} SET deleted_at = NULL, deleted_by = NULL, purge_after = NULL "  # noqa: S608
    f"WHERE {key} = $1"
    for kind, (table, key) in {
        "trip": ("trip", "trip_id"),
        "booking_line": ("booking_line", "booking_line_id"),
        "agency_supplier": ("agency_supplier", "agency_supplier_id"),
        "document": ("document", "document_id"),
        "conversation": ("conversation", "conversation_id"),
    }.items()
}
TRASH_TABLE = {
    "relation": ("traveler_relation", "relation_id"),
    "task": ("task", "task_id"),
    "note": ("note", "note_id"),
    "document": ("document", "document_id"),
    "conversation": ("conversation", "conversation_id"),
    "trip": ("trip", "trip_id"),
    "traveler": ("traveler", "traveler_id"),
    "booking_line": ("booking_line", "booking_line_id"),
    "agency_supplier": ("agency_supplier", "agency_supplier_id"),
}

REDACT_DUE_SQL = """
SELECT s.submission_id,
       crm.hold_row(s.trip_id, s.traveler_id) AS held
  FROM crm.form_submission s
 WHERE s.payload_redacted_at IS NULL AND s.redact_after <= now()
 ORDER BY s.redact_after, s.submission_id
 LIMIT $1
"""
REDACT_SQL = """
UPDATE crm.form_submission SET payload_enc = NULL, payload_redacted_at = now()
 WHERE submission_id = ANY($1::uuid[]) AND payload_redacted_at IS NULL
"""
# AA-1268: the column naming the other row of a pair that one erase deletes together (crm-006: a relationship and its
# inverse, kept in step by the traveler_relation_mirror trigger, also for deleted_at / purge_after).
PAIR_COLUMN = {"relation": "inverse_id"}
TRASH_DUE_SQL = {
    kind: f"SELECT {key} AS id, {PAIR_COLUMN.get(kind, 'NULL::uuid')} AS pair FROM crm.{table} "  # noqa: S608
    f"WHERE deleted_at IS NOT NULL AND purge_after <= now() ORDER BY purge_after, {key} LIMIT $1"
    for kind, (table, key) in TRASH_TABLE.items()
}
ARCHIVE_MONTHS_SQL = "SELECT auto_archive_months FROM crm.tenant_settings WHERE tenant_id = $1"
INACTIVE_SQL = """
SELECT t.traveler_id FROM crm.traveler t
 WHERE t.deleted_at IS NULL AND t.archived_at IS NULL
   AND greatest(t.updated_at, coalesce((
         SELECT max(greatest(tr.updated_at, coalesce(tr.end_date::timestamptz, tr.updated_at)))
           FROM crm.trip_traveler tt JOIN crm.trip tr ON tr.trip_id = tt.trip_id
          WHERE tt.traveler_id = t.traveler_id), t.updated_at)) < now() - make_interval(months => $1)
   AND NOT EXISTS (
         SELECT 1 FROM crm.trip_traveler tt JOIN crm.trip tr ON tr.trip_id = tt.trip_id
          WHERE tt.traveler_id = t.traveler_id AND tr.deleted_at IS NULL AND tr.stage = ANY($2::text[]))
 ORDER BY t.traveler_id
 LIMIT $3
"""
AUTO_ARCHIVE_SQL = """
UPDATE crm.traveler SET archived_at = now(), archive_reason = 'auto_inactive', archived_by = $2
 WHERE traveler_id = ANY($1::uuid[]) AND archived_at IS NULL AND deleted_at IS NULL
"""
# AA-1336: unmatched mail nobody touched for $1 days. ``updated_at`` counts too: a restore or late mail starts a new
# period. Both columns are compared on their own so conversation_unmatched_idx serves the read.
UNMATCHED_OLD = """
  FROM crm.conversation c
 WHERE c.traveler_id IS NULL AND c.trip_id IS NULL AND c.agency_supplier_id IS NULL AND c.sales_partner_id IS NULL
   AND c.channel = 'email' AND c.deleted_at IS NULL
   AND c.last_message_at < now() - make_interval(days => $1) AND c.updated_at < now() - make_interval(days => $1)
   AND NOT crm.legal_hold_blocks('conversation', c.conversation_id)
"""
UNMATCHED_WAITING_SQL = f"SELECT count(*) {UNMATCHED_OLD}"  # noqa: S608 — fixed text
# SKIP LOCKED: a conversation that a mail or a member is writing to at this moment is not old; the next run looks again.
UNMATCHED_DUE_SQL = f"""
SELECT c.conversation_id {UNMATCHED_OLD}
 ORDER BY c.last_message_at, c.conversation_id
 LIMIT $2
   FOR UPDATE OF c SKIP LOCKED
"""  # noqa: S608 — fixed text
UNMATCHED_TRASH_SQL = """
UPDATE crm.conversation SET deleted_at = now(), deleted_by = $2, purge_after = now() + make_interval(days => $3)
 WHERE conversation_id = ANY($1::uuid[]) AND deleted_at IS NULL
"""
# AA-1396: the candidates of the growth stop, uncapped (BATCH limits the deletion only): the form submissions due for
# redaction and the trash past purge_after of every kind, counted in the agency's own context (RLS).
DUE_TRASH_SQL = ",\n       ".join(
    f"(SELECT count(*) FROM crm.{table} x WHERE x.deleted_at IS NOT NULL AND x.purge_after <= now())"  # noqa: S608
    f" AS {growth.DUE_PREFIX}trash_{kind}"
    for kind, (table, _key) in TRASH_TABLE.items()
)
DUE_SQL = f"""
SELECT (SELECT count(*) FROM crm.form_submission x
         WHERE x.payload_redacted_at IS NULL AND x.redact_after <= now()) AS {growth.DUE_PREFIX}submission,
       {DUE_TRASH_SQL}
"""  # noqa: S608 — fixed names
RUN_SQL = "INSERT INTO crm.lifecycle_run (kind, dry_run, counts) VALUES ($1, $2, $3::jsonb)"
# AA-1396: the agency's previous run (RLS: inside its own context), the baseline of the growth stop. A stopped run is
# recorded under another kind, so it is never the baseline.
PREVIOUS_RUN_SQL = """
SELECT dry_run, counts::text AS counts FROM crm.lifecycle_run
 WHERE tenant_id = $1 AND kind = $2
 ORDER BY created_at DESC, run_id
 LIMIT 1
"""
STOPS_LISTED = 500  # technical-constant: bound of the stopped agency id list in one job result (payload guard: 1000)


async def _accounting_record(ctx: LifecycleContext, kind: str, object_id: Any) -> bool:
    """AA-1398: the item's erase would take an accounting record (a trip, line or supplier) or it is an accounting
    voucher (a document)."""
    if kind in ACCOUNTING_KINDS:
        return bool(await ctx.conn.fetchval(ACCOUNTING_SQL, kind, object_id))
    if kind == "document":
        return bool(await ctx.conn.fetchval(VOUCHER_SQL, object_id))
    return False


async def _keep_reason(ctx: LifecycleContext, kind: str, object_id: Any) -> str | None:
    """Why a due trash item goes back out of the trash instead of being erased; None = erase it. An accounting record
    is never purged (Accounting Law Art. 41(5); trashed before the rule existed); a conversation that belongs to a
    client, a trip or a partner is part of that record (AA-1336)."""
    if kind == "conversation":
        reason: str | None = await ctx.conn.fetchval(CONVERSATION_KEEP_SQL, object_id)
        return reason
    return "accounting_record" if await _accounting_record(ctx, kind, object_id) else None


async def _purge_one(
    ctx: LifecycleContext,
    kind: str,
    object_id: Any,
    *,
    dry_run: bool,
    vault: Vault | None,
    store: DocumentStore | None,
) -> str:
    """One due trash item: erased (``trash_<kind>_purged``), kept (``trash_kept_<code>``), already gone
    (``trash_<kind>_already_gone``, AA-1268: an earlier erase of the same run took it), or (AA-1398) moved back out of
    the trash when it must stay (:func:`_keep_reason`). Returns the count key."""
    if kind == "traveler" and vault is None:
        return "trash_kept_no_keys"
    reason = await _keep_reason(ctx, kind, object_id)
    if reason is not None:
        if not dry_run:
            await ctx.conn.execute(RESTORE_SQL[kind], object_id)
            ctx.audit("restore", "allowed", kind, str(object_id), reason=reason)
        return f"trash_restored_{reason}"
    try:
        async with ctx.conn.transaction():  # one item per savepoint: a refusal keeps that item only
            await erase.erase(ctx, kind, object_id, dry_run=dry_run, vault=vault, store=store)
    except ServiceError as exc:
        if exc.code == "subject_not_found":  # AA-1268: in the due list a moment ago; this run's erases removed it
            return f"trash_{kind}_already_gone"
        return f"trash_kept_{exc.code}"
    return f"trash_{kind}_purged"


def sweep_cap(growth_floor: int) -> int:
    """AA-1336: how many unmatched conversations one run moves to the trash. They come due for deletion on one day, so
    the batch stays at half of the count that always passes the growth stop (the other half is the agency's own
    deletions). A floor of 0 or 1 therefore moves nothing: ``unmatched_waiting`` shows the backlog."""
    return min(BATCH, growth_floor // 2)


async def _sweep_unmatched(ctx: LifecycleContext, *, dry_run: bool, cap: int) -> dict[str, int]:
    """Step 5: old unmatched mail to the trash (a DRY RUN counts what this run would move)."""
    days = unmatched_message_days()
    waiting = int(await ctx.conn.fetchval(UNMATCHED_WAITING_SQL, days) or 0)
    if dry_run:
        return {"unmatched_waiting": waiting, "unmatched_trashed": min(waiting, cap)}
    ids = [r["conversation_id"] for r in await ctx.conn.fetch(UNMATCHED_DUE_SQL, days, cap)]
    if ids:
        await ctx.conn.execute(UNMATCHED_TRASH_SQL, ids, ACTOR, await trash_days(ctx))
        for conversation_id in ids:
            ctx.audit("delete", "allowed", "conversation", str(conversation_id), reason="to_trash")
    return {"unmatched_waiting": waiting, "unmatched_trashed": len(ids)}


async def _steps(
    ctx: LifecycleContext,
    *,
    dry_run: bool,
    keys: KeyProvider | None,
    store: DocumentStore | None,
    pilot: bool,
    cap: int,
) -> dict[str, int]:
    """Steps 1 to 5 for one agency; nothing is recorded. Returns the counts."""
    counts: Counter[str] = Counter()

    if not pilot:
        due = await ctx.conn.fetch(REDACT_DUE_SQL, BATCH)
        free = [r["submission_id"] for r in due if not r["held"]]
        counts["submission_held"] = len(due) - len(free)
        if free and not dry_run:
            await ctx.conn.execute(REDACT_SQL, free)
        counts["submission_redacted"] = len(free)

        purged = await erase.purge_expired(ctx, dry_run=dry_run)
        counts["llm_call_purged"] = purged.get("llm_call", 0)
        counts["llm_call_held"] = purged.get("held", 0)
        counts["placeholder_map_purged"] = purged.get("placeholder_map", 0)
        counts["membership_inbox_purged"] = purged.get("membership_inbox", 0)  # crm-018; 0 before it is applied

    vault = Vault(keys, ctx) if keys is not None else None
    for kind in TRASH_ORDER:
        gone: set[Any] = set()  # AA-1268: the other rows of the pairs this run erased (or, DRY RUN, would erase)
        for r in await ctx.conn.fetch(TRASH_DUE_SQL[kind], BATCH):
            if r["id"] in gone:
                counts[f"trash_{kind}_already_gone"] += 1
                continue
            key = await _purge_one(ctx, kind, r["id"], dry_run=dry_run, vault=vault, store=store)
            counts[key] += 1
            pair = r.get("pair")
            if pair is not None and key == f"trash_{kind}_purged":
                gone.add(pair)

    if not pilot:
        months = await ctx.conn.fetchval(ARCHIVE_MONTHS_SQL, ctx.tenant_id)
        months = months or ps.clamped_default(ps.ARCHIVE_MONTHS_DEFAULT)
        rows = await ctx.conn.fetch(INACTIVE_SQL, int(months), list(OPEN_STAGES), BATCH)
        inactive = [r["traveler_id"] for r in rows]
        if inactive and not dry_run:
            await ctx.conn.execute(AUTO_ARCHIVE_SQL, inactive, ACTOR)
        counts["traveler_auto_archived"] = len(inactive)

        counts.update(await _sweep_unmatched(ctx, dry_run=dry_run, cap=cap))

    return {k: int(v) for k, v in sorted(counts.items())}


async def due(ctx: LifecycleContext, *, pilot: bool) -> dict[str, int]:
    """The growth stop's candidates per step (AA-1396): every item due, not only the ``BATCH`` one run deletes. The
    pilot agency (AA-969 d16) has only its trash purge, so only the trash counts."""
    row = dict(await ctx.conn.fetchrow(DUE_SQL))
    counts = {str(k): int(v or 0) for k, v in row.items()}
    if pilot:
        counts.pop(f"{growth.DUE_PREFIX}submission")
    else:
        purged = await erase.purge_expired(ctx, dry_run=True)  # uncapped: its count is the whole due set
        for key in ("llm_call", "placeholder_map", "membership_inbox"):
            counts[f"{growth.DUE_PREFIX}{key}"] = int(purged.get(key, 0))
    return dict(sorted(counts.items()))


async def previous_run(ctx: LifecycleContext) -> growth.Baseline:
    """The agency's newest ``crm_lifecycle`` row (live or DRY RUN; a stopped run has another kind) as the baseline of
    the growth stop, in the candidates measure (:func:`app.lifecycle.growth.baseline_count`); none recorded = 0 (only
    the floor applies)."""
    row = await ctx.conn.fetchrow(PREVIOUS_RUN_SQL, ctx.tenant_id, LIFECYCLE)
    if row is None:
        return growth.Baseline.none()
    counts = json.loads(row["counts"]) if isinstance(row["counts"], str) else dict(row["counts"])
    return growth.Baseline(growth.baseline_count(counts), "dry_run" if row["dry_run"] else "live")


async def run_agency(
    ctx: LifecycleContext,
    *,
    dry_run: bool,
    keys: KeyProvider | None,
    store: DocumentStore | None,
    pilot: bool = False,
    rule: growth.GrowthRule | None = None,
) -> dict[str, Any]:
    """The six steps for one agency (inside its :func:`app.tenancy.lifecycle_tx`). Returns the counts. ``pilot``
    (AA-969 d16): only the agency's own deletions (the trash purge, step 3) and the run record (step 6) run.

    Every run first counts its candidates (:func:`due`, recorded with the run's counts); a live run stops on the growth
    rule (``rule``, default the settings in force; AA-1396): then it returns ``{"growth_stop": <the decision for the job
    result>}`` only, having changed nothing but the stopped run's record and audit event."""
    rule = rule if rule is not None else growth.GrowthRule.lifecycle()
    candidates = await due(ctx, pilot=pilot)
    if not dry_run:
        decision = growth.decide(
            growth.candidates(candidates),
            await previous_run(ctx),
            rule,
        )
        if decision.stop:
            await ctx.conn.execute(RUN_SQL, growth.STOPPED_KIND, True, json.dumps(candidates))
            ctx.audit("lifecycle_run", "allowed", "tenant", str(ctx.tenant_id), reason=growth.STOP_REASON)
            return {"growth_stop": decision.result()}
    steps = await _steps(ctx, dry_run=dry_run, keys=keys, store=store, pilot=pilot, cap=sweep_cap(rule.floor))
    result = {**steps, **candidates}
    await ctx.conn.execute(RUN_SQL, LIFECYCLE, dry_run, json.dumps(result))
    ctx.audit("lifecycle_run", "allowed", "tenant", str(ctx.tenant_id), reason="dry_run" if dry_run else "applied")
    return result


def build_handler(
    *, dry_run: bool | Callable[[], bool], keys: KeyProvider | None = None, store: DocumentStore | None = None
) -> Handler:
    async def lifecycle(pool: asyncpg.Pool, _job: Job) -> dict[str, Any]:
        dry = flag(dry_run)  # AA-1096 L4: the Terraform floor and the admin switch, read at each run
        totals: Counter[str] = Counter()
        done = skipped = failed = pilot_skipped = 0
        stopped: list[str] = []
        rule = None if dry else growth.GrowthRule.lifecycle()  # AA-1396: one reading of the settings per run
        for agency in await registry.agencies(pool):
            try:
                async with lifecycle_tx(pool, agency.tenant_id, actor=ACTOR) as ctx:
                    pilot = await is_pilot(ctx)  # AA-969 d16: only the pilot agency's own deletions run
                    counts = await run_agency(ctx, dry_run=dry, keys=keys, store=store, pilot=pilot, rule=rule)
            except (Forbidden, NotFound):
                skipped += 1  # offboarding / offboarded: the offboarding job owns it
                continue
            except ServiceError as exc:
                failed += 1
                log.error("lifecycle_failed tenant_id=%s code=%s", agency.tenant_id, exc.code)
                continue
            except Exception as exc:  # noqa: BLE001 — one agency's unexpected error must not skip every later agency
                failed += 1
                log.error("lifecycle_failed tenant_id=%s error_class=%s", agency.tenant_id, type(exc).__name__)
                continue
            if pilot:
                pilot_skipped += 1
                log.info("lifecycle_pilot_aa_steps_skipped tenant_id=%s", agency.tenant_id)
            done += 1
            stop = counts.get("growth_stop")
            if stop is not None:  # AA-1396 (DM-7.2): nothing deleted for this agency, the next runs stop the same way
                stopped.append(str(agency.tenant_id))
                log.error(
                    "lifecycle_growth_stopped tenant_id=%s candidates=%s previous=%s allowed=%s baseline=%s",
                    agency.tenant_id,
                    stop["candidates_count"],
                    stop["previous_count"],
                    stop["allowed_count"],
                    stop["mode"],
                )
                ops_alerts.emit(
                    "retention_growth_stopped",
                    f"{LIFECYCLE}:{agency.tenant_id}:{datetime.now(UTC).date().isoformat()}",
                    kind=LIFECYCLE,
                    tenant_id=agency.tenant_id,
                    candidates=stop["candidates_count"],
                    previous=stop["previous_count"],
                    allowed=stop["allowed_count"],
                    baseline=stop["mode"],
                )
                continue
            totals.update(counts)
            log.info(
                "lifecycle_run tenant_id=%s dry_run=%s %s",
                agency.tenant_id,
                dry,
                " ".join(f"{k}={v}" for k, v in counts.items() if v),
            )
        return {
            "dry_run": dry,
            "agency_count": done,
            "skipped_count": skipped,
            "failed_count": failed,
            "pilot_skipped_count": pilot_skipped,
            "growth_stopped_count": len(stopped),
            **(
                {"reason_code": growth.STOP_REASON, "growth_stopped_tenant_ids": stopped[:STOPS_LISTED]}
                if stopped
                else {}
            ),
            **{f"{k}_count": int(v) for k, v in sorted(totals.items())},
        }

    return lifecycle


def schedule_key(day: date) -> str:
    return f"{LIFECYCLE}:schedule:{day.isoformat()}"


class DailyLifecycleSchedule:
    """Worker maintenance hook: one ``crm_lifecycle`` run per UTC day, due now, from ``utc_hour``; never ahead."""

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
            LIFECYCLE,
            {"purpose": "daily_schedule"},
            idempotency_key=schedule_key(today),
            max_attempts=MAX_ATTEMPTS,
            created_by=SCHEDULER,
        )
        await queue.prune(pool, LIFECYCLE, HISTORY_DAYS)
        self._done_day = today
        return job_id
