"""Which tabs each agency role sees in the agency app (AA-1433; owner meeting 17/12/2026, steps 4 and 5).

The business owner's rule: a role sees only the tabs its daily work needs, nothing else (not folded into "More"); only
the administrator sees everything and adjusts what the other roles see. In the CRM the administrator is the agency
``owner``; the agency sets the tabs of the ``agent`` (the travel advisor) and the ``assistant``.

=============  ===================================================================================================
Role           Tabs
=============  ===================================================================================================
owner          every tab, always (not configurable)
agent          the agency's choice (``crm.tenant_settings.role_tabs``, crm-NEXT_crm), else :data:`STANDARD_TABS`
assistant      the agency's choice, else :data:`STANDARD_TABS`
=============  ===================================================================================================

Home, Settings and Help are always shown (:data:`ALWAYS`): Settings holds the member's own mailbox, calendar feed and
password pages, Help the guides. A tab the permission matrix keeps from a role (:data:`CEILING`: AA bookings, AA prices,
Commissions and Marketing are owner and agent only, the same rule the web's ``lib/nav.ts`` had before) can never be
given to it. The tab keys are the web's section keys (``web/lib/nav.ts`` ``SECTIONS``;
``tests/unit/test_aa1433_role_tabs.py`` checks the two lists stay equal).

This is a menu, not a permission: the permission matrix (:mod:`app.permissions`) stays the boundary on every route, so
a tab the owner gives never widens what a role may do, and a hidden tab's page is refused by the web
(``web/app/(crm)/layout.tsx``) only so the member is not shown work that is not theirs.
"""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from typing import Any

from app.errors import Invalid
from app.tenancy import TenantContext

# Every tab of the agency app in menu order (the web's SECTIONS keys).
TABS: tuple[str, ...] = (
    "home",
    "pipeline",
    "clients",
    "inbox",
    "tasks",
    "travelling",
    "calendar",
    "departures",
    "payments",
    "bookings",
    "aa-bookings",
    "aa-tariff",
    "commissions",
    "partners",
    "reports",
    "marketing",
    "suppliers",
    "services",
    "library",
    "automations",
    "settings",
    "help",
)
ALWAYS: frozenset[str] = frozenset({"home", "settings", "help"})
CONFIGURABLE: tuple[str, ...] = tuple(t for t in TABS if t not in ALWAYS)
ADMIN_ROLE = "owner"
SET_ROLES: tuple[str, ...] = ("agent", "assistant")

# The roles a tab may ever be shown to (the permission matrix's answer; absent = every role).
_NO_ASSISTANT = frozenset({"owner", "agent"})
CEILING: Mapping[str, frozenset[str]] = {
    "aa-bookings": _NO_ASSISTANT,
    "aa-tariff": _NO_ASSISTANT,
    "commissions": _NO_ASSISTANT,
    "marketing": _NO_ASSISTANT,
}

# The standard tabs of a role while the agency has not chosen (besides ALWAYS): the advisor's daily work (eight menu
# entries with Home and Settings, plus Help) and the assistant's (the same trips, the travellers on the road).
STANDARD_TABS: Mapping[str, tuple[str, ...]] = {
    "agent": ("pipeline", "clients", "inbox", "tasks", "calendar", "aa-tariff"),
    "assistant": ("pipeline", "clients", "inbox", "tasks", "travelling", "calendar"),
}

READ_SQL = "SELECT role_tabs FROM crm.tenant_settings"
UPSERT_SQL = """
INSERT INTO crm.tenant_settings (role_tabs) VALUES ($1::jsonb)
ON CONFLICT (tenant_id) DO UPDATE SET role_tabs = EXCLUDED.role_tabs
"""


def allowed(role: str, tab: str) -> bool:
    """Whether ``tab`` may ever be shown to ``role`` (the matrix ceiling)."""
    return role in CEILING.get(tab, frozenset({role}))


def _ordered(keys: set[str]) -> list[str]:
    return [t for t in TABS if t in keys]


def stored(raw: Any) -> dict[str, list[str]]:
    """The stored choice, read tolerantly: unknown roles, unknown tabs and tabs over the ceiling are dropped."""
    try:
        data = json.loads(raw) if isinstance(raw, str) else raw
    except ValueError:
        return {}
    if not isinstance(data, dict):
        return {}
    out: dict[str, list[str]] = {}
    for role in SET_ROLES:
        tabs = data.get(role)
        if isinstance(tabs, list):
            out[role] = _ordered({t for t in tabs if t in CONFIGURABLE and allowed(role, t)})
    return out


def tabs_for(role: str | None, raw: Any) -> list[str]:
    """The tabs ``role`` sees, in menu order: every tab for the owner, else Home / Settings / Help and the agency's
    choice (the standard tabs when the agency has not chosen for this role). An unknown role sees only ALWAYS."""
    if role == ADMIN_ROLE:
        return list(TABS)
    if role not in SET_ROLES:
        return _ordered(set(ALWAYS))
    chosen = stored(raw).get(role)
    picked = set(STANDARD_TABS[role]) if chosen is None else set(chosen)
    return _ordered(ALWAYS | {t for t in picked if allowed(role, t)})


def matrix(raw: Any) -> dict[str, Any]:
    """The owner's view of Settings > Team > Tabs by role: the tabs the agent and the assistant see, the standard
    tabs, the tabs a role may be given and whether the agency changed the standard."""
    saved = stored(raw)
    return {
        "tabs": list(CONFIGURABLE),
        "always": _ordered(set(ALWAYS)),
        "roles": {
            role: {
                "tabs": [t for t in tabs_for(role, raw) if t not in ALWAYS],
                "standard": list(STANDARD_TABS[role]),
                "allowed": [t for t in CONFIGURABLE if allowed(role, t)],
                "customised": role in saved,
            }
            for role in SET_ROLES
        },
    }


def validate(choice: Mapping[str, Sequence[str] | None]) -> dict[str, list[str]]:
    """The owner's choice, checked: only the agent and the assistant, only configurable tabs, never one over the
    matrix ceiling, no repeats. A role given ``None`` goes back to its standard tabs (left out of the stored object)."""
    out: dict[str, list[str]] = {}
    for role, tabs in choice.items():
        if role not in SET_ROLES:
            raise Invalid("role_tabs_role", f"tabs are set for {', '.join(SET_ROLES)} only")
        if tabs is None:
            continue
        if len(set(tabs)) != len(tabs):
            raise Invalid("role_tabs_repeat", "a tab is listed twice")
        unknown = [t for t in tabs if t not in CONFIGURABLE]
        if unknown:
            raise Invalid("role_tabs_unknown", f"unknown or fixed tab: {unknown[0]}")
        over = [t for t in tabs if not allowed(role, t)]
        if over:
            raise Invalid("role_tabs_forbidden", f"the {role} role may not have the {over[0]} tab")
        out[role] = _ordered(set(tabs))
    return out


async def read(ctx: TenantContext) -> Any:
    """The agency's stored choice (raw), read in the caller's agency context (RLS). No row or NULL = standard."""
    return await ctx.conn.fetchval(READ_SQL)


async def save(ctx: TenantContext, choice: dict[str, list[str]]) -> None:
    """Store the checked choice; an empty object (every role back to standard) is stored as NULL."""
    await ctx.conn.execute(UPSERT_SQL, json.dumps(choice, sort_keys=True) if choice else None)
