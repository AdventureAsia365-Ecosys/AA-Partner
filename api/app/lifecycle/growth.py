"""The growth stop of the CRM retention runs (data standards DM-7.2; AA-1396).

A scheduled deletion run stops when it would touch more than twice the previous run's count. The rule and its floor
semantics are those of the CIS, Booking and TripPlanner retention kinds (AA-CIS-App
``services/jobs/retention_job.py`` ``decide_mode``, AA-Booking ``backend/app/retention/jobs.py`` ``decide_mode``,
AA-TripPlanner-Web ``backend/jobs/rate_counter_purge.py`` ``decide_mode``)::

    allowed = max(factor * previous, floor)
    stop when candidates > allowed

so a run at or below the floor always passes, whatever the previous run deleted, and a previous run of 0 allows the
floor. The multiplier and the floors are CRM settings (maker-checker, crm-099), read at each run, never constants:
``crm.retention.growth_factor`` (both kinds), ``crm.retention.lifecycle_growth_floor`` (items per agency, the default
is one ``crm_lifecycle`` batch like the CIS / Booking floor of one batch) and ``crm.retention.audit_growth_floor``
(monthly audit partitions).

**The candidates** are every item due, not only what one run deletes: ``crm_lifecycle`` deletes at most one batch per
step and per run, so it counts each step uncapped (``due_*`` counts, :func:`candidates`) and records them with the
run, like the CIS / Booking kinds that count every row due and limit only the deletion. A surge in a single step is
then seen whole, and the baseline is the same measure.

**The previous run** (the baseline) is the newest recorded run of the kind that was not itself stopped, live or DRY
RUN: ``crm_lifecycle`` reads the agency's own ``crm.lifecycle_run`` rows (one per agency per run, crm-010),
``crm_audit_retention`` its own succeeded ``crm.job`` results. Both kinds run DRY RUN every day until both delete keys
are off, so the first live run after the admin switch goes off compares with the DRY RUN count the tech lead approved
before turning it off (AA-1396 scope 4); from then on each live run compares with the previous live run. No recorded
run at all (a new agency) is a previous count of 0: only the floor applies.

**A stopped run** deletes nothing, puts ``reason_code`` ``growth_stopped`` and the counts in the job result (ids, codes
and counts only: the job payload guard) and raises the ``retention_growth_stopped`` ops alert (the platform alerts
e-mail). A stopped ``crm_lifecycle`` agency run is recorded as a DRY RUN row of kind :data:`STOPPED_KIND` (its
planned counts), so it is never the baseline of the next run: the next runs stop the same way until a person approves
the count, either by turning the admin dry-run switch on for one run (that DRY RUN becomes the baseline, then off
again) or by raising a setting for one run (maker-checker).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from app import platform_settings as ps

STOP_REASON = "growth_stopped"
ALERT_CHECK = "retention_growth_stopped"
# The lifecycle_run kind of a stopped crm_lifecycle agency run (crm-010 kind_chk: ^crm_[a-z0-9_]{1,40}$).
STOPPED_KIND = "crm_lifecycle_stopped"
# The crm_lifecycle counts that are deletions (a redaction destroys the payload); kept, held and auto-archived
# (an owner can restore an archived client) counts are not.
DELETION_KEYS = frozenset(
    {"submission_redacted", "llm_call_purged", "placeholder_map_purged", "membership_inbox_purged"}
)
# The prefix of the crm_lifecycle candidate counts (every item due per step, uncapped; app.lifecycle.job.due).
DUE_PREFIX = "due_"


@dataclass(frozen=True)
class GrowthRule:
    factor: int
    floor: int

    @classmethod
    def lifecycle(cls) -> GrowthRule:
        """The rule in force for ``crm_lifecycle`` (read now, never cached at import)."""
        return cls(int(ps.get(ps.RETENTION_GROWTH_FACTOR)), int(ps.get(ps.RETENTION_LIFECYCLE_GROWTH_FLOOR)))

    @classmethod
    def audit(cls) -> GrowthRule:
        """The rule in force for ``crm_audit_retention`` (read now)."""
        return cls(int(ps.get(ps.RETENTION_GROWTH_FACTOR)), int(ps.get(ps.RETENTION_AUDIT_GROWTH_FLOOR)))


@dataclass(frozen=True)
class Baseline:
    """The previous run's count and where it comes from: ``live``, ``dry_run`` or ``none`` (no recorded run)."""

    count: int
    source: str

    @classmethod
    def none(cls) -> Baseline:
        return cls(0, "none")


@dataclass(frozen=True)
class Decision:
    stop: bool
    candidates: int
    allowed: int
    baseline: Baseline
    rule: GrowthRule

    def result(self) -> dict[str, Any]:
        """The decision for a job result: control keys and counts only (app.jobs.payload_guard)."""
        out: dict[str, Any] = {
            "candidates_count": self.candidates,
            "previous_count": self.baseline.count,
            "allowed_count": self.allowed,
            "floor_count": self.rule.floor,
            "factor_count": self.rule.factor,
            "mode": f"baseline_{self.baseline.source}",
        }
        if self.stop:
            out["reason_code"] = STOP_REASON
        return out


def decide(candidates: int, baseline: Baseline, rule: GrowthRule) -> Decision:
    """Pure: the DM-7.2 rule of the CIS / Booking / TripPlanner kinds (module docstring)."""
    allowed = max(rule.factor * baseline.count, rule.floor)
    return Decision(candidates > allowed, candidates, allowed, baseline, rule)


def deletions(counts: dict[str, Any]) -> int:
    """The items a ``crm_lifecycle`` agency run deletes (or would delete) by its counts: redactions, the LLM call /
    placeholder map / inbox purge and every ``trash_<kind>_purged``. Works on the rows written before AA-1396 too."""
    return sum(
        int(v) for k, v in counts.items() if k in DELETION_KEYS or (k.startswith("trash_") and k.endswith("_purged"))
    )


def candidates(counts: dict[str, Any]) -> int:
    """The items a ``crm_lifecycle`` agency run has due (its ``due_*`` counts): the growth stop's measure."""
    return sum(int(v) for k, v in counts.items() if k.startswith(DUE_PREFIX))


def baseline_count(counts: dict[str, Any]) -> int:
    """A recorded ``crm_lifecycle`` run in the candidates measure. A row written before the uncapped count (no
    ``due_*`` key) falls back to its deletions; every run since writes the due counts, so the approved DRY RUN before a
    switch to live is always in the same measure."""
    if any(k.startswith(DUE_PREFIX) for k in counts):
        return candidates(counts)
    return deletions(counts)
