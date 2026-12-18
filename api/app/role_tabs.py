"""Which tabs each agency role sees in the agency app (AA-1433; owner meeting 17/12/2026, steps 4 and 5).

The business owner's rule: a role sees only the tabs its daily work needs, nothing else (not folded into "More"); only
the administrator sees everything and adjusts what the other roles see. In the CRM the administrator is the agency
``owner``; the agency sets the tabs of the ``agent`` (the travel advisor) and the ``assistant``.

=============  ===================================================================================================
Role           Tabs
=============  ===================================================================================================
owner          every tab, always (not configurable)
agent          the agency's choice (``crm.tenant_settings.role_tabs``, crm-107), else the standard tabs
assistant      the agency's choice, else the standard tabs
=============  ===================================================================================================

The standard tabs of the agent and the assistant (what an agency that has not chosen gets) are the platform setting
``crm.role_tabs.standard`` (:data:`app.platform_settings.ROLE_TABS_STANDARD`, seeded by crm-108; the operator changes
it on CIS Platform > Settings, approved and audited), read at each call: :func:`standard`.

Home, Settings and Help are always shown (:data:`ALWAYS`): Settings holds the member's own mailbox, calendar feed and
password pages, Help the guides. A tab the permission matrix keeps from a role can never be given to it
(:func:`allowed`): AA bookings, Commissions and Marketing are owner and agent only (:data:`CEILING`, the same rule the
web's ``lib/nav.ts`` had before), and AA prices follows the matrix and the owner's "AA prices for every member" switch
(:func:`app.aa_prices.crm_reads`, AA-1395: the assistant may have it while the switch is on, the default). The tab keys
are the web's section keys (``web/lib/nav.ts`` ``SECTIONS``; ``tests/unit/test_aa1433_role_tabs.py`` checks the two
lists stay equal).

This is a menu, not a permission: the permission matrix (:mod:`app.permissions`) stays the boundary on every route, so
a tab the owner gives never widens what a role may do, and a hidden tab's page is refused by the web
(``web/app/(crm)/layout.tsx``) only so the member is not shown work that is not theirs.
"""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from typing import Any

from app import aa_prices
from app import platform_settings as ps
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

# The roles a tab may ever be shown to (the permission matrix's answer; absent = every role). AA prices is not here:
# its ceiling depends on the agency's switch (:data:`AA_PRICES_TAB`, :func:`allowed`).
_NO_ASSISTANT = frozenset({"owner", "agent"})
CEILING: Mapping[str, frozenset[str]] = {
    "aa-bookings": _NO_ASSISTANT,
    "commissions": _NO_ASSISTANT,
    "marketing": _NO_ASSISTANT,
}
AA_PRICES_TAB = "aa-tariff"

READ_SQL = "SELECT role_tabs FROM crm.tenant_settings"
UPSERT_SQL = """
INSERT INTO crm.tenant_settings (role_tabs) VALUES ($1::jsonb)
ON CONFLICT (tenant_id) DO UPDATE SET role_tabs = EXCLUDED.role_tabs
"""


def allowed(role: str, tab: str, aa_prices_on: bool) -> bool:
    """Whether ``tab`` may be shown to ``role`` now (the matrix ceiling; for AA prices, the matrix or the agency's
    "AA prices for every member" switch ``aa_prices_on``, :func:`app.aa_prices.crm_reads`)."""
    if tab == AA_PRICES_TAB:
        return aa_prices.crm_reads(role, aa_prices_on)
    return role in CEILING.get(tab, frozenset({role}))


def _ordered(keys: set[str]) -> list[str]:
    return [t for t in TABS if t in keys]


def _roles_of(raw: Any) -> dict[str, list[str]]:
    """A ``{role: [tab keys]}`` value read tolerantly: unknown roles, unknown or fixed tabs and non-lists are dropped.
    The ceiling is not applied here (it can change with the AA prices switch): :func:`tabs_for` applies it."""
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
            out[role] = _ordered({t for t in tabs if t in CONFIGURABLE})
    return out


def stored(raw: Any) -> dict[str, list[str]]:
    """The agency's stored choice (``crm.tenant_settings.role_tabs``), read tolerantly (:func:`_roles_of`)."""
    return _roles_of(raw)


def standard() -> dict[str, list[str]]:
    """The platform's standard tabs per role (``crm.role_tabs.standard``, read at each call). A role the value does
    not list as a list of tabs falls back to the compiled default, so a malformed value never empties a menu."""
    value = _roles_of(ps.get(ps.ROLE_TABS_STANDARD))
    fallback = _roles_of(ps.definition(ps.ROLE_TABS_STANDARD).default_value)
    return {role: value.get(role, fallback.get(role, [])) for role in SET_ROLES}


def tabs_for(role: str | None, raw: Any, aa_prices_on: bool) -> list[str]:
    """The tabs ``role`` sees, in menu order: every tab for the owner, else Home / Settings / Help and the agency's
    choice (the standard tabs when the agency has not chosen for this role), within the ceiling. An unknown role sees
    only ALWAYS."""
    if role == ADMIN_ROLE:
        return list(TABS)
    if role not in SET_ROLES:
        return _ordered(set(ALWAYS))
    chosen = stored(raw).get(role)
    picked = set(standard()[role]) if chosen is None else set(chosen)
    return _ordered(ALWAYS | {t for t in picked if allowed(role, t, aa_prices_on)})


def matrix(raw: Any, aa_prices_on: bool) -> dict[str, Any]:
    """The owner's view of Settings > Team > Tabs by role: the tabs the agent and the assistant see, the standard
    tabs, the tabs a role may be given now and whether the agency changed the standard (all within the ceiling)."""
    saved = stored(raw)
    base = standard()
    return {
        "tabs": list(CONFIGURABLE),
        "always": _ordered(set(ALWAYS)),
        "roles": {
            role: {
                "tabs": [t for t in tabs_for(role, raw, aa_prices_on) if t not in ALWAYS],
                "standard": [t for t in base[role] if allowed(role, t, aa_prices_on)],
                "allowed": [t for t in CONFIGURABLE if allowed(role, t, aa_prices_on)],
                "customised": role in saved,
            }
            for role in SET_ROLES
        },
    }


def validate(choice: Mapping[str, Sequence[str] | None], aa_prices_on: bool) -> dict[str, list[str]]:
    """The owner's choice, checked: only the agent and the assistant, only configurable tabs, never one over the
    ceiling now (AA prices for the assistant only while the switch is on), no repeats. A role given ``None`` goes back
    to its standard tabs (left out of the stored object)."""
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
        over = [t for t in tabs if not allowed(role, t, aa_prices_on)]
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
