"""AA-1389 — GET /crm/workqueue/v1/counts (root ADR 0025 decision 6, contract workqueue.counts.v1): the CRM serve route
of the cross-app open-item counts, route class ``workqueue``. Negative tests for the threats of ADR 0025 6.8 on the
serving side (T1b self-service scope, T2 no outbound call, T3 identity from the token only, T4 audience, T6 no
parameters, T7 no writes, T10 view-as, T12 limits, T14 logs, T16 no CORS, T17 switch) and the 6.9 tests 1, 8, 9, 11.
Local pools (tests/tokens.py), the real byte-copied verifier; no database."""

from __future__ import annotations

import json
import logging
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest
import yaml
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator

from app import platform_settings as ps
from app.auth import admin_mfa, pilot_fence
from app.auth import workqueue_guard as wg
from app.auth.identity_config import BOOKING_STAFF, ROUTE_CLASSES, WORKQUEUE
from app.main import create_app
from app.routers import workqueue
from tests.tokens import EXTERNAL_ISSUER, LocalPool, LocalPools

ROOT = Path(__file__).resolve().parents[3]
PATH = "/crm/workqueue/v1/counts"
TOTP = ["pwd", "otp", "mfa"]


@pytest.fixture(scope="module")
def pools() -> LocalPools:
    return LocalPools()


@pytest.fixture
def client(pools: LocalPools) -> Iterator[TestClient]:
    settings = pools.settings()
    app = create_app(settings, verifier=pools.verifier(settings))
    wg.LIMITER.clear()
    admin_mfa.clear_log_throttle()
    with TestClient(app) as c:
        yield c
    wg.LIMITER.clear()


def _get(client: TestClient, token: str | None = None, path: str = PATH, **headers: str) -> httpx.Response:
    if token is not None:
        headers["Authorization"] = f"Bearer {token}"
    return client.get(path, headers=headers)


def _validator() -> Draft202012Validator:
    doc = yaml.safe_load((ROOT / "docs/contracts/workqueue.counts.v1.openapi.yaml").read_text())
    schemas = doc["components"]["schemas"]
    text = json.dumps({"$defs": schemas, **schemas["WorkqueueCounts"]}).replace("#/components/schemas/", "#/$defs/")
    return Draft202012Validator(json.loads(text))


# ── accepted clients and the body ──────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("kind", ["cis_admin", "booking_staff"])
def test_a_peer_staff_token_with_a_partner_group_is_granted(client: TestClient, pools: LocalPools, kind: str) -> None:
    token = getattr(pools, kind)(["cis-admin", "crm-ops"], amr=TOTP)
    res = _get(client, token, Origin="https://aa-cis.example")
    assert res.status_code == 200, res.text
    assert res.headers["cache-control"] == "no-store"
    assert not [h for h in res.headers if h.lower().startswith("access-control-")]
    body = res.json()
    assert (body["contract"], body["app"], body["access"], body["queues"]) == (
        "workqueue.counts.v1",
        "partner",
        "granted",
        [],
    )
    assert not list(_validator().iter_errors(body))


def test_the_crm_keys_match_the_registry() -> None:
    registry = json.loads((ROOT / "docs/contracts/rules/workqueue.registry.v1.json").read_text())
    assert registry["apps"]["partner"]["queues"] == {} and workqueue.QUEUES == {}


def test_the_contract_and_registry_are_byte_copies_of_the_root() -> None:
    workspace = ROOT.parents[1]
    for rel in ("docs/contracts/workqueue.counts.v1.openapi.yaml", "docs/contracts/rules/workqueue.registry.v1.json"):
        root_copy = workspace / rel
        if not root_copy.exists():
            pytest.skip("the AA-Ecosys root checkout is not beside this repo (CI)")
        assert (ROOT / rel).read_bytes() == root_copy.read_bytes(), rel


# ── T4 audience ────────────────────────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("kind", ["crm_staff", "breakglass", "partner_web"])
def test_the_crm_client_breakglass_and_agency_tokens_are_wrong_audience(
    client: TestClient, pools: LocalPools, kind: str
) -> None:
    res = _get(client, getattr(pools, kind)())
    assert (res.status_code, res.json()) == (403, {"detail": "wrong_audience"})


def test_booking_staff_reaches_only_the_workqueue_class(client: TestClient, pools: LocalPools) -> None:
    assert [rc.name for rc in ROUTE_CLASSES if any(ck == BOOKING_STAFF for _ik, ck in rc.accepts)] == [WORKQUEUE.name]
    token = pools.booking_staff(["cis-admin", "crm-ops", "crm-platform-admin"], amr=TOTP)
    for path in ("/crm/ops/v1/tenants", "/crm/staff/v1/support/agencies", "/crm/v1/me"):
        res = _get(client, token, path=path)
        assert (res.status_code, res.json()["detail"]) == (403, "wrong_audience"), path


@pytest.mark.parametrize("claims", [{"token_use": "id"}, {"exp_in": -60}])
def test_an_id_token_or_expired_token_is_401(client: TestClient, pools: LocalPools, claims: dict[str, Any]) -> None:
    res = _get(client, pools.cis_admin(**claims))
    assert (res.status_code, res.json()["detail"]) == (401, "invalid_token")


def test_other_pools_forged_and_missing_tokens_are_401(client: TestClient, pools: LocalPools) -> None:
    assert _get(client, pools.cis_portal()).status_code == 401  # the EXTERNAL pool is unknown here
    forged = LocalPool(pools.workforce.issuer, "w1").token("cisadminclient000000000001", ["cis-admin"])
    assert _get(client, forged).json()["detail"] == "invalid_token"
    assert _get(client).json()["detail"] == "missing_bearer_token"
    other = LocalPool(EXTERNAL_ISSUER, "x").token("bookingstaffclient00000002")
    assert _get(client, other).status_code == 401


def test_an_unconfigured_booking_client_accepts_nothing(pools: LocalPools) -> None:
    settings = pools.settings(cognito_booking_staff_client_id="")
    app = create_app(settings, verifier=pools.verifier(settings))
    with TestClient(app) as c:
        assert _get(c, pools.booking_staff(["crm-ops"])).status_code == 401


# ── T1b, T10, T6 ───────────────────────────────────────────────────────────────────────────────────────────────


def test_the_self_service_scope_is_refused(client: TestClient, pools: LocalPools) -> None:
    res = _get(client, pools.cis_admin(scope="openid aws.cognito.signin.user.admin"))
    assert (res.status_code, res.json()["detail"]) == (403, "scope_refused")


@pytest.mark.parametrize("header", ["x-crm-view-as", "x-staff-view-as", "x-booking-view-as"])
def test_a_view_as_header_is_refused(client: TestClient, pools: LocalPools, header: str) -> None:
    res = _get(client, pools.cis_admin(), **{header: "crm-support"})
    assert (res.status_code, res.json()["detail"]) == (403, "view_as_refused")


def test_any_query_string_is_400_and_other_methods_405(client: TestClient, pools: LocalPools) -> None:
    assert _get(client, pools.cis_admin(), path=PATH + "?tenant=x").json() == {"detail": "no_params"}
    res = client.post(PATH, headers={"Authorization": f"Bearer {pools.cis_admin()}"})
    assert res.status_code == 405


def test_forged_identity_headers_are_ignored(client: TestClient, pools: LocalPools) -> None:
    res = _get(client, pools.booking_staff(["booking-sales"]), **{"x-admin-role": "admin", "x-aa-groups": "crm-ops"})
    assert res.json()["access"] == "none"


# ── who gets what (6.4, test 8) ────────────────────────────────────────────────────────────────────────────────


def test_no_partner_group_is_200_none_without_a_refusal(
    client: TestClient, pools: LocalPools, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.INFO):
        res = _get(client, pools.booking_staff(["booking-sales"]))
    assert res.status_code == 200 and res.json()["access"] == "none" and res.json()["queues"] == []
    text = " ".join(r.getMessage() for r in caplog.records)
    assert "workqueue_counts_refused" not in text and "route_guard_missing_group" not in text


@pytest.mark.parametrize("group", sorted(wg.PARTNER_GROUPS))
def test_each_partner_group_is_granted(client: TestClient, pools: LocalPools, group: str) -> None:
    assert _get(client, pools.booking_staff([group], amr=TOTP)).json()["access"] == "granted"


def test_the_admin_mfa_rule_answers_mfa_required(
    client: TestClient, pools: LocalPools, monkeypatch: pytest.MonkeyPatch
) -> None:
    real_get = ps.get
    monkeypatch.setattr(ps, "get", lambda key, tenant_id=None: key == ps.ADMIN_MFA_REQUIRED or real_get(key, tenant_id))
    res = _get(client, pools.cis_admin(["cis-admin"], amr=["email_otp"]))
    assert res.status_code == 200 and res.json()["access"] == "mfa_required" and res.json()["queues"] == []
    assert _get(client, pools.cis_admin(["cis-admin"], amr=TOTP)).json()["access"] == "granted"


def test_the_pilot_fence_answers_none(client: TestClient, pools: LocalPools, monkeypatch: pytest.MonkeyPatch) -> None:
    async def fence_on(state: Any) -> str:
        return pilot_fence.ON

    monkeypatch.setattr(pilot_fence, "current", fence_on)
    token = pools.cis_admin(["cis-admin"], email="e2e-cis-admin@e2e-mail.example")
    monkeypatch.setattr(pilot_fence, "is_e2e_identity", lambda email: True)
    res = _get(client, token)
    assert res.status_code == 200 and res.json()["access"] == "none"


# ── T7 / T2: no database, no outbound call ─────────────────────────────────────────────────────────────────────


def test_the_serve_route_reads_no_database_and_calls_nobody(
    client: TestClient, pools: LocalPools, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[Any] = []

    async def no_send(self: Any, request: Any, **kw: Any) -> Any:
        calls.append(request.url)
        raise AssertionError("outbound call from the serve route")

    monkeypatch.setattr(httpx.AsyncClient, "send", no_send)
    saved = client.app.state.db
    client.app.state.db = None  # any pool use would fail
    try:
        assert _get(client, pools.cis_admin(["cis-admin"], amr=TOTP)).status_code == 200
    finally:
        client.app.state.db = saved
    assert calls == []


# ── T14 logs ───────────────────────────────────────────────────────────────────────────────────────────────────


def test_logs_carry_no_token_email_or_name(
    client: TestClient, pools: LocalPools, caplog: pytest.LogCaptureFixture
) -> None:
    token = pools.booking_staff(["crm-ops"], amr=TOTP, email="thu.le@example.com", name="Thu Le")
    with caplog.at_level(logging.DEBUG):
        _get(client, token)
        _get(client, pools.crm_staff(email="thu.le@example.com"))
    text = " ".join(r.getMessage() for r in caplog.records)
    assert token not in text and "@" not in text and "Thu Le" not in text and "eyJ" not in text
    assert "workqueue_counts_served app=partner client=booking-staff" in text
    assert "workqueue_counts_refused app=partner status=403 reason=wrong_audience" in text


# ── T12 limits, T17 switch ─────────────────────────────────────────────────────────────────────────────────────


def _limits(monkeypatch: pytest.MonkeyPatch, enabled: bool, person: int, per_client: int) -> None:
    # One fixed minute: the windows follow the wall clock, so a run across a full minute would start a new count.
    monkeypatch.setattr(wg.LIMITER, "_clock", lambda: 1_800_000_010.0)

    async def current(cls: Any, environment: str) -> wg.Limits:
        return cls(enabled, person, per_client)

    monkeypatch.setattr(wg.Limits, "current", classmethod(current))


def test_the_person_limit_answers_429_with_retry_after(
    client: TestClient, pools: LocalPools, monkeypatch: pytest.MonkeyPatch
) -> None:
    _limits(monkeypatch, True, 2, 300)
    token = pools.cis_admin(amr=TOTP)
    assert [_get(client, token).status_code for _ in range(2)] == [200, 200]
    res = _get(client, token)
    assert (res.status_code, res.json()["detail"]) == (429, "rate_limited") and int(res.headers["retry-after"]) >= 1


def test_the_client_limit_answers_429(client: TestClient, pools: LocalPools, monkeypatch: pytest.MonkeyPatch) -> None:
    _limits(monkeypatch, True, 30, 1)
    assert _get(client, pools.cis_admin(amr=TOTP)).status_code == 200
    assert _get(client, pools.cis_admin(amr=TOTP, sub="another-person")).status_code == 429


def test_a_person_over_the_limit_never_spends_the_peer_client_budget(
    client: TestClient, pools: LocalPools, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Review nit: the person window is checked first and a refused request counts in no window."""
    _limits(monkeypatch, True, 1, 2)
    noisy = pools.cis_admin(amr=TOTP, sub="noisy-person")
    assert [_get(client, noisy).status_code for _ in range(20)] == [200] + [429] * 19
    assert _get(client, pools.cis_admin(amr=TOTP, sub="second-person")).status_code == 200
    assert _get(client, pools.cis_admin(amr=TOTP, sub="third-person")).status_code == 429


def _settings(monkeypatch: pytest.MonkeyPatch, values: dict[str, Any]) -> None:
    async def aget(key: str) -> Any:
        if key in values:
            return values[key]
        raise KeyError(key)

    monkeypatch.setattr(ps, "aget", aget)


@pytest.mark.parametrize(
    "environment, on", [("dev", True), ("test", True), ("local", True), ("prod", False), ("stg", False), ("", False)]
)
def test_the_switch_is_on_in_dev_and_fenced_off_elsewhere_until_phase_b(environment: str, on: bool) -> None:
    """The seeded default is on (ADR 0025 Note S308: every edge on in Dev); outside dev / test / local the route stays
    off whatever the setting says until Phase B is live (PHASE_B_LIVE, a code change)."""
    import asyncio

    assert asyncio.run(wg.Limits.current(environment)).serve_enabled is on


def test_phase_b_lifts_the_fence(monkeypatch: pytest.MonkeyPatch) -> None:
    import asyncio

    monkeypatch.setattr(wg, "PHASE_B_LIVE", True)
    assert asyncio.run(wg.Limits.current("prod")).serve_enabled is True


def test_values_are_clamped_and_an_unreadable_switch_is_off(monkeypatch: pytest.MonkeyPatch) -> None:
    import asyncio

    _settings(
        monkeypatch,
        {
            ps.WORKQUEUE_SERVE_ENABLED: True,
            ps.WORKQUEUE_SERVE_PER_MINUTE: 10_000,
            ps.WORKQUEUE_SERVE_PER_CLIENT_PER_MINUTE: 0,
        },
    )
    limits = asyncio.run(wg.Limits.current("dev"))
    assert (limits.serve_enabled, limits.per_person, limits.per_client) == (True, 120, 10)
    _settings(monkeypatch, {ps.WORKQUEUE_SERVE_PER_MINUTE: "many"})
    limits = asyncio.run(wg.Limits.current("dev"))
    assert (limits.serve_enabled, limits.per_person, limits.per_client) == (False, 30, 300)


def test_off_applies_on_the_next_request_with_one_change(
    client: TestClient, pools: LocalPools, monkeypatch: pytest.MonkeyPatch
) -> None:
    """6.9 #12: the administrator's "off" is one change of one setting; the next request answers 503."""
    stored = {ps.WORKQUEUE_SERVE_ENABLED: True, ps.WORKQUEUE_SERVE_PER_MINUTE: 30,
              ps.WORKQUEUE_SERVE_PER_CLIENT_PER_MINUTE: 300}  # fmt: skip
    _settings(monkeypatch, stored)
    token = pools.cis_admin(amr=TOTP)
    assert _get(client, token).status_code == 200
    stored[ps.WORKQUEUE_SERVE_ENABLED] = False
    res = _get(client, token)
    assert (res.status_code, res.json()["detail"]) == (503, "workqueue_disabled")


def test_the_switches_are_admin_settings_with_the_code_bounds(client: TestClient, pools: LocalPools) -> None:
    """6.9 #12 / T17: seeded by crm-098, single approval (off is one action, no second approver), bounds equal to the
    code clamps, and a change needs crm-platform-admin (a non-admin cannot turn an edge on)."""
    on = ps.definition(ps.WORKQUEUE_SERVE_ENABLED)
    person = ps.definition(ps.WORKQUEUE_SERVE_PER_MINUTE)
    per_client = ps.definition(ps.WORKQUEUE_SERVE_PER_CLIENT_PER_MINUTE)
    assert on.value_type == "bool" and on.default_value is True and not on.tenant_scoped
    assert (person.min_value, person.max_value, person.default_value) == (1, 120, 30)
    assert (per_client.min_value, per_client.max_value, per_client.default_value) == (10, 3000, 300)
    assert {d.approval for d in (on, person, per_client)} == {"single"}
    body = {"value": True, "reason": "Turn the cross-app counts back on after the check", "apply": True}
    for groups in (["cis-admin"], ["cis-customer_success"], ["cis-support"]):
        res = client.post(
            f"/crm/ops/v1/settings/{ps.WORKQUEUE_SERVE_ENABLED}/changes",
            json=body,
            headers={"Authorization": f"Bearer {pools.cis_admin(groups, amr=TOTP)}"},
        )
        assert (res.status_code, res.json()["detail"]) == (403, "missing_group"), groups


def test_switch_off_is_503(client: TestClient, pools: LocalPools, monkeypatch: pytest.MonkeyPatch) -> None:
    _limits(monkeypatch, False, 30, 300)
    res = _get(client, pools.cis_admin(amr=TOTP))
    assert (res.status_code, res.json()["detail"]) == (503, "workqueue_disabled")


def test_no_verifier_is_503_not_401(pools: LocalPools) -> None:
    """Review nit: a missing verifier is a configuration fault (503 auth_unavailable, as in CIS and Booking), never a
    401 that would make the relay drop its cached answer."""
    settings = pools.settings()
    app = create_app(settings, verifier=pools.verifier(settings))
    with TestClient(app) as c:
        c.app.state.verifier = None  # type: ignore[attr-defined]
        res = _get(c, pools.cis_admin(amr=TOTP))
    assert (res.status_code, res.json()["detail"]) == (503, "auth_unavailable")


def test_the_body_limit_charges_a_large_body_only_to_a_pair_of_the_paths_class(
    client: TestClient, pools: LocalPools
) -> None:
    """Review nit: the shared verifier knows booking-staff (for the workqueue class only), so the body limit checks the
    path's class pair too: a booking-staff token never gets a large body read on another class path."""
    import asyncio

    from fastapi import HTTPException

    from app.bodylimit import BodyLimitMiddleware

    middleware = BodyLimitMiddleware(client.app)
    token = pools.booking_staff(["cis-admin", "crm-platform-admin"], amr=TOTP)

    def scope(path: str, bearer: str) -> dict[str, Any]:
        return {"type": "http", "path": path, "app": client.app,
                "headers": [(b"authorization", f"Bearer {bearer}".encode())]}  # fmt: skip

    for path in ("/crm/ops/v1/settings/x/changes", "/crm/staff/v1/support/agencies", "/crm/v1/me"):
        with pytest.raises(HTTPException) as refused:
            asyncio.run(middleware.owner(scope(path, token)))
        assert (refused.value.status_code, refused.value.detail) == (403, "wrong_audience"), path
    budget, owner = asyncio.run(middleware.owner(scope("/crm/ops/v1/settings/x/changes", pools.cis_admin(amr=TOTP))))
    assert owner.startswith("id:")
