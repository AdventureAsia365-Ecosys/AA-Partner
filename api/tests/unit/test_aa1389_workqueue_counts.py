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


def test_the_person_limit_answers_429_with_retry_after(
    client: TestClient, pools: LocalPools, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(wg.Limits, "current", classmethod(lambda cls, env: cls(True, 2, 300)))
    token = pools.cis_admin(amr=TOTP)
    assert [_get(client, token).status_code for _ in range(2)] == [200, 200]
    res = _get(client, token)
    assert (res.status_code, res.json()["detail"]) == (429, "rate_limited") and int(res.headers["retry-after"]) >= 1


def test_the_client_limit_answers_429(client: TestClient, pools: LocalPools, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(wg.Limits, "current", classmethod(lambda cls, env: cls(True, 30, 1)))
    assert _get(client, pools.cis_admin(amr=TOTP)).status_code == 200
    assert _get(client, pools.cis_admin(amr=TOTP, sub="another-person")).status_code == 429


@pytest.mark.parametrize("environment, on", [("dev", True), ("test", True), ("local", True), ("prod", False)])
def test_the_switch_is_on_in_dev_only(environment: str, on: bool) -> None:
    assert wg.Limits.current(environment).serve_enabled is on


def test_switch_off_is_503(client: TestClient, pools: LocalPools, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(wg.Limits, "current", classmethod(lambda cls, env: cls(False, 30, 300)))
    res = _get(client, pools.cis_admin(amr=TOTP))
    assert (res.status_code, res.json()["detail"]) == (503, "workqueue_disabled")
