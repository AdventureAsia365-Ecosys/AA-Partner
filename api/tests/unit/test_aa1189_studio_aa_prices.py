"""AA-1189 D1: the agency's own AA prices in the Content studio (app.routers.studio_aa_prices), for every agency AA has
activated for B2B, with or without the CRM add-on. The caller's partner-pool token reaches the API with the studio's
tenant; CIS ``tenant.membership.v1`` says which active studio membership it holds there (app.cis.studio_member);
Booking answers for that tenant only (through the bounded TariffReader, faked here).

The database is a scripted connection: it says whether the CRM holds an agency with the tenant's id and records the
audit insert. Invented names only; no traveller field.
"""

from __future__ import annotations

import datetime as dt
import json
import uuid
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.booking import contract
from app.booking import tariff as aa_tariff
from app.booking.client import BookingRefusal, BookingUnavailable
from app.catalog import currencies
from app.cis.http import HttpError, HttpResponse
from app.cis.studio_audit import STUDIO_MEMBER_ACTOR_PREFIX, StudioMemberContext
from app.main import create_app
from app.margin import MARGIN_KEY
from app.tenancy import TENANT_SQL
from tests.aa_fakes import tariff_body
from tests.tokens import PARTNER_ISSUER, SUB, LocalPools
from tests.unit.fakes import ScriptedConn
from tests.unit.test_aa1139_tripplanner_module import FakeTokens
from tests.unit.test_tenancy import FakeDatabase

AGENCY_A = uuid.UUID("00000000-0000-4000-8000-0000001189a1")
AGENCY_B = uuid.UUID("00000000-0000-4000-8000-0000001189b2")
MEMBERSHIP = uuid.UUID("00000000-0000-4000-8000-0000001189c1")
AUDIT = "INSERT INTO crm.audit_event"


@pytest.fixture(autouse=True)
def _usd_only(monkeypatch: pytest.MonkeyPatch) -> None:
    """AA-1191: the platform enables USD only (the default)."""

    async def _usd(state: object) -> tuple[str, ...]:
        return ("USD",)

    monkeypatch.setattr(currencies, "enabled", _usd)


class Cis:
    """The CRM's CIS client config with a scripted membership answer."""

    def __init__(self, *responses: HttpResponse | Exception) -> None:
        self.base_url = "https://cis.example.invalid"
        self.tokens = FakeTokens(False)
        self.timeout_s = 5.0
        self.responses = list(responses)
        self.calls: list[str] = []

    async def transport(self, method: str, url: str, headers: Any, body: bytes | None, timeout_s: float):
        self.calls.append(url)
        item = self.responses.pop(0)
        if isinstance(item, Exception):
            raise item
        return item


def _memberships(*rows: tuple[uuid.UUID, str, str]) -> HttpResponse:
    items = [
        {
            "membership_id": str(MEMBERSHIP),
            "tenant_id": str(tenant),
            "content_studio_role": role,
            "status": status,
            "updated_at": "2026-11-30T09:00:00+00:00",
        }
        for tenant, role, status in rows
    ]
    body = {"identity": {"iss": PARTNER_ISSUER, "sub": SUB}, "memberships": items}
    return HttpResponse(200, json.dumps(body).encode(), {})


def _cis(tenant: uuid.UUID = AGENCY_A, role: str = "owner", status: str = "active") -> Cis:
    return Cis(_memberships((tenant, role, status)))


class FakeReader:
    """The TariffReader's ``get``: the CRM's tariff view bytes for any agency (``extra``: keys added to each row), or a
    Booking failure."""

    def __init__(self, failure: Exception | None = None, extra: dict[str, Any] | None = None) -> None:
        self.failure = failure
        self.extra = extra or {}
        self.calls: list[tuple[uuid.UUID, str, str]] = []

    async def get(
        self, tenant_id: uuid.UUID, *, currency: str, fmt: str, today: dt.date, source_id: str | None = None
    ) -> aa_tariff.TariffFile:
        self.calls.append((tenant_id, currency, fmt))
        if self.failure is not None:
            raise aa_tariff.booking_error(self.failure)
        view = aa_tariff.view(contract.tariff(tariff_body(currency), currency))
        view["items"] = [{**item, **self.extra} for item in view["items"]]
        return aa_tariff.TariffFile(aa_tariff.encode(view), aa_tariff.JSON_MEDIA)


def _client(
    cis: Cis | None, reader: FakeReader | None, *, crm_agency: bool = False, tenant: uuid.UUID = AGENCY_A
) -> tuple[TestClient, dict[str, str], ScriptedConn]:
    pools = LocalPools()
    settings = pools.settings()
    conn = ScriptedConn()
    conn.on(" ".join(TENANT_SQL.split()), "active" if crm_agency else None)
    app = create_app(settings, FakeDatabase(conn, settings), pools.verifier(settings))
    app.state.studio_activation = cis
    app.state.aa_tariff = reader
    headers = {"Authorization": f"Bearer {pools.partner_web()}", "X-AA-Tenant-Id": str(tenant)}
    return TestClient(app), headers, conn


def _agency_reads(conn: ScriptedConn) -> list[str]:
    """Any read of a CRM table other than the agency's existence check (the audit context's only read)."""
    return [
        flat
        for flat, _ in conn.calls
        if "crm." in flat and "crm.audit_event" not in flat and "FROM crm.tenant WHERE tenant_id" not in flat
    ]


# ── the studio view of a tariff ────────────────────────────────────────────────────────────────────────────────────


def test_the_studio_view_renames_only_the_b2b_price_keys() -> None:
    crm = aa_tariff.view(contract.tariff(tariff_body(), "USD"))
    studio = aa_tariff.studio_view(aa_tariff.encode(crm))
    first = studio["items"][0]
    assert first["agency_price_per_person"] == crm["items"][0]["b2b_price_per_person"]
    assert first["agency_price"] == crm["items"][0]["b2b_price"]
    assert "agency_single_supplement_per_person" in first and "agency_child_price_per_person" in first
    assert not [k for item in studio["items"] for k in item if k.startswith("b2b_")]
    assert {k: v for k, v in studio.items() if k != "items"} == {k: v for k, v in crm.items() if k != "items"}
    # Nothing the margin serializer would strip is left: the price reaches the studio member as built.
    assert not [k for item in studio["items"] for k in item if MARGIN_KEY.search(k)]
    with pytest.raises(ValueError):
        aa_tariff.studio_view(b'{"items": "all"}')


def test_the_allow_list_is_exactly_the_price_keys_of_the_crm_view() -> None:
    crm = aa_tariff.view(contract.tariff(tariff_body(), "USD"))
    assert {k for k in crm["items"][0] if k.startswith("b2b_")} == aa_tariff.STUDIO_PRICE_KEYS


def test_an_unknown_b2b_key_is_not_renamed() -> None:
    """A later ``b2b_*`` field (a markup, a net) keeps its name, so the margin serializer still strips it."""
    crm = aa_tariff.view(contract.tariff(tariff_body(), "USD"))
    crm["items"][0]["b2b_markup"] = {"amount": "40.00", "currency": "USD"}
    studio = aa_tariff.studio_view(aa_tariff.encode(crm))
    assert studio["items"][0]["b2b_markup"] == {"amount": "40.00", "currency": "USD"}
    assert "agency_markup" not in studio["items"][0]


def test_an_injected_b2b_markup_never_reaches_the_studio(caplog: pytest.LogCaptureFixture) -> None:
    reader = FakeReader(extra={"b2b_markup": {"amount": "40.00", "currency": "USD"}, "net_cost": "1.00"})
    client, headers, _ = _client(_cis(role="owner"), reader)
    with client:
        r = client.get("/crm/v1/studio/aa-prices", headers=headers)
    assert r.status_code == 200
    first = r.json()["items"][0]
    assert "b2b_markup" not in first and "agency_markup" not in first and "net_cost" not in first
    assert "40.00" not in r.text
    assert first["agency_price_per_person"]["amount"] == "388.00"  # the allow-listed prices still reach it
    assert any("crm_margin_key_stripped" in rec.getMessage() for rec in caplog.records)


def test_a_studio_member_audits_as_a_user() -> None:
    ctx = StudioMemberContext(conn=None, tenant_id=AGENCY_A, actor=f"{STUDIO_MEMBER_ACTOR_PREFIX}{MEMBERSHIP}")  # type: ignore[arg-type]
    event = ctx.audit("aa_tariff_view", "allowed", "aa_tariff", "USD", reason="studio_view")
    assert (event.actor_kind, event.actor_ref) == ("user", f"studio-member:{MEMBERSHIP}")
    assert ctx.audit_events == [event]


# ── who reads ──────────────────────────────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("role", ["owner", "editor"])
def test_a_content_only_agency_reads_its_own_prices_and_the_view_is_logged(
    role: str, caplog: pytest.LogCaptureFixture
) -> None:
    """The usual case: no CRM agency (no crm.tenant row, no crm.member), the studio owner or an editor reads."""
    reader = FakeReader()
    client, headers, conn = _client(_cis(role=role), reader)
    with client, caplog.at_level("INFO"):
        r = client.get("/crm/v1/studio/aa-prices", headers=headers)
    assert r.status_code == 200 and r.headers["Cache-Control"] == "no-store"
    body = r.json()
    assert body["currency"] == "USD" and body["items"][0]["agency_price_per_person"]["amount"] == "388.00"
    assert reader.calls == [(AGENCY_A, "USD", "json")]
    assert conn.sql(AUDIT) == []  # crm.audit_event references an agency: none here
    assert _agency_reads(conn) == []  # no CRM feature or table is opened
    line = next(rec.getMessage() for rec in caplog.records if "crm_studio_aa_prices_view" in rec.getMessage())
    assert f"tenant_id={AGENCY_A}" in line and f"membership_id={MEMBERSHIP}" in line
    assert "outcome=allowed reason=studio_view audited=log" in line and "388" not in line


def test_an_agency_with_the_crm_gets_the_view_in_its_audit() -> None:
    client, headers, conn = _client(_cis(role="editor"), FakeReader(), crm_agency=True)
    with client:
        r = client.get("/crm/v1/studio/aa-prices", headers=headers)
    assert r.status_code == 200
    (row,) = conn.sql(AUDIT)
    actor_kind, actor_ref, action, outcome, object_kind, object_id, fields, reason, _, object_ids = row
    assert (actor_kind, actor_ref, action, outcome, object_kind, object_id, reason) == (
        "user",
        f"studio-member:{MEMBERSHIP}",
        "aa_tariff_view",
        "allowed",
        "aa_tariff",
        "USD",
        "studio_view",
    )
    assert (fields, object_ids) == ([], [])
    # The audit lands in the asked agency's rows only (app.tenant_id), with the studio member as the actor.
    assert ("SELECT set_config('app.tenant_id', $1, true)", (str(AGENCY_A),)) in conn.calls
    assert ("SELECT set_config('app.actor', $1, true)", (f"studio-member:{MEMBERSHIP}",)) in conn.calls


def test_a_viewer_reads_while_the_switch_is_on_and_the_read_is_audited() -> None:
    """AA-1395 (root ADR 0025 d8): a viewer reads AA's prices while the agency's "AA prices for every member" switch is
    on (here: no settings row, the default), audited with reason all_members."""
    reader = FakeReader()
    client, headers, conn = _client(_cis(role="viewer"), reader, crm_agency=True)
    with client:
        r = client.get("/crm/v1/studio/aa-prices", headers=headers)
    assert r.status_code == 200 and r.json()["items"][0]["agency_price_per_person"]["amount"] == "388.00"
    assert reader.calls == [(AGENCY_A, "USD", "json")]
    (row,) = conn.sql(AUDIT)
    assert (row[3], row[7]) == ("allowed", "all_members")


def test_a_viewer_is_refused_before_booking_when_the_switch_is_off_and_the_refusal_is_audited() -> None:
    reader = FakeReader()
    client, headers, conn = _client(_cis(role="viewer"), reader, crm_agency=True)
    conn.on("aa_prices_all_members", False)
    with client:
        r = client.get("/crm/v1/studio/aa-prices", headers=headers)
    assert (r.status_code, r.json()["detail"]) == (403, "aa_prices_off")
    assert reader.calls == []
    (row,) = conn.sql(AUDIT)
    assert (row[3], row[7]) == ("denied", "aa_prices_off")


@pytest.mark.parametrize(
    "cis",
    [
        _cis(role="owner", status="invited"),  # not yet a member
        _cis(role="owner", status="disabled"),  # removed from the studio
        Cis(_memberships()),  # no membership at all
    ],
)
def test_a_stranger_reads_nothing_and_nothing_is_written(cis: Cis) -> None:
    reader = FakeReader()
    client, headers, conn = _client(cis, reader, crm_agency=True)
    with client:
        r = client.get("/crm/v1/studio/aa-prices", headers=headers)
    assert (r.status_code, r.json()["detail"]) == (403, "not_studio_member")
    assert reader.calls == [] and conn.sql(AUDIT) == []


def test_agency_a_cannot_read_agency_b() -> None:
    """The owner of agency A asks with agency B's id: CIS holds no membership of B for this person, so the route refuses
    before Booking is asked; Booking is only ever asked for the header's tenant once the membership is in it."""
    reader = FakeReader()
    client, headers, conn = _client(_cis(tenant=AGENCY_A, role="owner"), reader, crm_agency=True, tenant=AGENCY_B)
    with client:
        r = client.get("/crm/v1/studio/aa-prices", headers=headers)
    assert (r.status_code, r.json()["detail"]) == (403, "not_studio_member")
    assert reader.calls == [] and conn.sql(AUDIT) == []
    # And A's own read goes to Booking for A only.
    reader_a = FakeReader()
    client_a, headers_a, _ = _client(_cis(tenant=AGENCY_A, role="owner"), reader_a)
    with client_a:
        assert client_a.get("/crm/v1/studio/aa-prices", headers=headers_a).status_code == 200
    assert [c[0] for c in reader_a.calls] == [AGENCY_A]


def test_an_agency_aa_has_not_activated_is_409_not_linked() -> None:
    """Booking holds no active b2b_partners row for the tenant (not in service with trade.book, or suspended)."""
    reader = FakeReader(BookingRefusal(403, "unknown_partner"))
    client, headers, _ = _client(_cis(role="owner"), reader)
    with client:
        r = client.get("/crm/v1/studio/aa-prices", headers=headers)
    assert r.status_code == 409 and "aa_partner_not_active" in r.text


def test_booking_down_is_503_and_cis_down_is_503_without_booking() -> None:
    client, headers, _ = _client(_cis(), FakeReader(BookingUnavailable("timeout")))
    with client:
        r = client.get("/crm/v1/studio/aa-prices", headers=headers)
    assert r.status_code == 503 and "booking_unavailable" in r.text
    reader = FakeReader()
    client, headers, conn = _client(Cis(HttpError("timeout")), reader)
    with client:
        r = client.get("/crm/v1/studio/aa-prices", headers=headers)
    assert (r.status_code, r.json()["detail"]) == (503, "cis_unavailable")
    assert reader.calls == [] and conn.sql(AUDIT) == []


def test_a_currency_the_platform_does_not_enable_is_refused_before_cis() -> None:
    cis = _cis()
    client, headers, _ = _client(cis, FakeReader())
    with client:
        r = client.get("/crm/v1/studio/aa-prices?currency=EUR", headers=headers)
    assert r.status_code == 422 and cis.calls == []


def test_booking_not_configured_is_503() -> None:
    client, headers, _ = _client(_cis(), None)
    with client:
        r = client.get("/crm/v1/studio/aa-prices", headers=headers)
    assert r.status_code == 503 and "booking_not_configured" in r.text
