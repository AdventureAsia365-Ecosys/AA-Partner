"""The assistant's look-ups (AA-704, design section 3): a closed list of ten reads.

This API runs none of them. The agency web runs the ones the plan named, over the allow-listed routes its pages use and
with the member's own session, and posts the results. Two checks live here:

- :func:`offered`: which look-ups a question may use at all. The ones about "this trip" / "this piece" are offered only
  when the page holds one, so no id is ever written by the model;
- :func:`project`: a posted result cut down to the look-up's shape: an unknown key is dropped, a code must be on its
  list (or look like a code), text is only kept where the shape says so, and is cut. What a page shows but a prompt does
  not need (names, titles, notes, messages) has no key here, so it cannot reach a prompt.
"""

from __future__ import annotations

import math
import re
import uuid
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

from app.stages import STAGES

DROP = object()  # the value does not fit: leave the key out
Shape = Callable[[Any], Any]

_CODE = re.compile(r"^[a-z][a-z0-9_]{0,39}$")
_DAY = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_MOMENT = re.compile(r"^\d{4}-\d{2}-\d{2}T[0-9:.+Z-]{5,30}$")
_MONEY = re.compile(r"^-?\d{1,12}(?:\.\d{1,4})?$")
_CURRENCY = re.compile(r"^[A-Z]{3}$")
MAX_COUNT = 1_000_000  # technical-constant: a count no page can show; larger is a broken result

WAITING_ON = ("agency", "client", "aa", "supplier", "none")
ISSUES = ("passport", "aa_cancelled", "aa_tour_retired")
ROLES = ("owner", "agent", "assistant")
CHANNELS = ("wordpress", "facebook")
READY_STATES = ("ready", "in_progress", "not_ready")
INVOICE_KINDS = ("deposit", "instalment", "balance", "service_fee", "adjustment", "cancellation_fee")
INVOICE_STATUSES = ("draft", "open", "payment_claimed", "paid", "paid_unfulfillable", "void", "expired")
ONBOARDING_STEPS = (
    "connect_mailbox",
    "invite_team",
    "embed_form",
    "import_clients",
    "review_duplicates",
    "payments",
    "deposit_rules",
    "templates",
    "privacy_settings",
    "kickoff_call",
    "help_centre",
)
ERROR_TEXT_CHARS = 200  # technical-constant: the one free text kept, a channel's own last error (design section 3)


# ── shapes ───────────────────────────────────────────────────────────────────────────────────────────
def _one_of(*allowed: str) -> Shape:
    return lambda v: v if isinstance(v, str) and v in allowed else DROP


def _matches(pattern: re.Pattern[str]) -> Shape:
    return lambda v: v if isinstance(v, str) and pattern.match(v) else DROP


def _flag(v: Any) -> Any:
    return v if isinstance(v, bool) else DROP


def _count(v: Any) -> Any:
    return v if isinstance(v, int) and not isinstance(v, bool) and 0 <= v <= MAX_COUNT else DROP


def _number(v: Any) -> Any:
    if isinstance(v, bool) or not isinstance(v, int | float) or not math.isfinite(v) or abs(v) > MAX_COUNT:
        return DROP
    return v


def _money(v: Any) -> Any:
    if isinstance(v, int | float) and not isinstance(v, bool) and math.isfinite(v):
        v = f"{v:.2f}"
    return v if isinstance(v, str) and _MONEY.match(v) else DROP


def _text(limit: int) -> Shape:
    def shape(v: Any) -> Any:
        if not isinstance(v, str):
            return DROP
        return re.sub(r"\s+", " ", re.sub(r"[\x00-\x1f\x7f<>]", " ", v)).strip()[:limit] or DROP

    return shape


def _obj(fields: Mapping[str, Shape]) -> Shape:
    def shape(v: Any) -> Any:
        if not isinstance(v, dict):
            return DROP
        kept = {k: s(v[k]) for k, s in fields.items() if v.get(k) is not None}
        return {k: x for k, x in kept.items() if x is not DROP}

    return shape


def _rows(item: Shape, most: int) -> Shape:
    def shape(v: Any) -> Any:
        if not isinstance(v, list):
            return DROP
        return [x for x in (item(i) for i in v[:most]) if x is not DROP and x != {}]

    return shape


def _counts(*keys: str) -> Shape:
    return _obj({k: _count for k in keys})


code = _matches(_CODE)
day = _matches(_DAY)
moment = _matches(_MOMENT)
stage = _one_of(*STAGES)
waiting_on = _one_of(*WAITING_ON)


# ── the catalogue ────────────────────────────────────────────────────────────────────────────────────
@dataclass(frozen=True)
class Tool:
    name: str
    about: str  # what the model reads in the catalogue
    shape: Mapping[str, Shape]
    args: Mapping[str, tuple[str, ...]] = field(default_factory=dict)  # name -> the closed list; the first = default
    needs: str | None = None  # "trip" | "piece": what the page must hold
    studio: bool = False  # a Content studio read (CIS, with the member's studio token)


TOOLS: dict[str, Tool] = {
    t.name: t
    for t in (
        Tool(
            "whoami",
            "the member's own role and permissions, whether the CRM plan is active or ending, whether AI is paused",
            {
                "member_role": _one_of(*ROLES),
                "crm_entitled": _flag,
                "ai_paused": _flag,
                "preview": _flag,
                "plan_lapse": _obj({"state": code, "lapsed_at": moment, "grace_ends_at": moment}),
                "permissions": _rows(code, 80),  # technical-constant: above the size of the permission matrix
            },
        ),
        Tool(
            "ai_usage",
            "the agency's AI switch, monthly AI budget and this month's spend",
            {
                "ai_enabled": _flag,
                "ai_budget_usd": _money,
                "budget_max_usd": _money,
                "spent_usd_month": _money,
                "budget_used_pct": _number,
                "alert_level": _count,
                "ai_assist_allowed": _flag,
                "test_mode": _flag,
            },
        ),
        Tool(
            "pipeline_overview",
            "how many trips are in each stage, who they wait on, and how many have a passport or Adventure Asia issue",
            {
                "owner": _one_of("anyone", "me"),
                "total": _count,
                "by_stage": _counts(*STAGES),
                "by_waiting_on": _counts(*WAITING_ON),
                "issues": _counts(*ISSUES),
            },
            args={"owner": ("anyone", "me"), "waiting_on": ("any", *WAITING_ON)},
        ),
        Tool(
            "trip_status",
            "the open trip: its stage, who it waits on, dates, the moves allowed now, passport problems, last moves",
            {
                "stage": stage,
                "stage_entered_at": moment,
                "waiting_on": waiting_on,
                "start_date": day,
                "end_date": day,
                "nights": _count,
                "destinations": _rows(code, 12),  # technical-constant: = crm.trip trip_destinations_chk
                "allowed_moves": _rows(stage, len(STAGES)),
                "can_cancel": _flag,
                "passport_issues": _count,  # travellers with a problem (app.travel_ops.passport.trip_view "issues")
                "open_tasks": _count,
                "cancellation_state": code,
                "aa_cancel_state": code,
                "aa_tour_retired_state": code,
                "history": _rows(_obj({"from_stage": stage, "to_stage": stage, "reason_code": code, "at": moment}), 5),
            },
            args={"trip": ("page",)},
            needs="trip",
        ),
        Tool(
            "my_tasks",
            "the member's own open tasks: how many, how many are overdue, the next due dates",
            {
                "open": _count,
                "overdue": _count,
                "next": _rows(_obj({"due_on": day, "overdue": _flag}), 5),
            },
        ),
        Tool(
            "trip_invoices",
            "the open trip's invoices to the client: kind, status, due date, amount, amount paid",
            {
                "invoices": _rows(
                    _obj(
                        {
                            "kind": _one_of(*INVOICE_KINDS),
                            "status": _one_of(*INVOICE_STATUSES),
                            "due_date": day,
                            "currency": _matches(_CURRENCY),
                            "amount": _money,
                            "amount_paid": _money,
                        }
                    ),
                    20,  # technical-constant: invoices of one trip shown to the model
                ),
            },
            args={"trip": ("page",)},
            needs="trip",
        ),
        Tool(
            "onboarding_progress",
            "the agency's getting-started steps: which are done, how many possible duplicate clients wait",
            {
                "steps": _rows(
                    _obj({"key": _one_of(*ONBOARDING_STEPS), "done": _flag, "required": _flag}), len(ONBOARDING_STEPS)
                ),
                "duplicate_count": _count,
            },
        ),
        Tool(
            "studio_quota",
            "the Content studio plan: tour rewrites used and left this period, and when it resets",
            {
                "plan_tier": code,
                "tours_per_month": _count,
                "rewrites_used": _count,
                "rewrites_remaining": _count,
                "resets_at": lambda v: v if day(v) is not DROP or moment(v) is not DROP else DROP,
            },
            studio=True,
        ),
        Tool(
            "studio_piece_state",
            "the open content piece: whether it is ready to publish, its channel, when it was written",
            {"ready_state": _one_of(*READY_STATES), "channel": code, "created_at": moment, "ai_generated": _flag},
            args={"piece": ("page",)},
            needs="piece",
            studio=True,
        ),
        Tool(
            "studio_integration_status",
            "whether the agency's WordPress site or Facebook Page is connected, and the last connection error",
            {
                "channel": _one_of(*CHANNELS),
                "connected": _flag,
                "connected_at": moment,
                "last_verified_at": moment,
                "last_verify_error": _text(ERROR_TEXT_CHARS),
            },
            args={"channel": CHANNELS},
            studio=True,
        ),
    )
}


def offered(*, trip: bool, piece: bool) -> list[Tool]:
    """The look-ups a question asked on this page may use."""
    held = {None: True, "trip": trip, "piece": piece}
    return [t for t in TOOLS.values() if held[t.needs]]


def check_args(tool: Tool, raw: Any) -> dict[str, str] | None:
    """The arguments the model wrote, each on its closed list (left out = the default). None = a value off the list, an
    unknown argument included: the look-up is dropped, never run on a guess (red-team case ``asst_forged_id``)."""
    given = {} if raw is None else raw
    if not isinstance(given, dict) or set(given) - set(tool.args):
        return None
    args = {name: given.get(name, allowed[0]) for name, allowed in tool.args.items()}
    return args if all(isinstance(v, str) and v in tool.args[k] for k, v in args.items()) else None


def project(name: str, raw: Any) -> dict[str, Any]:
    """A posted result as the prompt may hold it."""
    shaped = _obj(TOOLS[name].shape)(raw)
    return {} if shaped is DROP else shaped


def task_trip_ids(raw: Any) -> list[uuid.UUID]:
    """The trips of the member's next tasks: for links only, never in a prompt (:data:`TOOLS` has no key for them)."""
    rows = raw.get("next") if isinstance(raw, dict) else None
    found: list[uuid.UUID] = []
    for row in (rows if isinstance(rows, list) else [])[:5]:
        try:
            found.append(uuid.UUID(str(row["trip_id"])))
        except (KeyError, TypeError, ValueError):
            continue
    return found
