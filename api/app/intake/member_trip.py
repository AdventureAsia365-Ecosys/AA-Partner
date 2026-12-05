"""A trip a member creates from inside the CRM (AA-1262, S300 audit journey T4 "a client phoned").

Before this, a trip came only from the public inquiry form (:mod:`app.intake.process`), "Book now", the CSV import and
an AA re-quote; an agent who took a phone call had to fill the client-facing form for the caller, with the caller's
e-mail and their consent tick. ``POST /crm/v1/trips`` (:func:`create_trip`) is the member's own path:

- **Client**: an existing client of the agency (``traveler_id``; an archived one is unarchived, like a repeat
  inquiry) or a new one by name, with an optional e-mail and phone. A new client goes through
  :func:`app.travellers.service.create_traveler`, so an e-mail or phone already on file answers 409
  ``duplicate_traveler`` with that client's id (R6), exactly like "New client"; the web then offers that client.
- **Source** (how the client reached the agency): one of the agency's choices, the admin-editable setting
  ``crm.intake.member_trip_sources`` (:mod:`app.intake.trip_sources`; default ``phone``, ``walk_in``, ``email``,
  ``whatsapp`` and ``agent_created`` for "other"; none given = the first). Its code is the lead source of the trip and
  of a new client, so lead-source reports no longer file a phone call under "website form". A new client's preferred
  channel follows the source's channel when the matching contact detail was given.
- **Consent**: the member records that the client agreed to be contacted about the trip (``contact_consent``); it is
  stored as one ``crm.consent`` row (purpose ``contact``, source ``agent_recorded``: the database stamps the member as
  ``created_by`` and the time as ``at``). Without it nothing is stored (422 ``consent_required``). Marketing consent
  is not asked here: it needs the double opt-in of CRM-17 / CRM-29 either way.
- **Trip**: at Inquiry, waiting on the agency, owned by the member who created it (not a form's default owner), the
  Stage 1 fields an agent may know after a call (all optional but the party size), the title from the destinations
  and nights in the agency's language (:func:`app.intake.stage1.title_for`) unless the member typed one; the stage
  history row (reason ``agent_created``), the party twins ``trip_traveler`` / ``trip_party`` (with the age band at
  departure when the client's date of birth is known), the Stage 1 completeness, the workflows that start on a new
  inquiry, and an optional internal note (:func:`app.pipeline.add_note`). No "Reply within 2 h" task: the member is
  already talking to the client.

One ``create`` audit event on the trip (reason ``new_inquiry``), plus the client's own ``create`` event when the client
is new. The permission is the matrix's ``trip_edit`` (every role: "create / edit trips").
"""

from __future__ import annotations

import datetime as dt
import uuid
from dataclasses import dataclass
from typing import Any

from app.errors import Invalid, NotFound
from app.intake import completeness, stage1, trip_sources
from app.intake.trip_sources import CHANNEL_NEEDS, Source
from app.pipeline import add_note
from app.stages import touch
from app.tenancy import TenantContext
from app.travellers import age_bands
from app.travellers import service as travellers
from app.vault import Vault
from app.workflows import triggers

REASON = "agent_created"


TRAVELER_SQL = """
SELECT traveler_id, profile_token_enc, dob_enc, archived_at FROM crm.traveler
 WHERE traveler_id = $1 AND deleted_at IS NULL
"""
UNARCHIVE_SQL = """
UPDATE crm.traveler SET archived_at = NULL, archive_reason = NULL, archived_by = NULL
 WHERE traveler_id = $1 AND archived_at IS NOT NULL
RETURNING traveler_id
"""
LOCALE_SQL = "SELECT default_locale FROM crm.tenant WHERE tenant_id = $1"
INSERT_TRIP_SQL = """
INSERT INTO crm.trip (trip_id, title, start_date, end_date, month, date_flex_days, nights, destinations, party_adults,
                      party_child_ages, party_type, budget_band, trip_style, owner_member_id, lead_source)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
"""
INSERT_HISTORY_SQL = """
INSERT INTO crm.trip_stage_history (trip_id, from_stage, to_stage, reason_code)
VALUES ($1, NULL, 'inquiry', 'agent_created')
RETURNING history_id
"""
EMPTY_PROFILE_SQL = "INSERT INTO crm.traveler_profile (traveler_token) VALUES ($1)"
PROFILE_POINTER_SQL = "UPDATE crm.traveler SET profile_token_enc = $2 WHERE traveler_id = $1"
INSERT_PARTY_SQL = "INSERT INTO crm.trip_traveler (trip_id, traveler_id, role) VALUES ($1, $2, 'lead')"
INSERT_PARTY_F2_SQL = """
INSERT INTO crm.trip_party (trip_id, traveler_token, role) VALUES ($1, $2, 'lead') RETURNING trip_party_id
"""
INSERT_CONSENT_SQL = """
INSERT INTO crm.consent (traveler_id, purpose, value, source) VALUES ($1, 'contact', true, 'agent_recorded')
"""


@dataclass(frozen=True)
class NewTrip:
    """The validated body (the router's pydantic model checks shapes and codes; :func:`create_trip` the rules that
    need more than one field or today's date)."""

    source: str | None
    contact_consent: bool
    traveler_id: uuid.UUID | None = None
    client_name: str | None = None
    client_email: str | None = None
    client_phone: str | None = None
    title: str | None = None
    destinations: tuple[str, ...] = ()
    month: str | None = None
    start_date: dt.date | None = None
    end_date: dt.date | None = None
    date_flex_days: int = 0
    nights: int | None = None
    adults: int = 1
    child_ages: tuple[int, ...] = ()
    party_type: str | None = None
    budget_band: str | None = None
    trip_style: str | None = None
    note: str | None = None


def pick_source(data: NewTrip, sources: list[Source]) -> Source:
    """The agency's source the member picked (none = the first of its list); 422 ``invalid_source`` otherwise."""
    if data.source is None:
        return sources[0]
    found = next((s for s in sources if s.code == data.source), None)
    if found is None:
        raise Invalid("invalid_source", ", ".join(s.code for s in sources))
    return found


def check(data: NewTrip, sources: list[Source], today: dt.date | None = None) -> Source:
    """The cross-field rules: one client (existing or new), the consent, the source (one of the agency's), and dates
    that make sense (no start date or month before yesterday in UTC, the form's own rule; an end date not before the
    start). Returns the picked source."""
    source = pick_source(data, sources)
    if not data.contact_consent:
        raise Invalid("consent_required", "record that the client agreed to be contacted about this trip")
    if (data.traveler_id is None) == (data.client_name is None):
        raise Invalid("client_required", "either traveler_id or a new client's name")
    if data.client_name is not None and not stage1.has_name_token(data.client_name):
        raise Invalid("invalid_client_name", "a name with letters or digits")
    if data.traveler_id is not None and (data.client_email or data.client_phone):
        raise Invalid("client_required", "contact details belong to a new client only")
    earliest = stage1.earliest_travel_day(today)
    bad: list[str] = []
    if data.start_date is not None and data.start_date < earliest:
        bad.append("start_date")
    if data.month is not None and data.month < earliest.isoformat()[:7]:
        bad.append("month")
    if data.start_date and data.end_date and data.end_date < data.start_date:
        bad.append("end_date")
    if bad:
        raise Invalid("invalid_dates", "dates in the past or an end before the start", fields=sorted(bad))
    return source


async def create_trip(ctx: TenantContext, vault: Vault, data: NewTrip, today: dt.date | None = None) -> dict[str, Any]:
    source = check(data, await trip_sources.for_agency(ctx.conn, ctx.tenant_id), today)
    traveler_id = data.traveler_id if data.traveler_id is not None else await _new_client(ctx, vault, data, source)
    client = await ctx.conn.fetchrow(TRAVELER_SQL, traveler_id)
    if client is None:
        raise NotFound("traveler_not_found")
    if client["archived_at"] is not None and await ctx.conn.fetchval(UNARCHIVE_SQL, traveler_id):
        # AA-942 (R23): a client back with a new trip is active again (archived clients are stopped at the
        # dispatcher), one audit event like every archive change.
        ctx.audit("unarchive", "allowed", "traveler", str(traveler_id), reason="repeat_inquiry")

    locale = await ctx.conn.fetchval(LOCALE_SQL, ctx.tenant_id) or "en"
    typed = stage1.clean_text(data.title, stage1.MAX_NAME) if data.title else None
    title = typed or stage1.title_for(data.destinations, data.nights, locale)
    trip_id = uuid.uuid4()
    await ctx.conn.execute(
        INSERT_TRIP_SQL,
        trip_id,
        title,
        data.start_date,
        data.end_date,
        dt.date.fromisoformat(f"{data.month}-01") if data.month else None,
        data.date_flex_days,
        data.nights,
        list(data.destinations),
        data.adults,
        list(data.child_ages),
        data.party_type,
        data.budget_band,
        data.trip_style,
        ctx.member_id,
        source.code,
    )
    history_id = await ctx.conn.fetchval(INSERT_HISTORY_SQL, trip_id)
    token = await _profile_token(ctx, vault, traveler_id, client["profile_token_enc"])
    await ctx.conn.execute(INSERT_PARTY_SQL, trip_id, traveler_id)
    party_id = await ctx.conn.fetchval(INSERT_PARTY_F2_SQL, trip_id, token)
    if party_id is not None:
        await age_bands.recompute_party_member(ctx, vault, party_id, traveler_id, client["dob_enc"], data.start_date)
    await ctx.conn.execute(INSERT_CONSENT_SQL, traveler_id)
    if data.note and data.note.strip():
        await add_note(ctx, vault, trip_id, data.note)
    await completeness.refresh(ctx, vault, trip_id, actor=f"member:{ctx.member_id}")
    await touch(ctx, trip_id)
    if history_id is not None:  # AA-959: workflows that start on a new inquiry
        await triggers.on_stage_enter(ctx, trip_id, "inquiry", history_id)
    ctx.audit("create", "allowed", "trip", str(trip_id), reason="new_inquiry")
    return {"trip_id": str(trip_id), "traveler_id": str(traveler_id), "title": title}


async def _new_client(ctx: TenantContext, vault: Vault, data: NewTrip, source: Source) -> uuid.UUID:
    has = {"phone": data.client_phone, "email": data.client_email}
    channel = source.channel if source.channel and has.get(CHANNEL_NEEDS[source.channel]) else None
    created = await travellers.create_traveler(
        ctx,
        vault,
        {
            "display_name": data.client_name,
            "email": data.client_email,
            "phone": data.client_phone,
            "preferred_channel": channel,
            "lead_source": source.code,
        },
    )
    return uuid.UUID(created["traveler_id"])


async def _profile_token(ctx: TenantContext, vault: Vault, traveler_id: uuid.UUID, blob: bytes | None) -> uuid.UUID:
    """The client's F2 profile token; a client without a profile yet gets an empty one (the import's rule)."""
    if blob is not None:
        return uuid.UUID(await vault.decrypt("traveler", "profile_token_enc", traveler_id, blob))
    token = uuid.uuid4()
    await ctx.conn.execute(EMPTY_PROFILE_SQL, token)
    pointer = await vault.encrypt("traveler", "profile_token_enc", traveler_id, str(token))
    await ctx.conn.execute(PROFILE_POINTER_SQL, traveler_id, pointer)
    return token
