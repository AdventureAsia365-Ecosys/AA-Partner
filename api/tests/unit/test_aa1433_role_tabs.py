"""AA-1433: each agency role sees only its tabs; the owner sees every tab and sets the others' (app.role_tabs).

Covers the rule module (the standard tabs setting, the matrix ceiling and the AA prices switch, the tolerant read of a
stored value, the checked write), the web parity (the tab keys are web/lib/nav.ts SECTIONS keys), ``GET /me``
``tabs`` per role, and every write route of the feature per role (``PUT /settings/role-tabs`` is the owner's only;
S267 role x route rule).
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app import margin, role_tabs
from app import platform_settings as ps
from app.errors import Invalid
from app.main import create_app
from app.routers import agency as agency_router
from app.routers import today as today_router
from tests.tokens import LocalPools
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import TENANT, fake_tx, tenant_ctx

REPO = Path(__file__).resolve().parents[3]
READ = "role_tabs FROM crm.tenant_settings"
WRITE = "INSERT INTO crm.tenant_settings (role_tabs)"
SWITCH = "aa_prices_all_members FROM crm.tenant_settings"
FIXED = ["settings", "help"]
ON, OFF = True, False  # the agency's "AA prices for every member" switch (AA-1395; on by default)


# ── the rule module ──────────────────────────────────────────────────────────────────────────────────────────────


def test_the_tab_keys_are_the_web_section_keys() -> None:
    nav = (REPO / "web" / "lib" / "nav.ts").read_text(encoding="utf-8")
    keys = re.findall(r'\{ key: "([a-z-]+)", path:', nav)
    assert tuple(keys) == role_tabs.TABS


@pytest.mark.parametrize("role", ["agent", "assistant"])
def test_the_standard_tabs_are_configurable_in_menu_order_and_within_the_ceiling(role: str) -> None:
    standard = ps.definition(ps.ROLE_TABS_STANDARD).default_value[role]
    assert standard == [t for t in role_tabs.CONFIGURABLE if t in standard]
    assert all(role_tabs.allowed(role, t, ON) for t in standard)
    assert role_tabs.standard()[role] == standard


def test_the_standard_tabs_are_the_platform_setting(monkeypatch: pytest.MonkeyPatch) -> None:
    """The operator's value (CIS Platform > Settings) replaces the compiled default; a role the value leaves out or
    gives a non-list keeps the compiled default, and unknown keys are dropped."""
    value = {"agent": ["reports", "pipeline", "nowhere", "home"], "assistant": "pipeline"}
    real_get = ps.get
    monkeypatch.setattr(ps, "get", lambda key, *a: value if key == ps.ROLE_TABS_STANDARD else real_get(key, *a))
    assert role_tabs.standard()["agent"] == ["pipeline", "reports"]
    assert role_tabs.standard()["assistant"] == ps.definition(ps.ROLE_TABS_STANDARD).default_value["assistant"]
    assert role_tabs.tabs_for("agent", None, ON) == ["home", "pipeline", "reports", "settings", "help"]


def test_the_owner_sees_every_tab_whatever_is_stored() -> None:
    stored = {"agent": ["pipeline"], "owner": ["pipeline"]}
    assert role_tabs.tabs_for("owner", stored, OFF) == list(role_tabs.TABS)


def test_the_advisor_standard_menu_is_the_daily_work() -> None:
    tabs = role_tabs.tabs_for("agent", None, OFF)
    assert tabs == ["home", "pipeline", "clients", "inbox", "tasks", "calendar", "aa-tariff", "settings", "help"]
    # Eight menu entries with Home and Settings; Help is always there too.
    assert len([t for t in tabs if t != "help"]) == 8


@pytest.mark.parametrize(("switch", "aa_prices"), [(ON, True), (OFF, False)])
def test_the_assistant_standard_menu_follows_the_matrix_and_the_aa_prices_switch(switch: bool, aa_prices: bool) -> None:
    """AA-1395: the assistant opens AA prices while the owner's switch is on (the default); off, the tab goes."""
    tabs = role_tabs.tabs_for("assistant", None, switch)
    assert "travelling" in tabs
    assert ("aa-tariff" in tabs) is aa_prices
    assert not set(tabs) & {"aa-bookings", "commissions", "marketing"}


def test_an_unknown_role_sees_only_the_fixed_tabs() -> None:
    assert role_tabs.tabs_for(None, None, ON) == ["home", "settings", "help"]
    assert role_tabs.tabs_for("viewer", {"viewer": ["pipeline"]}, ON) == ["home", "settings", "help"]


@pytest.mark.parametrize("raw_form", ["dict", "json"])
def test_a_stored_choice_is_read_tolerantly(raw_form: str) -> None:
    value: Any = {"agent": ["reports", "pipeline", "nope", "home"], "assistant": ["commissions", "payments"], "x": [1]}
    raw = json.dumps(value) if raw_form == "json" else value
    assert role_tabs.tabs_for("agent", raw, ON) == ["home", "pipeline", "reports", "settings", "help"]
    # Commissions is over the assistant's ceiling: dropped even when stored.
    assert role_tabs.tabs_for("assistant", raw, ON) == ["home", "payments", "settings", "help"]


def test_a_stored_aa_prices_tab_follows_the_switch() -> None:
    """The owner gave the assistant AA prices while the switch was on: hidden while it is off, back when it is on
    again (the stored choice keeps it, so another role's edit never drops it)."""
    raw = {"assistant": ["pipeline", "aa-tariff"]}
    assert role_tabs.tabs_for("assistant", raw, ON) == ["home", "pipeline", "aa-tariff", "settings", "help"]
    assert role_tabs.tabs_for("assistant", raw, OFF) == ["home", "pipeline", "settings", "help"]
    assert role_tabs.stored(raw)["assistant"] == ["pipeline", "aa-tariff"]


@pytest.mark.parametrize("raw", [None, "not json", "[]", 7])
def test_no_usable_choice_means_the_standard_tabs(raw: Any) -> None:
    assert role_tabs.tabs_for("agent", raw, ON) == role_tabs.tabs_for("agent", None, ON)


def test_an_empty_list_hides_every_configurable_tab() -> None:
    assert role_tabs.tabs_for("agent", {"agent": []}, ON) == ["home", "settings", "help"]


@pytest.mark.parametrize(
    ("choice", "code"),
    [
        ({"owner": ["pipeline"]}, "role_tabs_role"),
        ({"viewer": ["pipeline"]}, "role_tabs_role"),
        ({"agent": ["pipeline", "pipeline"]}, "role_tabs_repeat"),
        ({"agent": ["nowhere"]}, "role_tabs_unknown"),
        ({"agent": ["home"]}, "role_tabs_unknown"),
        ({"assistant": ["commissions"]}, "role_tabs_forbidden"),
        ({"assistant": ["aa-bookings"]}, "role_tabs_forbidden"),
    ],
)
def test_validate_refuses(choice: dict[str, list[str]], code: str) -> None:
    with pytest.raises(Invalid) as err:
        role_tabs.validate(choice, ON)
    assert err.value.code == code


def test_the_assistant_may_have_aa_prices_only_while_the_switch_is_on() -> None:
    assert role_tabs.validate({"assistant": ["aa-tariff"]}, ON) == {"assistant": ["aa-tariff"]}
    with pytest.raises(Invalid) as err:
        role_tabs.validate({"assistant": ["aa-tariff"]}, OFF)
    assert err.value.code == "role_tabs_forbidden"
    assert role_tabs.validate({"agent": ["aa-tariff"]}, OFF) == {"agent": ["aa-tariff"]}


def test_validate_orders_tabs_and_drops_a_reset_role() -> None:
    assert role_tabs.validate({"agent": ["reports", "pipeline"], "assistant": None}, ON) == {
        "agent": ["pipeline", "reports"]
    }


@pytest.mark.parametrize("switch", [ON, OFF])
def test_the_matrix_view(switch: bool) -> None:
    view = role_tabs.matrix({"agent": ["pipeline"]}, switch)
    assert view["always"] == ["home", "settings", "help"]
    assert view["tabs"] == list(role_tabs.CONFIGURABLE)
    assert view["roles"]["agent"]["tabs"] == ["pipeline"] and view["roles"]["agent"]["customised"] is True
    assistant = view["roles"]["assistant"]
    standard = [t for t in role_tabs.standard()["assistant"] if switch or t != "aa-tariff"]
    assert assistant["customised"] is False and assistant["tabs"] == assistant["standard"] == standard
    assert "commissions" not in assistant["allowed"] and "commissions" in view["roles"]["agent"]["allowed"]
    assert ("aa-tariff" in assistant["allowed"]) is switch


# ── routes ───────────────────────────────────────────────────────────────────────────────────────────────────────


@pytest.fixture(scope="module")
def pools() -> LocalPools:
    return LocalPools()


async def _pool(_request: Any) -> object:
    return object()


def _client(
    pools: LocalPools, monkeypatch: pytest.MonkeyPatch, role: str, stored: Any = None, switch: bool | None = None
) -> tuple[TestClient, dict[str, str], Any]:
    settings = pools.settings()
    app = create_app(settings, verifier=pools.verifier(settings), keys=object())
    conn = ScriptedConn()
    conn.on(READ, json.dumps(stored) if stored is not None else None)
    conn.on(SWITCH, switch)
    ctx = tenant_ctx(conn, role=role)

    def tx(*a: Any, **kw: Any) -> Any:
        margin.current_member_role.set(role)
        return fake_tx(ctx)(*a, **kw)

    for module in (today_router, agency_router):
        monkeypatch.setattr(module, "request_pool", _pool)
        monkeypatch.setattr(module, "tenant_tx", tx)
    headers = {"Authorization": f"Bearer {pools.partner_web()}", "X-AA-Tenant-Id": str(TENANT)}
    return TestClient(app), headers, ctx


@pytest.mark.parametrize(
    ("role", "expected"),
    [
        ("owner", list(role_tabs.TABS)),
        ("agent", ["home", "pipeline", "reports", "settings", "help"]),
        ("assistant", ["home", "pipeline", "clients", "inbox", "tasks", "travelling", "calendar", "aa-tariff"] + FIXED),
    ],
)
def test_me_lists_the_member_tabs(
    pools: LocalPools, monkeypatch: pytest.MonkeyPatch, role: str, expected: list[str]
) -> None:
    async def _entitled(_ctx: Any) -> bool:
        return True

    async def _tenant_get(*_a: Any) -> bool:
        return False

    monkeypatch.setattr(agency_router.entitlements, "crm_entitled", _entitled)
    monkeypatch.setattr(agency_router.release_preview.ps, "tenant_get", _tenant_get)
    client, headers, _ = _client(pools, monkeypatch, role, stored={"agent": ["pipeline", "reports"]})
    r = client.get("/crm/v1/me", headers=headers)
    assert r.status_code == 200, r.text
    assert r.json()["tabs"] == expected


@pytest.mark.parametrize(("switch", "aa_prices"), [(None, True), (True, True), (False, False)])
def test_me_gives_the_assistant_aa_prices_by_the_switch(
    pools: LocalPools, monkeypatch: pytest.MonkeyPatch, switch: bool | None, aa_prices: bool
) -> None:
    """AA-1395 + AA-1433: with the switch on (no row = on) the assistant's tabs hold AA prices, matching
    permissions.aa_tariff_view, so the Home link "See all prices" opens; off, neither."""

    async def _entitled(_ctx: Any) -> bool:
        return True

    async def _tenant_get(*_a: Any) -> bool:
        return False

    monkeypatch.setattr(agency_router.entitlements, "crm_entitled", _entitled)
    monkeypatch.setattr(agency_router.release_preview.ps, "tenant_get", _tenant_get)
    client, headers, _ = _client(pools, monkeypatch, "assistant", switch=switch)
    body = client.get("/crm/v1/me", headers=headers).json()
    assert ("aa-tariff" in body["tabs"]) is aa_prices
    assert body["permissions"]["aa_tariff_view"] is aa_prices


@pytest.mark.parametrize(("role", "status"), [("owner", 200), ("agent", 403), ("assistant", 403)])
def test_only_the_owner_reads_and_sets_the_tabs(
    pools: LocalPools, monkeypatch: pytest.MonkeyPatch, role: str, status: int
) -> None:
    client, headers, ctx = _client(pools, monkeypatch, role, stored={"assistant": ["payments"]})
    r = client.get("/crm/v1/settings/role-tabs", headers=headers)
    assert r.status_code == status
    body = {"role_tabs": {"agent": ["reports", "pipeline"]}}
    r = client.put("/crm/v1/settings/role-tabs", headers=headers, json=body)
    assert r.status_code == status
    writes = ctx.conn.sql(WRITE)
    if status != 200:
        assert writes == []
        return
    # The assistant's stored tabs are kept (a role left out keeps what it had).
    assert writes == [(json.dumps({"agent": ["pipeline", "reports"], "assistant": ["payments"]}, sort_keys=True),)]
    assert r.json()["roles"]["agent"]["tabs"] == ["pipeline", "reports"]
    assert r.json()["roles"]["assistant"]["tabs"] == ["payments"]
    [event] = [e for e in ctx.audit_events if e.action == "update"]
    assert (event.outcome, event.object_kind, event.fields) == ("allowed", "tenant_settings", ("role_tabs",))


@pytest.mark.parametrize(("switch", "status"), [(True, 200), (False, 422)])
def test_the_owner_gives_the_assistant_aa_prices_only_while_the_switch_is_on(
    pools: LocalPools, monkeypatch: pytest.MonkeyPatch, switch: bool, status: int
) -> None:
    client, headers, ctx = _client(pools, monkeypatch, "owner", switch=switch)
    view = client.get("/crm/v1/settings/role-tabs", headers=headers).json()
    assert ("aa-tariff" in view["roles"]["assistant"]["allowed"]) is switch
    body = {"role_tabs": {"assistant": ["pipeline", "aa-tariff"]}}
    r = client.put("/crm/v1/settings/role-tabs", headers=headers, json=body)
    assert r.status_code == status, r.text
    assert len(ctx.conn.sql(WRITE)) == (1 if switch else 0)


def test_a_reset_of_every_role_stores_null(pools: LocalPools, monkeypatch: pytest.MonkeyPatch) -> None:
    client, headers, ctx = _client(pools, monkeypatch, "owner", stored={"agent": ["pipeline"]})
    r = client.put("/crm/v1/settings/role-tabs", headers=headers, json={"role_tabs": {"agent": None}})
    assert r.status_code == 200, r.text
    assert ctx.conn.sql(WRITE) == [(None,)]
    assert r.json()["roles"]["agent"]["customised"] is False


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"role_tabs": {"agent": "pipeline"}},
        {"role_tabs": {"agent": ["pipeline"]}, "extra": True},
        {"role_tabs": {"owner": ["pipeline"]}},
        {"role_tabs": {"assistant": ["commissions"]}},
        {"role_tabs": {"agent": ["home"]}},
    ],
)
def test_the_tabs_body_is_strict(pools: LocalPools, monkeypatch: pytest.MonkeyPatch, body: dict[str, Any]) -> None:
    client, headers, ctx = _client(pools, monkeypatch, "owner")
    assert client.put("/crm/v1/settings/role-tabs", headers=headers, json=body).status_code == 422
    assert ctx.conn.sql(WRITE) == []
