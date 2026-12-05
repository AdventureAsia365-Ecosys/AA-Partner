"""AA-1262: a member creates a trip (``POST /crm/v1/trips``, :mod:`app.intake.member_trip`).

The branches around the SQL on a scripted connection: a new client by name (phone only, no e-mail), an existing
client (archived -> unarchived), the recorded verbal consent, the lead source per source, the title, the refusals,
and the route (validation, permission, the helper reached). RLS, the CHECKs and the real rows:
tests/integration/test_aa1262_member_trip_db.py.
"""

from __future__ import annotations

import datetime as dt
import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.errors import Conflict, Invalid, NotFound
from app.intake import member_trip, trip_sources
from app.intake.member_trip import NewTrip
from app.intake.trip_sources import Source
from app.main import create_app
from app.routers import pipeline as pipeline_router
from tests.tokens import LocalPools
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import MEMBER, TENANT, FakeVault, enc, fake_tx, tenant_ctx

KNOWN = uuid.UUID("00000000-0000-4000-8000-0000000012a1")
HISTORY = uuid.UUID("00000000-0000-4000-8000-0000000012a2")
PARTY = uuid.UUID("00000000-0000-4000-8000-0000000012a3")
TODAY = dt.date(2027, 1, 10)
SOURCES = trip_sources.default()  # the seeded default (crm-095)


@pytest.fixture(autouse=True)
def _default_sources(monkeypatch: pytest.MonkeyPatch) -> None:
    """The agency's choices are the seeded default unless a test gives its own (app.intake.trip_sources has its own
    tests: tests/unit/test_aa1262_trip_sources.py)."""

    async def for_agency(conn: Any, tenant_id: Any) -> list[Source]:
        return SOURCES

    monkeypatch.setattr(member_trip.trip_sources, "for_agency", for_agency)


@pytest.fixture
def effects(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, Any]]:
    """Completeness, the workflow trigger and the age band have their own tests: recorded no-ops here."""
    calls: list[tuple[str, Any]] = []

    async def refresh(ctx: Any, vault: Any, trip_id: uuid.UUID, *, actor: str) -> None:
        calls.append(("completeness", actor))

    async def on_stage_enter(ctx: Any, trip_id: uuid.UUID, stage: str, history_id: uuid.UUID, **_: Any) -> int:
        calls.append(("workflows", (stage, history_id)))
        return 0

    async def band(ctx: Any, vault: Any, party_id: Any, traveler_id: Any, dob: Any, start: Any) -> None:
        calls.append(("band", (party_id, start)))

    monkeypatch.setattr(member_trip.completeness, "refresh", refresh)
    monkeypatch.setattr(member_trip.triggers, "on_stage_enter", on_stage_enter)
    monkeypatch.setattr(member_trip.age_bands, "recompute_party_member", band)
    return calls


def _conn(*, known: dict[str, Any] | None = None, locale: str = "en-AU") -> ScriptedConn:
    row = known or {"traveler_id": KNOWN, "profile_token_enc": None, "dob_enc": None, "archived_at": None}
    return (
        ScriptedConn()
        .on("SELECT traveler_id, profile_token_enc, dob_enc, archived_at FROM crm.traveler", row)
        .on("SELECT default_locale FROM crm.tenant", locale)
        .on("INSERT INTO crm.trip_stage_history", HISTORY)
        .on("INSERT INTO crm.trip_party", PARTY)
        .on("UPDATE crm.traveler SET archived_at = NULL", KNOWN)
        .on("SELECT 1 FROM crm.trip WHERE trip_id", True)
        .on("INSERT INTO crm.note", {"created_at": dt.datetime(2027, 1, 10, tzinfo=dt.UTC), "created_by": "member:x"})
    )


def _new(**over: Any) -> NewTrip:
    base: dict[str, Any] = {"source": "phone", "contact_consent": True, "client_name": "Mira Holt",
                            "client_phone": "+61400111222"}  # fmt: skip
    base.update(over)
    return NewTrip(**base)


@pytest.mark.asyncio
async def test_a_caller_becomes_a_client_and_a_trip_at_inquiry(
    effects: list[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    created: list[dict[str, Any]] = []

    async def create_traveler(ctx: Any, vault: Any, data: dict[str, Any]) -> dict[str, Any]:
        created.append(data)
        return {"traveler_id": str(KNOWN), "display_name": data["display_name"]}

    monkeypatch.setattr(member_trip.travellers, "create_traveler", create_traveler)
    conn = _conn()
    ctx = tenant_ctx(conn, role="assistant")
    out = await member_trip.create_trip(
        ctx, FakeVault(), _new(destinations=("nepal",), nights=9, month="2027-04", adults=2), today=TODAY
    )
    # The new client: no e-mail needed, the phone source as lead source and preferred channel (a phone was given).
    assert created == [{"display_name": "Mira Holt", "email": None, "phone": "+61400111222",
                        "preferred_channel": "phone", "lead_source": "phone"}]  # fmt: skip
    trip = conn.sql("INSERT INTO crm.trip (")[0]
    assert trip[1] == "Nepal, 9 nights" and trip[4] == dt.date(2027, 4, 1) and trip[7] == ["nepal"] and trip[8] == 2
    assert trip[13] == MEMBER and trip[14] == "phone"  # the member owns it; the lead source is the call
    assert out == {"trip_id": str(trip[0]), "traveler_id": str(KNOWN), "title": "Nepal, 9 nights"}
    # A client without a profile gets an empty one, then the party twins (lead) and the recorded consent.
    assert len(conn.sql("INSERT INTO crm.traveler_profile")) == 1
    assert conn.sql("INSERT INTO crm.trip_traveler")[0][1] == KNOWN
    assert conn.sql("INSERT INTO crm.consent") == [(KNOWN,)]
    assert "'agent_recorded'" in next(c[0] for c in conn.calls if "INSERT INTO crm.consent" in c[0])
    assert "'agent_created'" in next(c[0] for c in conn.calls if "INSERT INTO crm.trip_stage_history" in c[0])
    assert not conn.sql("INSERT INTO crm.task")  # no "reply within 2 h": the member is talking to the client
    assert not conn.sql("INSERT INTO crm.note")
    assert ("completeness", f"member:{MEMBER}") in effects
    assert ("workflows", ("inquiry", HISTORY)) in effects and ("band", (PARTY, None)) in effects
    assert [(e.action, e.object_kind, e.reason) for e in ctx.audit_events] == [("create", "trip", "new_inquiry")]


@pytest.mark.asyncio
async def test_an_existing_archived_client_is_back_with_a_note(effects: list[Any]) -> None:
    token = uuid.uuid4()
    known = {"traveler_id": KNOWN, "profile_token_enc": enc("traveler", "profile_token_enc", str(token)),
             "dob_enc": None, "archived_at": dt.datetime(2026, 1, 1, tzinfo=dt.UTC)}  # fmt: skip
    conn = _conn(known=known, locale="vi-VN")
    ctx = tenant_ctx(conn)
    start = dt.date(2027, 3, 2)
    out = await member_trip.create_trip(
        ctx,
        FakeVault(),
        _new(
            client_name=None,
            client_phone=None,
            traveler_id=KNOWN,
            source="walk_in",
            start_date=start,
            note="  wants a quiet beach ",
            title="  Family week by the sea  ",
        ),  # fmt: skip
        today=TODAY,
    )
    assert out["title"] == "Family week by the sea"
    assert conn.sql("INSERT INTO crm.trip (")[0][14] == "walk_in"
    assert conn.sql("INSERT INTO crm.trip_party")[0][1] == token  # the client's own profile, none created
    assert not conn.sql("INSERT INTO crm.traveler_profile")
    assert ("band", (PARTY, start)) in effects
    assert conn.sql("INSERT INTO crm.note")  # app.pipeline.add_note: an internal note
    kinds = [(e.action, e.object_kind, e.reason) for e in ctx.audit_events]
    assert kinds[0] == ("unarchive", "traveler", "repeat_inquiry") and kinds[-1] == ("create", "trip", "new_inquiry")


@pytest.mark.asyncio
async def test_the_title_follows_the_agency_language_and_other_is_agent_created(effects: list[Any]) -> None:
    conn = _conn(locale="vi")
    await member_trip.create_trip(
        tenant_ctx(conn),
        FakeVault(),
        _new(client_name=None, client_phone=None, traveler_id=KNOWN, source="agent_created"),
        today=TODAY,
    )
    trip = conn.sql("INSERT INTO crm.trip (")[0]
    assert trip[1] == "Chuyến đi Châu Á" and trip[14] == "agent_created"


@pytest.mark.asyncio
async def test_a_known_phone_answers_the_duplicate_and_stores_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    async def create_traveler(*_: Any) -> dict[str, Any]:
        raise Conflict("duplicate_traveler", "exists", traveler_id=str(KNOWN))

    monkeypatch.setattr(member_trip.travellers, "create_traveler", create_traveler)
    conn = _conn()
    with pytest.raises(Conflict) as err:
        await member_trip.create_trip(tenant_ctx(conn), FakeVault(), _new(source="whatsapp"), today=TODAY)
    assert err.value.extra == {"traveler_id": str(KNOWN)}
    assert not conn.sql("INSERT INTO crm.trip (")


@pytest.mark.asyncio
async def test_a_gone_client_is_not_found(effects: list[Any]) -> None:
    conn = ScriptedConn()
    with pytest.raises(NotFound):
        await member_trip.create_trip(
            tenant_ctx(conn), FakeVault(), _new(client_name=None, client_phone=None, traveler_id=KNOWN), today=TODAY
        )


@pytest.mark.parametrize(
    ("over", "code"),
    [
        ({"contact_consent": False}, "consent_required"),
        ({"source": "fax"}, "invalid_source"),
        ({"client_name": None, "client_phone": None}, "client_required"),
        ({"traveler_id": KNOWN}, "client_required"),
        ({"client_name": None, "traveler_id": KNOWN}, "client_required"),
        ({"client_name": "..."}, "invalid_client_name"),
        ({"start_date": dt.date(2027, 1, 1)}, "invalid_dates"),
        ({"month": "2026-12"}, "invalid_dates"),
        ({"start_date": dt.date(2027, 3, 9), "end_date": dt.date(2027, 3, 2)}, "invalid_dates"),
    ],
)
def test_the_rules_refuse(over: dict[str, Any], code: str) -> None:
    with pytest.raises(Invalid) as err:
        member_trip.check(_new(**over), SOURCES, today=TODAY)
    assert err.value.code == code


def test_the_rules_accept_yesterday_and_an_email_source_without_email() -> None:
    assert member_trip.check(_new(start_date=TODAY - dt.timedelta(days=1), source="email"), SOURCES, today=TODAY).code \
        == "email"  # fmt: skip
    member_trip.check(_new(month="2027-01"), SOURCES, today=TODAY)


def test_no_source_is_the_first_of_the_agency_list() -> None:
    assert member_trip.check(_new(source=None), SOURCES, today=TODAY) == SOURCES[0]
    own = [Source(code="trade_fair"), Source(code="phone", channel="phone")]
    assert member_trip.check(_new(source=None), own, today=TODAY).code == "trade_fair"
    with pytest.raises(Invalid) as err:  # a default code the agency removed from its list
        member_trip.check(_new(source="whatsapp"), own, today=TODAY)
    assert err.value.code == "invalid_source"


@pytest.mark.asyncio
async def test_an_agency_own_source_is_the_lead_source_and_its_channel(
    monkeypatch: pytest.MonkeyPatch, effects: list[Any]
) -> None:
    """An administrator gave the agency a channel of its own (crm.intake.member_trip_sources): the trip and the new
    client carry its code, and its channel needs the phone."""

    async def for_agency(conn: Any, tenant_id: Any) -> list[Source]:
        return [Source(code="zalo", channel="phone", label={"en": "Zalo"}), *SOURCES]

    created: list[dict[str, Any]] = []

    async def create_traveler(ctx: Any, vault: Any, data: dict[str, Any]) -> dict[str, Any]:
        created.append(data)
        return {"traveler_id": str(KNOWN), "display_name": "x"}

    monkeypatch.setattr(member_trip.trip_sources, "for_agency", for_agency)
    monkeypatch.setattr(member_trip.travellers, "create_traveler", create_traveler)
    conn = _conn()
    await member_trip.create_trip(tenant_ctx(conn), FakeVault(), _new(source="zalo"), today=TODAY)
    assert conn.sql("INSERT INTO crm.trip (")[0][14] == "zalo"
    assert (created[0]["lead_source"], created[0]["preferred_channel"]) == ("zalo", "phone")


@pytest.mark.asyncio
async def test_the_channel_needs_the_matching_contact(monkeypatch: pytest.MonkeyPatch, effects: list[Any]) -> None:
    seen: list[str | None] = []

    async def create_traveler(ctx: Any, vault: Any, data: dict[str, Any]) -> dict[str, Any]:
        seen.append(data["preferred_channel"])
        return {"traveler_id": str(KNOWN), "display_name": "x"}

    monkeypatch.setattr(member_trip.travellers, "create_traveler", create_traveler)
    for source, phone, email in (("email", "+61400111222", None), ("email", None, "mira@example.test"),
                                 ("walk_in", "+61400111222", None), ("whatsapp", "+61400111222", None),
                                 ("whatsapp", None, "mira@example.test")):  # fmt: skip
        await member_trip.create_trip(
            tenant_ctx(_conn()), FakeVault(), _new(source=source, client_phone=phone, client_email=email), today=TODAY
        )
    assert seen == [None, "email", None, "whatsapp", None]


# ── the route ──────────────────────────────────────────────────────────────────────────────────────────────────
@pytest.fixture(scope="module")
def pools() -> LocalPools:
    return LocalPools()


async def _pool(_request: Any) -> object:
    return object()


def _client(pools: LocalPools, monkeypatch: pytest.MonkeyPatch, role: str) -> Iterator[TestClient]:
    settings = pools.settings()
    app = create_app(settings, verifier=pools.verifier(settings), keys=object())
    monkeypatch.setattr(pipeline_router, "request_pool", _pool)
    monkeypatch.setattr(pipeline_router, "tenant_tx", fake_tx(tenant_ctx(ScriptedConn(), role=role)))
    monkeypatch.setattr(pipeline_router, "Vault", lambda keys, ctx: FakeVault())
    monkeypatch.setattr(pipeline_router, "require_keys", lambda keys: keys)
    with TestClient(app) as c:
        yield c


@pytest.fixture
def client(pools: LocalPools, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    yield from _client(pools, monkeypatch, "assistant")


def _headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}", "X-AA-Tenant-Id": str(TENANT)}


def test_the_route_reaches_the_helper_with_the_validated_body(
    client: TestClient, pools: LocalPools, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen: list[NewTrip] = []

    async def create_trip(ctx: Any, vault: Any, data: NewTrip) -> dict[str, Any]:
        seen.append(data)
        return {"trip_id": "t", "traveler_id": "c", "title": "Asia trip"}

    monkeypatch.setattr(member_trip, "create_trip", create_trip)
    body = {"contact_consent": True, "client": {"display_name": "Mira Holt", "phone": "+61400111222", "email": ""},
            "destinations": ["laos", "vietnam", "laos"], "nights": 7, "month": "2027-05", "budget_band": "not_sure",
            "child_ages": [4, 9]}  # fmt: skip
    res = client.post("/crm/v1/trips", json=body, headers=_headers(pools.partner_web()))
    assert res.status_code == 201, res.text
    data = seen[0]
    assert data.source is None  # none picked: the helper takes the first of the agency's list
    assert data.client_name == "Mira Holt" and data.client_email is None and data.client_phone == "+61400111222"
    assert data.destinations == ("laos", "vietnam") and data.child_ages == (4, 9) and data.adults == 1


@pytest.mark.parametrize(
    "body",
    [
        {"contact_consent": True, "traveler_id": str(KNOWN), "destinations": ["atlantis"]},
        {"contact_consent": True, "traveler_id": str(KNOWN), "source": "Fax!"},
        {"contact_consent": True, "traveler_id": str(KNOWN), "month": "2027-13"},
        {"contact_consent": True, "traveler_id": str(KNOWN), "adults": 0},
        {"contact_consent": True, "traveler_id": str(KNOWN), "child_ages": [18]},
        {"contact_consent": True, "traveler_id": str(KNOWN), "lead_source": "website_form"},
        {"contact_consent": True, "client": {"display_name": ""}},
    ],
)
def test_the_route_refuses_bad_shapes(client: TestClient, pools: LocalPools, body: dict[str, Any]) -> None:
    res = client.post("/crm/v1/trips", json=body, headers=_headers(pools.partner_web()))
    assert res.status_code == 422


def test_the_route_refuses_a_foreign_token(client: TestClient, pools: LocalPools) -> None:
    headers = {"Authorization": f"Bearer {pools.cis_admin()}", "X-AA-Tenant-Id": str(TENANT)}
    res = client.post("/crm/v1/trips", json={"contact_consent": True, "traveler_id": str(KNOWN)}, headers=headers)
    assert res.status_code in (401, 403)


def test_the_sources_route_lists_the_agency_choices(client: TestClient, pools: LocalPools) -> None:
    res = client.get("/crm/v1/trip-sources", headers=_headers(pools.partner_web()))
    assert res.status_code == 200, res.text
    sources = res.json()["sources"]
    assert [s["code"] for s in sources] == ["phone", "walk_in", "email", "whatsapp", "agent_created"]
    assert sources[0] == {"code": "phone", "channel": "phone", "label": None}
    assert sources[-1]["label"] == {"en": "Other", "vi": "Khác"}
