"""The JSON shapes of the crm-101 threshold settings (AA-1341; tech lead S279: every threshold, target, window and cap
is an admin-editable setting) and the small pure helpers their readers share.

- ``crm.duty.window_choices_days`` and ``crm.staff_console.board_window_choices_days``: a list of 1 to
  :data:`MAX_CHOICES` whole numbers inside the definition's bounds. :func:`window_choices` merges the default window
  into the list (sorted, no repeats), so the page always offers the window it opens with.
- ``crm.reports.success_targets``: ``{measure: number}`` over the measures of ``app.reports.service.SUCCESS``; a
  percentage measure is 0 to 100. A measure missing from the object has no target.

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


def pick_window(requested: int | None, choices: list[int], default: int) -> int:
    """The window to show: the requested one when it is a choice, else the default."""
    return requested if requested is not None and requested in choices else default


def targets_problem(value: Any) -> str | None:
    """Why ``value`` is not a success-target object; None when it is."""
    from app.reports.service import SUCCESS

    if not isinstance(value, dict):
        return "an object {measure: target}"
    for measure, target in value.items():
        if measure not in SUCCESS:
            return f"{measure} is not a measure of the report"
        if not isinstance(target, int | float) or isinstance(target, bool) or target < 0:
            return f"{measure}: the target is a number of at least 0"
        _, unit, comparator = SUCCESS[measure]
        if unit == "pct" and target > 100:
            return f"{measure}: a percentage target is 0 to 100"
        if comparator is None:
            return f"{measure} has no target direction (it is shown as a value only)"
    return None


def success_targets(raw: Any) -> dict[str, float]:
    """The stored targets, or the seeded ones when the stored object breaks its shape."""
    if targets_problem(raw) is not None:
        log.warning("crm_setting_shape_refused key=%s", ps.REPORTS_SUCCESS_TARGETS)
        raw = ps.definition(ps.REPORTS_SUCCESS_TARGETS).default_value
    return {k: float(v) for k, v in raw.items()}


async def agency_int(conn: Any, key: str, tenant_id: uuid.UUID | str) -> int:
    """An int setting as one agency sees it (its own value, else the platform's), read in its context."""
    return int(await ps.tenant_get(conn, key, tenant_id))


SHAPE_CHECKS = {
    ps.DUTY_WINDOW_CHOICES: choices_problem(ps.DUTY_WINDOW_CHOICES),
    ps.STAFF_BOARD_WINDOW_CHOICES: choices_problem(ps.STAFF_BOARD_WINDOW_CHOICES),
    ps.REPORTS_SUCCESS_TARGETS: targets_problem,
}
