"""The links an answer may show (AA-704, design section 7): built by code from a closed list of keys.

The model may name a key, never an address. An id comes from the page the member asked on or from a look-up of their own
tasks. A key of a CRM page is offered only when the member's role shows that tab (:mod:`app.role_tabs`), a key of a
Content studio page only when the member's studio session is of this agency (the agency web says so). The studio's AA
prices need the CRM tab as well: a member without it is told to ask the owner, so no button may say otherwise.
"""

from __future__ import annotations

import uuid
from collections.abc import Collection, Iterable
from dataclasses import dataclass
from typing import Any

MAX_LINKS = 3  # technical-constant: buttons that fit under an answer


@dataclass(frozen=True)
class Page:
    path: str
    tab: str | None = None  # app.role_tabs key; None = a Content studio page
    also_tab: str | None = None  # a Content studio page offered only with this CRM tab too


PAGES: dict[str, Page] = {
    "crm.home": Page("/home", "home"),
    "crm.pipeline": Page("/pipeline", "pipeline"),
    "crm.trip": Page("/pipeline/{trip}", "pipeline"),
    "crm.clients": Page("/clients", "clients"),
    "crm.inbox": Page("/inbox", "inbox"),
    "crm.tasks": Page("/tasks", "tasks"),
    "crm.travelling": Page("/travelling", "travelling"),
    "crm.calendar": Page("/calendar", "calendar"),
    "crm.departures": Page("/departures", "departures"),
    "crm.payments": Page("/payments", "payments"),
    "crm.bookings": Page("/bookings", "bookings"),
    "crm.aa_account": Page("/aa-bookings", "aa-bookings"),
    "crm.aa_prices": Page("/aa-tariff", "aa-tariff"),
    "crm.commissions": Page("/commissions", "commissions"),
    "crm.partners": Page("/partners", "partners"),
    "crm.reports": Page("/reports", "reports"),
    "crm.marketing": Page("/marketing", "marketing"),
    "crm.suppliers": Page("/suppliers", "suppliers"),
    "crm.services": Page("/services", "services"),
    "crm.library": Page("/library", "library"),
    "crm.automations": Page("/automations", "automations"),
    "crm.settings": Page("/settings", "settings"),
    "crm.settings_ai": Page("/settings/ai", "settings"),
    "crm.help": Page("/help", "help"),
    "studio.dashboard": Page("/portal/dashboard"),
    "studio.marketplace": Page("/portal/tours"),
    "studio.my_tours": Page("/portal/tours/mine"),
    "studio.aa_prices": Page("/portal/aa-prices", also_tab="aa-tariff"),
    "studio.brand": Page("/portal/brand"),
    "studio.facts": Page("/portal/facts"),
    "studio.content": Page("/portal/content"),
    "studio.piece": Page("/portal/content?piece={piece}"),
    "studio.integrations": Page("/portal/account/integrations"),
    "studio.billing": Page("/portal/account/billing"),
    "studio.activity": Page("/portal/account/activity"),
    "studio.members": Page("/portal/account/members"),
    "studio.add_ons": Page("/portal/account/add-ons"),
}
# The page that shows what a look-up read, added when the model names none.
OF_TOOL = {
    "ai_usage": "crm.settings_ai",
    "pipeline_overview": "crm.pipeline",
    "trip_status": "crm.trip",
    "my_tasks": "crm.tasks",
    "trip_invoices": "crm.trip",
    "onboarding_progress": "crm.home",
    "studio_quota": "studio.billing",
    "studio_piece_state": "studio.piece",
    "studio_integration_status": "studio.integrations",
}


@dataclass(frozen=True)
class Allowed:
    """What this member may be shown on this question."""

    tabs: Collection[str]
    studio: bool
    trip_id: uuid.UUID | None = None
    piece_id: uuid.UUID | None = None

    def keys(self) -> list[str]:
        return [k for k in PAGES if self._ok(k)]

    def _ok(self, key: str) -> bool:
        page = PAGES[key]
        if "{trip}" in page.path and self.trip_id is None or "{piece}" in page.path and self.piece_id is None:
            return False
        if page.also_tab is not None and page.also_tab not in self.tabs:
            return False
        return self.studio if page.tab is None else page.tab in self.tabs

    def pick(self, named: Any, tools: Iterable[str] = ()) -> list[str]:
        """The keys to show: what the model named, else the pages of the look-ups that ran; off-list keys dropped."""
        wanted = [k for k in named if isinstance(k, str)] if isinstance(named, list) else []
        for keys in (wanted, [OF_TOOL[t] for t in tools if t in OF_TOOL]):
            kept = [k for k in dict.fromkeys(keys) if k in PAGES and self._ok(k)][:MAX_LINKS]
            if kept:
                return kept
        return []

    def build(self, keys: Iterable[str], task_trips: Iterable[uuid.UUID] = ()) -> list[dict[str, str]]:
        """``{key, href}`` per key, then the trips of the member's next tasks when the tasks page is one of them."""
        ids = {"trip": str(self.trip_id), "piece": str(self.piece_id)}
        built = [{"key": k, "href": PAGES[k].path.format(**ids)} for k in keys]
        if "crm.tasks" in keys and "pipeline" in self.tabs:
            built += [
                {"key": "crm.trip", "href": PAGES["crm.trip"].path.format(trip=t, piece="")}
                for t in dict.fromkeys(task_trips)
            ]
        return built
