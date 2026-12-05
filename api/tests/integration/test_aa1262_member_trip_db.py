"""AA-1262 on PostgreSQL with the RDS role shape, as crm_app, with real field encryption: a member creates a trip.

- An assistant takes a call: a new client with a phone and no e-mail, a trip at Inquiry owned by the assistant, lead
  source ``phone`` on both, the stage history reason ``agent_created``, the party twins, the verbal consent recorded
  in the member's name (``agent_recorded``), the board shows the trip, one ``create`` event on the trip.
- A known phone answers 409 ``duplicate_traveler`` with that client, and nothing is stored.
- An existing (archived) client gets a second trip: unarchived, an internal note, the client's own profile token.
- Another agency's client is not found (RLS).
- Fix pass (crm-095): an administrator gives one agency its own source list through the settings registry
  (``crm.intake.member_trip_sources``): that agency's trip takes its code, a code it removed is refused, a broken list
  is refused by the registry, and another agency keeps the seeded default.

Invented names only.
"""

from __future__ import annotations

import datetime as dt
import uuid

import asyncpg
import pytest

from app import platform_settings as ps
from app.errors import Conflict, Invalid, NotFound, ServiceError
from app.intake import member_trip, trip_sources
from app.intake.member_trip import NewTrip
from app.pipeline import BoardFilter, board
from app.platform_settings import service as registry
from app.tenancy import tenant_tx
from app.travellers import service
from app.vault import Vault
from tests.integration.test_crm005_intake import _agency, _keys, _owner_fetch

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]


async def test_an_assistant_puts_a_phone_inquiry_in_the_pipeline(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection
) -> None:
    keys = _keys()
    tenant_id, [(owner, _), (assistant, assistant_id)] = await _agency(app_pool, "owner", "assistant")
    async with tenant_tx(app_pool, assistant, tenant_id) as ctx:
        out = await member_trip.create_trip(
            ctx,
            Vault(keys, ctx),
            NewTrip(
                source="phone",
                contact_consent=True,
                client_name="Odile Brandt",
                client_phone="+61400111222",
                destinations=("nepal", "bhutan"),
                nights=12,
                adults=2,
            ),  # fmt: skip
        )
    trip_id, traveler_id = uuid.UUID(out["trip_id"]), uuid.UUID(out["traveler_id"])
    assert out["title"] == "Nepal + Bhutan, 12 nights"

    [trip] = await _owner_fetch(
        admin, tenant_id,
        "SELECT stage, waiting_on, owner_member_id, lead_source, destinations, nights, party_adults, intake_form_id, "
        "created_by FROM crm.trip WHERE trip_id = $1", trip_id,
    )  # fmt: skip
    assert trip["stage"] == "inquiry" and trip["waiting_on"] == "agency" and trip["intake_form_id"] is None
    assert trip["owner_member_id"] == assistant_id and trip["lead_source"] == "phone"
    assert trip["destinations"] == ["nepal", "bhutan"] and trip["nights"] == 12 and trip["party_adults"] == 2
    assert trip["created_by"] == f"member:{assistant_id}"
    [client] = await _owner_fetch(
        admin, tenant_id,
        "SELECT lead_source, preferred_channel, email_enc IS NULL AS no_email, owner_member_id FROM crm.traveler "
        "WHERE traveler_id = $1", traveler_id,
    )  # fmt: skip
    assert client["lead_source"] == "phone" and client["preferred_channel"] == "phone" and client["no_email"]
    assert client["owner_member_id"] == assistant_id
    [history] = await _owner_fetch(admin, tenant_id, "SELECT to_stage, reason_code FROM crm.trip_stage_history "
                                   "WHERE trip_id = $1", trip_id)  # fmt: skip
    assert (history["to_stage"], history["reason_code"]) == ("inquiry", "agent_created")
    party = await _owner_fetch(admin, tenant_id, "SELECT role FROM crm.trip_party WHERE trip_id = $1", trip_id)
    assert [p["role"] for p in party] == ["lead"]
    [consent] = await _owner_fetch(
        admin, tenant_id, "SELECT purpose, value, source, created_by FROM crm.consent WHERE traveler_id = $1",
        traveler_id,
    )  # fmt: skip
    assert (consent["purpose"], consent["value"], consent["source"]) == ("contact", True, "agent_recorded")
    assert consent["created_by"] == f"member:{assistant_id}"
    assert not await _owner_fetch(admin, tenant_id, "SELECT 1 AS ok FROM crm.task WHERE trip_id = $1", trip_id)
    events = await _owner_fetch(
        admin, tenant_id, "SELECT action, object_kind, reason FROM crm.audit_event WHERE object_id = $1",
        str(trip_id),
    )  # fmt: skip
    assert [(e["action"], e["object_kind"], e["reason"]) for e in events] == [("create", "trip", "new_inquiry")]

    async with tenant_tx(app_pool, owner, tenant_id) as ctx:
        listed = await board(ctx, Vault(keys, ctx), BoardFilter())
    assert listed["total"] == 1

    # The same phone again: the existing client is named, nothing new is stored.
    with pytest.raises(Conflict) as err:
        async with tenant_tx(app_pool, owner, tenant_id) as ctx:
            await member_trip.create_trip(
                ctx, Vault(keys, ctx),
                NewTrip(source="whatsapp", contact_consent=True, client_name="O. Brandt", client_phone="+61400111222"),
            )  # fmt: skip
    assert err.value.extra == {"traveler_id": str(traveler_id)}
    assert len(await _owner_fetch(admin, tenant_id, "SELECT 1 AS ok FROM crm.trip")) == 1


async def test_an_archived_client_gets_a_second_trip_and_another_agency_cannot(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection
) -> None:
    keys = _keys()
    tenant_id, [(owner, _)] = await _agency(app_pool)
    other_tenant, [(other, _)] = await _agency(app_pool)
    async with tenant_tx(app_pool, owner, tenant_id) as ctx:
        made = await service.create_traveler(ctx, Vault(keys, ctx), {"display_name": "Petra Lind"})
        traveler_id = uuid.UUID(made["traveler_id"])
        await ctx.conn.execute(
            "UPDATE crm.traveler SET archived_at = now(), archive_reason = 'agent', archived_by = 'member:x' "
            "WHERE traveler_id = $1", traveler_id,
        )  # fmt: skip
    start = dt.date.today() + dt.timedelta(days=90)
    async with tenant_tx(app_pool, owner, tenant_id) as ctx:
        out = await member_trip.create_trip(
            ctx, Vault(keys, ctx),
            NewTrip(source="walk_in", contact_consent=True, traveler_id=traveler_id, start_date=start,
                    note="Wants a slow river week"),
        )  # fmt: skip
    [row] = await _owner_fetch(admin, tenant_id, "SELECT archived_at FROM crm.traveler WHERE traveler_id = $1",
                               traveler_id)  # fmt: skip
    assert row["archived_at"] is None
    notes = await _owner_fetch(admin, tenant_id, "SELECT kind FROM crm.note WHERE trip_id = $1",
                               uuid.UUID(out["trip_id"]))  # fmt: skip
    assert [n["kind"] for n in notes] == ["internal"]
    [trip] = await _owner_fetch(admin, tenant_id, "SELECT lead_source, start_date FROM crm.trip WHERE trip_id = $1",
                                uuid.UUID(out["trip_id"]))  # fmt: skip
    assert (trip["lead_source"], trip["start_date"]) == ("walk_in", start)

    with pytest.raises(NotFound):
        async with tenant_tx(app_pool, other, other_tenant) as ctx:
            await member_trip.create_trip(
                ctx, Vault(keys, ctx), NewTrip(source="phone", contact_consent=True, traveler_id=traveler_id)
            )
    assert not await _owner_fetch(admin, other_tenant, "SELECT 1 AS ok FROM crm.trip")


async def test_an_agency_own_source_list_from_the_settings_registry(
    app_pool: asyncpg.Pool, admin: asyncpg.Connection
) -> None:
    keys = _keys()
    tenant_id, [(owner, _)] = await _agency(app_pool, "owner")
    other_tenant, [(other, _)] = await _agency(app_pool, "owner")
    own = [
        {"code": "trade_fair", "label": {"en": "Trade fair", "vi": "Hội chợ"}},
        {"code": "phone", "channel": "phone"},
    ]
    reason = "zz an agency source list written by the integration test"
    sub = "00000000-0000-4000-8000-0000000012c1"
    ps.invalidate()
    with pytest.raises(ServiceError) as err:  # the registry refuses a list that breaks the shape
        await registry.propose(app_pool, ps.MEMBER_TRIP_SOURCES, value=[{"code": "website_form"}], reason=reason,
                               staff_sub=sub, base_version=0, tenant_id=tenant_id, apply=True)  # fmt: skip
    assert err.value.code == "out_of_bounds"
    await registry.propose(app_pool, ps.MEMBER_TRIP_SOURCES, value=own, reason=reason, staff_sub=sub, base_version=0,
                           tenant_id=tenant_id, apply=True)  # fmt: skip
    ps.invalidate()
    async with tenant_tx(app_pool, owner, tenant_id) as ctx:
        assert [s.code for s in await trip_sources.for_agency(ctx.conn, tenant_id)] == ["trade_fair", "phone"]
        out = await member_trip.create_trip(
            ctx, Vault(keys, ctx), NewTrip(source=None, contact_consent=True, client_name="Ines Varga")
        )
    [trip] = await _owner_fetch(admin, tenant_id, "SELECT lead_source FROM crm.trip WHERE trip_id = $1",
                                uuid.UUID(out["trip_id"]))  # fmt: skip
    assert trip["lead_source"] == "trade_fair"  # none picked: the agency's first
    with pytest.raises(Invalid) as refused:
        async with tenant_tx(app_pool, owner, tenant_id) as ctx:
            await member_trip.create_trip(
                ctx, Vault(keys, ctx), NewTrip(source="whatsapp", contact_consent=True, client_name="Ines Varga")
            )
    assert refused.value.code == "invalid_source"
    async with tenant_tx(app_pool, other, other_tenant) as ctx:  # another agency: the seeded default
        assert await trip_sources.for_agency(ctx.conn, other_tenant) == trip_sources.default()
    ps.invalidate()
