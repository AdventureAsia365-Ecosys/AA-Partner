"""The JSON shapes of the crm-097 threshold settings (AA-1341; tech lead S279: every threshold, target, window and cap
is an admin-editable setting) and the small pure helpers their readers share.

- ``crm.duty.window_choices_days`` and ``crm.staff_console.board_window_choices_days``: a list of 1 to
  :data:`MAX_CHOICES` whole numbers inside the definition's bounds. :func:`window_choices` merges the default window
  into the list (sorted, no repeats), so the page always offers the window it opens with. The choices are what the
  page offers as chips; the API still serves any window inside the route's bounds (as before this change), so a link
  with another ``days`` keeps working.
- ``crm.payments.aging_bucket_days`` (AA-1334, crm-110): 1 to :data:`MAX_AGING` whole numbers of days that go up, the
  last day of each overdue bucket on Payments.
- ``crm.reports.success_targets``: ``{target id: number}`` over the measures of ``app.reports.service.SUCCESS`` that
  have a comparator; a percentage measure is 0 to 100. A measure missing from the object has no target. The target id
  is the measure key except where ``app.reports.service.TARGET_IDS`` names another one: the whole value is served on
  the AA staff surface (crm.ops.v1 SettingValue), whose keys never name a trip, proposal, margin or commission.
  :func:`success_targets` answers by measure key.

The registry refuses a value that breaks its shape (422, :func:`app.platform_settings.service.check_value`), and a
reader that still meets one (a value approved before the check existed) serves the seeded default instead (logged).
"""

from __future__ import annotations

import logging
import uuid
from typing import Any

from app import platform_settings as ps

log = logging.getLogger(__name__)

MAX_CHOICES = 6  # technical-constant: one row of window chips on a phone
MAX_AGING = 5  # technical-constant: with "not due" and "and more", one strip of tabs


def _whole(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def choices_problem(key: str) -> Any:
    """The shape check of a window-choices key: a list of 1-6 distinct whole numbers inside the key's bounds."""

    def problem(value: Any) -> str | None:
        d = ps.definition(key)
        lo, hi = int(d.min_value or 1), int(d.max_value or 1)
        if not isinstance(value, list) or not 1 <= len(value) <= MAX_CHOICES:
            return f"a list of 1 to {MAX_CHOICES} windows in days"
        if not all(_whole(v) and lo <= v <= hi for v in value):
            return f"each window is a whole number of days from {lo} to {hi}"
        if len(set(value)) != len(value):
            return "each window appears once"
        return None

    return problem


def window_choices(raw: Any, default: int, key: str) -> list[int]:
    """The choices to offer: the stored list (or the seeded one when it breaks its shape) with ``default`` merged in."""
    if choices_problem(key)(raw) is not None:
        log.warning("crm_setting_shape_refused key=%s", key)
        raw = ps.definition(key).default_value
    return sorted({int(v) for v in raw} | {int(default)})


def aging_problem(value: Any) -> str | None:
    """AA-1334: why ``value`` is not a list of aging bucket ends; None when it is."""
    d = ps.definition(ps.AGING_BUCKET_DAYS)
    lo, hi = int(d.min_value or 1), int(d.max_value or 1)
    if not isinstance(value, list) or not 1 <= len(value) <= MAX_AGING:
        return f"a list of 1 to {MAX_AGING} numbers of days"
    if not all(_whole(v) and lo <= v <= hi for v in value):
        return f"each number is a whole number of days from {lo} to {hi}"
    if any(b <= a for a, b in zip(value, value[1:], strict=False)):
        return "the numbers go up, each one once"
    return None


def aging_days(raw: Any) -> list[int]:
    """The ends of the overdue buckets, or the seeded ones when the stored list breaks its shape."""
    if aging_problem(raw) is not None:
        log.warning("crm_setting_shape_refused key=%s", ps.AGING_BUCKET_DAYS)
        raw = ps.definition(ps.AGING_BUCKET_DAYS).default_value
    return [int(v) for v in raw]


def _measures_by_target_id() -> dict[str, str]:
    from app.reports.service import SUCCESS, target_id

    return {target_id(measure): measure for measure in SUCCESS}


def targets_problem(value: Any) -> str | None:
    """Why ``value`` is not a success-target object; None when it is."""
    from app.reports.service import SUCCESS

    if not isinstance(value, dict):
        return "an object {target id: target}"
    measures = _measures_by_target_id()
    for tid, target in value.items():
        if tid not in measures:
            return f"{tid} is not a target id of the report"
        if not isinstance(target, int | float) or isinstance(target, bool) or target < 0:
            return f"{tid}: the target is a number of at least 0"
        _, unit, comparator = SUCCESS[measures[tid]]
        if unit == "pct" and target > 100:
            return f"{tid}: a percentage target is 0 to 100"
        if comparator is None:
            return f"{tid} has no target direction (it is shown as a value only)"
    return None


def success_targets(raw: Any) -> dict[str, float]:
    """The stored targets by measure key (``app.reports.service.SUCCESS``), or the seeded ones when the stored object
    breaks its shape."""
    if targets_problem(raw) is not None:
        log.warning("crm_setting_shape_refused key=%s", ps.REPORTS_SUCCESS_TARGETS)
        raw = ps.definition(ps.REPORTS_SUCCESS_TARGETS).default_value
    measures = _measures_by_target_id()
    return {measures[k]: float(v) for k, v in raw.items()}


async def agency_int(conn: Any, key: str, tenant_id: uuid.UUID | str) -> int:
    """An int setting as one agency sees it (its own value, else the platform's), read in its context."""
    return int(await ps.tenant_get(conn, key, tenant_id))


SHAPE_CHECKS = {
    ps.DUTY_WINDOW_CHOICES: choices_problem(ps.DUTY_WINDOW_CHOICES),
    ps.STAFF_BOARD_WINDOW_CHOICES: choices_problem(ps.STAFF_BOARD_WINDOW_CHOICES),
    ps.REPORTS_SUCCESS_TARGETS: targets_problem,
    ps.AGING_BUCKET_DAYS: aging_problem,
}
