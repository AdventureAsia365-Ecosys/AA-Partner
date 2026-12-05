"""How a client reached the agency: the options of the "New trip" drawer (AA-1262 fix pass; tech lead S279: a business
option list is an admin-editable setting, never a code literal).

The list is the setting ``crm.intake.member_trip_sources`` (crm-095, ``platform+tenant``: CIS Platform > Settings, CRM
tab, for every agency or for one agency, approved and audited by the registry). Its seeded default is the five codes
the slice shipped with: phone, walk-in, e-mail, WhatsApp and "other" (the existing ``agent_created``). One entry::

    {"code": "zalo", "channel": "phone", "label": {"en": "Zalo", "vi": "Zalo"}}

- ``code``: the lead source written on the trip and on a new client (``crm.trip.lead_source`` /
  ``crm.traveler.lead_source``: the database's bare code ``^[a-z][a-z0-9_]{0,39}$``), so the lead-source report counts
  the agency's own channels. A code another path writes (the inquiry form, the import, "Book now", ...) is refused: a
  phone call must never be counted as a website form.
- ``channel`` (optional): the preferred channel a NEW client gets when the matching contact detail was typed
  (``phone`` / ``whatsapp`` need the phone, ``email`` the e-mail).
- ``label`` (optional): ``{en, vi}``; required for a code the web has no label for (one outside
  :data:`app.lead_sources.LEAD_SOURCES`). The web shows the stored label first, then its own lead-source label.

The order is the drawer's order; the first entry is the default when the member picks none. :func:`problem` is the
shape rule: the registry refuses a value that breaks it (422, :func:`app.platform_settings.service.check_value`) and
:func:`for_agency` serves the seeded default should a stored value still break it (logged).
"""

from __future__ import annotations

import logging
import re
import uuid
from dataclasses import dataclass
from typing import Any

from app import platform_settings as ps
from app.lead_sources import LEAD_SOURCES

log = logging.getLogger(__name__)

CODE = re.compile(r"^[a-z][a-z0-9_]{0,39}$")  # the crm-003 / crm-005 *_lead_source_chk shape
# The preferred channels a source may give a new client, and the contact detail each one needs.
CHANNEL_NEEDS = {"phone": "phone", "whatsapp": "phone", "email": "email"}
# The codes other intake paths write (app.lead_sources): a member's trip never takes one; the report keeps them apart.
RESERVED = frozenset({"companion", "import", "sales_partner", "synthetic_seed", "tripplanner", "web_booking",
                      "website_form"})  # fmt: skip
LANGS = ("en", "vi")
MAX_ENTRIES = 20  # technical-constant: bounds the stored JSON and keeps the drawer's choice one row of chips
MAX_LABEL = 40  # technical-constant: one chip's text; longer labels wrap the drawer


@dataclass(frozen=True)
class Source:
    code: str
    channel: str | None = None
    label: dict[str, str] | None = None

    def out(self) -> dict[str, Any]:
        return {"code": self.code, "channel": self.channel, "label": self.label}


def _label_problem(label: Any, code: str) -> str | None:
    if label is None:
        return None if code in LEAD_SOURCES else f"{code}: a label {{en, vi}} is required for a new code"
    if not isinstance(label, dict) or not label or set(label) - set(LANGS):
        return f"{code}: label must be an object with en and / or vi"
    for lang, text in label.items():
        if not isinstance(text, str) or not text.strip() or len(text) > MAX_LABEL or not text.isprintable():
            return f"{code}: label.{lang} must be 1-{MAX_LABEL} printable characters"
    if code not in LEAD_SOURCES and not label.get("en"):
        return f"{code}: label.en is required for a new code"
    return None


def problem(value: Any) -> str | None:
    """Why ``value`` is not a source list; None when it is."""
    if not isinstance(value, list) or not 1 <= len(value) <= MAX_ENTRIES:
        return f"a list of 1-{MAX_ENTRIES} sources"
    seen: set[str] = set()
    for entry in value:
        if not isinstance(entry, dict) or set(entry) - {"code", "channel", "label"}:
            return "each source is an object with code, and optionally channel and label"
        code = entry.get("code")
        if not isinstance(code, str) or not CODE.match(code):
            return f"code {code!r}: lowercase letters, digits and _ (starting with a letter, at most 40)"
        if code in RESERVED:
            return f"code {code}: another intake path writes it"
        if code in seen:
            return f"code {code}: listed twice"
        seen.add(code)
        channel = entry.get("channel")
        if channel is not None and channel not in CHANNEL_NEEDS:
            return f"{code}: channel must be one of {', '.join(CHANNEL_NEEDS)}"
        found = _label_problem(entry.get("label"), code)
        if found:
            return found
    return None


def parse(value: Any) -> list[Source]:
    """A valid value (:func:`problem` is None) as sources, in order."""
    return [Source(code=e["code"], channel=e.get("channel"), label=e.get("label")) for e in value]


def default() -> list[Source]:
    """The seeded default (crm-095, the compiled defaults)."""
    return parse(ps.definition(ps.MEMBER_TRIP_SOURCES).default_value)


async def for_agency(conn: Any, tenant_id: uuid.UUID | str) -> list[Source]:
    """The agency's list (its own value, else the platform value, else the seeded default), read through ``conn``
    inside the agency's context."""
    value = await ps.tenant_get(conn, ps.MEMBER_TRIP_SOURCES, tenant_id)
    found = problem(value)
    if found:
        log.error("member_trip_sources_refused tenant_id=%s problem=%s", tenant_id, found)
        return default()
    return parse(value)
