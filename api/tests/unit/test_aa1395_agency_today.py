"""AA-1395 (root ADR 0025 decision 8, Note S308 decision 6): AA prices for every agency member, and the agency Today
rows, without a database.

- :mod:`app.aa_prices`: who reads AA's prices to the agency (owner and agent always; the assistant and the studio
  viewer while the owner's switch is on; the CSV file never for the assistant; the margin never);
- ``GET /crm/v1/aa/tariff`` and ``/aa/tariff/currencies`` for the assistant: allowed by the switch (renamed keys, the
  margin still stripped, audit reason ``all_members``), refused when it is off (403 ``aa_prices_off``, audited, Booking
  never asked);
- ``/me`` ``permissions``; ``GET`` / ``PUT /settings/aa-prices`` (owner only, one audit event naming the field);
- ``GET /today`` (:mod:`app.today`): the rows of each role's strip, counts and links only.

The database side (the switch column, RLS, the Today SQL on real rows):
tests/integration/test_aa1395_agency_today_db.py.
"""

from __future__ import annotations

import datetime as dt
import uuid
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app import aa_prices, margin
from app import today as today_rows
from app.catalog import currencies
from app.main import create_app
from app.permissions import Action
from app.routers import aa as aa_router
from app.routers import agency as agency_router
from app.routers import today as today_router
from tests.aa_fakes import FakeBooking, booking_client
from tests.tokens import LocalPools
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import MEMBER, TENANT, fake_tx, tenant_ctx

SWITCH = "aa_prices_all_members FROM crm.tenant_settings"


@pytest.fixture(autouse=True)
def _every_currency_enabled(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _all(state: object) -> tuple[str, ...]:
        return ("USD", "EUR")

    monkeypatch.setattr(currencies, "enabled", _all)


@pytest.fixture(scope="module")
def pools() -> LocalPools:
    return LocalPools()


async def _pool(_request: Any) -> object:
    return object()


def _client(
    pools: LocalPools, monkeypatch: pytest.MonkeyPatch, role: str, *, switch: bool | None = None, modules: tuple = ()
) -> tuple[TestClient, dict[str, str], Any, FakeBooking]:
    settings = pools.settings()
    fake = FakeBooking()
    app = create_app(settings, verifier=pools.verifier(settings), keys=object(), booking_client=booking_client(fake))
    conn = ScriptedConn()
    if switch is not None:
        conn.on(SWITCH, switch)
    ctx = tenant_ctx(conn, role=role)

    def tx(*a: Any, **kw: Any) -> Any:
        margin.current_member_role.set(role)
        return fake_tx(ctx)(*a, **kw)

    for module in (aa_router, *modules):
        monkeypatch.setattr(module, "request_pool", _pool)
        monkeypatch.setattr(module, "tenant_tx", tx)
    headers = {"Authorization": f"Bearer {pools.partner_web()}", "X-AA-Tenant-Id": str(TENANT)}
    return TestClient(app), headers, ctx, fake


# ── who reads AA prices (app.aa_prices) ──────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("role", "switch_on", "reads"),
    [
        ("owner", False, True),
        ("agent", False, True),
        ("assistant", True, True),
        ("assistant", False, False),
        ("someone", True, False),
        (None, True, False),
    ],
)
def test_crm_reads(role: str | None, switch_on: bool, reads: bool) -> None:
    assert aa_prices.crm_reads(role, switch_on) is reads


def test_only_the_assistant_reads_by_the_switch_and_the_switch_never_opens_the_margin() -> None:
    assert [r for r in ("owner", "agent", "assistant") if aa_prices.crm_by_switch(r)] == ["assistant"]
    assert not margin.sees_margin("assistant")  # the switch grants no view_margin


@pytest.mark.parametrize(
    ("role", "switch_on", "reads"),
    [("owner", False, True), ("editor", False, True), ("viewer", True, True), ("viewer", False, False)],
)
def test_studio_reads(role: str, switch_on: bool, reads: bool) -> None:
    assert aa_prices.studio_reads(role, switch_on) is reads


@pytest.mark.asyncio
@pytest.mark.parametrize(("stored", "expected"), [(None, True), (True, True), (False, False)])
async def test_the_switch_defaults_to_on_without_a_settings_row(stored: bool | None, expected: bool) -> None:
    conn = ScriptedConn().on(SWITCH, stored)
    assert await aa_prices.switch(tenant_ctx(conn)) is expected


# ── the tariff for the assistant ─────────────────────────────────────────────────────────────────────────────────


def test_the_assistant_reads_the_tariff_by_the_switch_with_renamed_prices_and_no_margin(
    pools: LocalPools, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, headers, ctx, fake = _client(pools, monkeypatch, "assistant", switch=True)
    r = client.get("/crm/v1/aa/tariff?currency=USD", headers=headers)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    first = r.json()["items"][0]
    assert first["agency_price_per_person"]["amount"] == "388.00"
    assert not [k for k in first if margin.is_margin_key(k)]  # no b2b_*, net, cost, margin or commission key
    [event] = ctx.audit_events
    assert (event.action, event.outcome, event.object_kind, event.object_id, event.reason) == (
        "aa_tariff_view",
        "allowed",
        "aa_tariff",
        "USD",
        "all_members",
    )
    assert fake.calls["GET tariff"] == 1


def test_the_owner_keeps_the_b2b_names_and_the_format_reason(
    pools: LocalPools, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, headers, ctx, _ = _client(pools, monkeypatch, "owner", switch=False)
    r = client.get("/crm/v1/aa/tariff?currency=USD", headers=headers)
    assert r.status_code == 200 and "b2b_price_per_person" in r.json()["items"][0]
    assert [e.reason for e in ctx.audit_events] == ["format_json"]
    assert ctx.conn.sql(SWITCH) == []  # the matrix allows the owner: the switch is not read


def test_the_assistant_is_refused_when_the_owner_turned_prices_off(
    pools: LocalPools, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, headers, ctx, fake = _client(pools, monkeypatch, "assistant", switch=False)
    r = client.get("/crm/v1/aa/tariff?currency=EUR", headers=headers)
    assert (r.status_code, r.json()["detail"]) == (403, "aa_prices_off")
    [event] = ctx.audit_events
    assert (event.outcome, event.object_kind, event.object_id, event.reason) == (
        "denied",
        "aa_tariff",
        "EUR",
        "aa_prices_off",
    )
    assert fake.calls["GET tariff"] == 0


def test_the_assistant_never_downloads_the_csv(pools: LocalPools, monkeypatch: pytest.MonkeyPatch) -> None:
    client, headers, ctx, fake = _client(pools, monkeypatch, "assistant", switch=True)
    r = client.get("/crm/v1/aa/tariff?format=csv", headers=headers)
    assert (r.status_code, r.json()["detail"]) == (403, "role_forbidden")
    assert [(e.outcome, e.reason) for e in ctx.audit_events] == [("denied", "role_forbidden")]
    assert fake.calls["GET tariff"] == 0


@pytest.mark.parametrize(("switch", "status"), [(True, 200), (False, 403)])
def test_the_assistant_reads_the_currencies_by_the_switch(
    pools: LocalPools, monkeypatch: pytest.MonkeyPatch, switch: bool, status: int
) -> None:
    client, headers, ctx, _ = _client(pools, monkeypatch, "assistant", switch=switch)
    r = client.get("/crm/v1/aa/tariff/currencies", headers=headers)
    assert r.status_code == status
    # No price is read here: an allowed answer is no audit event, a refusal is one denied event.
    assert [e.outcome for e in ctx.audit_events] == ([] if switch else ["denied"])


def test_tariff_body_renames_only_for_a_read_the_switch_allowed() -> None:
    body = b'{"items":[{"b2b_price_per_person":{"amount":"1.00","currency":"USD"}}]}'
    assert aa_router.tariff_body(body, False) is body
    assert b"agency_price_per_person" in aa_router.tariff_body(body, True)
    with pytest.raises(Exception, match="AA cannot be reached"):
        aa_router.tariff_body(b'{"items": "x"}', True)


# ── /me permissions ──────────────────────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("role", "switch", "view", "download"),
    [
        ("owner", False, True, True),
        ("agent", True, True, True),
        ("assistant", True, True, False),
        ("assistant", False, False, False),
    ],
)
def test_me_says_who_sees_aa_prices_and_who_downloads_them(
    pools: LocalPools, monkeypatch: pytest.MonkeyPatch, role: str, switch: bool, view: bool, download: bool
) -> None:
    async def _entitled(_ctx: Any) -> bool:
        return True

    async def _tenant_get(*_a: Any) -> bool:
        return False

    monkeypatch.setattr(agency_router.entitlements, "crm_entitled", _entitled)
    monkeypatch.setattr(agency_router.release_preview.ps, "tenant_get", _tenant_get)
    client, headers, _, _ = _client(pools, monkeypatch, role, switch=switch, modules=(agency_router,))
    r = client.get("/crm/v1/me", headers=headers)
    assert r.status_code == 200, r.text
    assert r.json()["permissions"] == {"aa_tariff_view": view, "aa_tariff_download": download}


# ── the owner's switch ───────────────────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(("role", "status"), [("owner", 200), ("agent", 403), ("assistant", 403)])
def test_only_the_owner_reads_and_sets_the_switch(
    pools: LocalPools, monkeypatch: pytest.MonkeyPatch, role: str, status: int
) -> None:
    client, headers, ctx, _ = _client(pools, monkeypatch, role, switch=True, modules=(today_router,))
    r = client.get("/crm/v1/settings/aa-prices", headers=headers)
    assert r.status_code == status
    if status == 200:
        assert r.json() == {"aa_prices_all_members": True}
    r = client.put("/crm/v1/settings/aa-prices", headers=headers, json={"aa_prices_all_members": False})
    assert r.status_code == status
    writes = ctx.conn.sql("INSERT INTO crm.tenant_settings (aa_prices_all_members)")
    if status == 200:
        assert r.json() == {"aa_prices_all_members": False} and writes == [(False,)]
        [event] = [e for e in ctx.audit_events if e.action == "update"]
        assert (event.outcome, event.object_kind, event.fields) == (
            "allowed",
            "tenant_settings",
            ("aa_prices_all_members",),
        )
    else:
        assert writes == []


def test_the_switch_body_is_strict(pools: LocalPools, monkeypatch: pytest.MonkeyPatch) -> None:
    client, headers, _, _ = _client(pools, monkeypatch, "owner", modules=(today_router,))
    for body in ({}, {"aa_prices_all_members": "maybe"}, {"aa_prices_all_members": True, "margin": True}):
        assert client.put("/crm/v1/settings/aa-prices", headers=headers, json=body).status_code == 422


# ── GET /today ───────────────────────────────────────────────────────────────────────────────────────────────────

NOW = dt.datetime(2031, 3, 4, 2, 0, tzinfo=dt.UTC)  # 09:00 in the agency zone (Asia/Ho_Chi_Minh)
COMMON = {
    "tasks_overdue": 2,
    "tasks_overdue_due": dt.datetime(2031, 3, 3, 1, 0, tzinfo=dt.UTC),
    "tasks_today": 1,
    "tasks_today_due": dt.datetime(2031, 3, 4, 8, 0, tzinfo=dt.UTC),
    "replied": 3,
    "replied_oldest": dt.datetime(2031, 3, 1, 1, 0, tzinfo=dt.UTC),
}
OWNER = {
    "discounts": 1,
    "discounts_oldest": dt.datetime(2031, 3, 2, tzinfo=dt.UTC),
    "refunds": 0,
    "refunds_oldest": None,
    "holds": 2,
    "holds_due": dt.datetime(2031, 3, 4, 10, 0, tzinfo=dt.UTC),
    "finals": 1,
    "finals_oldest": dt.datetime(2031, 3, 3, tzinfo=dt.UTC),
    "overdue": 4,
    "overdue_due": dt.date(2031, 2, 20),
    "aa_invoices": 1,
}


def _today_conn(stored_zone: str = "Asia/Ho_Chi_Minh") -> ScriptedConn:
    conn = ScriptedConn()  # ScriptedConn tries the last rule first: the zone read (a fragment of the others) goes first
    conn.on("SELECT COALESCE((SELECT timezone FROM crm.tenant_settings), $1::text)", stored_zone)
    conn.on("AS name ), mine AS (", COMMON)
    conn.on("FROM crm.discount_approval", OWNER)
    conn.on("GROUP BY t.stage", [{"stage": "proposal", "n": 2, "oldest": dt.datetime(2031, 3, 1, tzinfo=dt.UTC)}])
    conn.on("t.lead_source = $1", {"n": 5, "oldest": dt.datetime(2031, 3, 3, tzinfo=dt.UTC)})
    return conn


def _ids(rows: list[dict[str, Any]]) -> list[str]:
    return [r["id"] for r in rows]


@pytest.mark.asyncio
async def test_the_owner_strip_has_approvals_aa_events_money_and_leads() -> None:
    conn = _today_conn()
    out = await today_rows.today(tenant_ctx(conn, role="owner"), now=NOW)
    assert (out["contract"], out["role"], out["strip"]) == ("crm.today.v1", "owner", "owner")
    assert _ids(out["rows"]) == [
        "tasks_overdue",
        "tasks_today",
        "replied",
        "planner_leads",
        "approvals.discount",
        "approvals.refund",
        "aa.holds",
        "aa.final_price",
        "money.overdue",
        "money.aa_invoices",
    ]
    rows = {r["id"]: r for r in out["rows"]}
    assert rows["aa.holds"] == {
        "id": "aa.holds",
        "kind": "queue",
        "band": "due_today",  # the earliest hold expires today in the agency zone
        "count": 2,
        "href": "/aa-bookings",
        "oldest_at": None,
        "due_at": "2031-03-04T10:00:00+00:00",
    }
    assert rows["money.overdue"]["due_at"] == "2031-02-20" and rows["money.overdue"]["band"] == "late"
    assert rows["planner_leads"]["count"] == 5
    # The AA final price count is the caller's own bell (bell_member_id), like the bell itself.
    [owner_args] = conn.sql("FROM crm.discount_approval")
    assert owner_args[-1] == MEMBER


@pytest.mark.asyncio
async def test_the_consultant_strip_has_my_trips_by_next_step_and_leads() -> None:
    out = await today_rows.today(tenant_ctx(_today_conn(), role="agent"), now=NOW)
    assert out["strip"] == "consultant"
    ids = _ids(out["rows"])
    assert ids[:3] == ["tasks_overdue", "tasks_today", "replied"]
    assert [i for i in ids if i.startswith("my_trips.")] == [
        "my_trips.inquiry",
        "my_trips.qualifying",
        "my_trips.proposal",
        "my_trips.booked",
        "my_trips.pre_departure",
    ]
    rows = {r["id"]: r for r in out["rows"]}
    assert (rows["my_trips.proposal"]["count"], rows["my_trips.inquiry"]["count"]) == (2, 0)
    assert rows["my_trips.booked"]["band"] == "watch"
    assert "planner_leads" in ids and not [i for i in ids if i.startswith(("approvals.", "aa.", "money."))]


@pytest.mark.asyncio
async def test_the_assistant_strip_is_their_own_work() -> None:
    out = await today_rows.today(tenant_ctx(_today_conn(), role="assistant"), now=NOW)
    assert (out["strip"], _ids(out["rows"])) == ("reader", ["tasks_overdue", "tasks_today", "replied"])


@pytest.mark.asyncio
async def test_today_rows_carry_no_amount_name_or_id() -> None:
    out = await today_rows.today(tenant_ctx(_today_conn(), role="owner"), now=NOW)
    for row in out["rows"]:
        assert set(row) == {"id", "kind", "band", "count", "href", "oldest_at", "due_at"}
        assert isinstance(row["count"], int)
    assert str(TENANT) not in str(out) and str(MEMBER) not in str(out)


@pytest.mark.parametrize(
    ("earliest", "band"),
    [
        (None, "watch"),
        (dt.datetime(2031, 3, 4, 16, 59, tzinfo=dt.UTC), "due_today"),  # 23:59 in the agency zone
        (dt.datetime(2031, 3, 4, 17, 0, tzinfo=dt.UTC), "watch"),  # 00:00 the next day there
    ],
)
def test_a_hold_is_due_today_only_on_the_agency_calendar_day(earliest: dt.datetime | None, band: str) -> None:
    assert today_rows.hold_band(earliest, NOW, today_rows.zone("Asia/Ho_Chi_Minh")) == band


def test_an_unknown_zone_falls_back_to_the_default() -> None:
    assert str(today_rows.zone("Not/AZone")) == today_rows.DEFAULT_TZ
    assert str(today_rows.zone(None)) == today_rows.DEFAULT_TZ


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ["owner", "agent", "assistant"])
async def test_every_role_gets_the_agency_zone_for_the_chip_times(role: str) -> None:
    out = await today_rows.today(tenant_ctx(_today_conn(), role=role), now=NOW)
    assert out["timezone"] == "Asia/Ho_Chi_Minh"  # AA-1459: the web prints every source chip's time in it


@pytest.mark.asyncio
async def test_an_unknown_stored_zone_answers_the_default_zone() -> None:
    out = await today_rows.today(tenant_ctx(_today_conn("Not/AZone"), role="assistant"), now=NOW)
    assert out["timezone"] == today_rows.DEFAULT_TZ


@pytest.mark.parametrize("role", ["owner", "agent", "assistant"])
def test_get_today_answers_every_role(pools: LocalPools, monkeypatch: pytest.MonkeyPatch, role: str) -> None:
    client, headers, ctx, _ = _client(pools, monkeypatch, role, modules=(today_router,))
    ctx.conn.rules = _today_conn().rules
    r = client.get("/crm/v1/today", headers=headers)
    assert r.status_code == 200, r.text
    assert r.json()["strip"] == today_rows.STRIPS[role]
    assert ctx.audit_events == []  # counts only: nothing sensitive is read


def test_member_id_is_a_uuid() -> None:
    assert isinstance(MEMBER, uuid.UUID)
    assert Action.TRIP_VIEW.value == "trip_view"
