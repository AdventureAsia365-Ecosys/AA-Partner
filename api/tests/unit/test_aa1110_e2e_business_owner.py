# ruff: noqa: F811 — the ops_app / pools / desk_app fixtures are reused by name
"""AA-1110 (root ADR 0006a A10j): the Dev-only E2E business owner writes nothing in the CRM.

A WORKFORCE ``cis-admin`` client token with exactly ``cis-admin`` whose ``email`` claim is
:data:`app.auth.e2e_staff.E2E_BUSINESS_OWNER_EMAIL`. The guard flags it ``e2e_no_write`` (never ``e2e_read_only``, which
opens the A10b-1 invitation path) and refuses it on every write of the route table (403 ``e2e_read_only``), outside
``dev`` / ``test`` / ``local``, with any other group set and as a non-ASCII look-alike. Also the guard test of the one
address list: every ``E2E_*_EMAIL`` constant is in it and the class guard recognises each address.
"""

from __future__ import annotations

import asyncio
import dataclasses
import re
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import Depends, FastAPI, HTTPException
from fastapi.testclient import TestClient

from app import platform_settings as ps
from app.auth import admin_mfa, e2e_staff, identity_config, pilot_fence, workqueue_guard
from app.auth import route_guard as rg
from app.auth.identity_config import GROUP_CRM_PLATFORM_ADMIN, OPS, STAFF, WORKFORCE
from app.routers import ops as ops_router
from tests.aa_fakes import pilot_fence_off
from tests.tokens import LocalPools
from tests.unit.test_ops_contract import PREFIX, REQ, TENANT, _ops_routes, base_conn, ops_app, pools  # noqa: F401
from tests.unit.test_ops_staff_scope import T, _no_invitation_written, desk_app  # noqa: F401

BO = e2e_staff.E2E_BUSINESS_OWNER_EMAIL
GROUPS = ["cis-admin"]
LOOK_ALIKES = {
    "long-s": BO.replace("business", "bu\u017finess"),
    "full-width": BO.replace("owner", "\uff4fwner"),
    "zero-width": BO.replace("-owner", "-\u200bowner"),
}
OTHER_ID = "00000000-0000-4000-8000-0000000000b8"
REFUSED = (403, "e2e_read_only")
E2E_INVITEE = "e2e-test-studio-viewer@e2e-mail.lumiguides.it.com"


def _headers(pools: LocalPools, groups: list[str] | None = None, email: str = BO, **extra: Any) -> dict[str, str]:
    return {"Authorization": f"Bearer {pools.cis_admin(GROUPS if groups is None else groups, email=email, **extra)}"}


def _answer(res: Any) -> tuple[int, Any]:
    return res.status_code, res.json().get("detail")


def _request(environment: str = "dev") -> Any:
    return SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(settings=SimpleNamespace(environment=environment)))
    )


def _probe_app(pools: LocalPools, environment: str, seen: list | None = None) -> FastAPI:
    """The OPS class guard alone: a read, and a write route that forgot ``require_group``."""
    seen = [] if seen is None else seen
    settings = pools.settings(environment=environment, db_ssl="require")
    app = FastAPI()
    app.state.settings = settings
    app.state.verifier = pools.verifier(settings)
    app.state.identity = identity_config.identity_from_settings(settings)
    app.state.pilot_fence = pilot_fence_off(environment)
    router = rg.class_router(OPS)

    async def handler(caller: rg.Caller = Depends(rg.current_caller)) -> dict[str, bool]:  # noqa: B008
        seen.append((caller.e2e_no_write, caller.e2e_read_only, caller.e2e_synthetic_only, caller.e2e_owner))
        return {}

    router.add_api_route("/probe", handler, methods=["GET"])
    router.add_api_route("/unguarded", handler, methods=["POST", "PUT", "PATCH", "DELETE"])
    app.include_router(router)
    return app


# ── the one list of addresses ────────────────────────────────────────────────────────────────────────────────────


def test_every_e2e_address_constant_is_listed_and_recognised_by_the_guard() -> None:
    """A new ``E2E_*_EMAIL`` constant must be in E2E_STAFF_IDENTITIES, and _e2e_identities must flag its address."""
    constants = {v for k, v in vars(e2e_staff).items() if re.fullmatch(r"E2E_\w+_EMAIL", k)}
    assert constants == set(e2e_staff.E2E_STAFF_IDENTITIES) and len(constants) >= 5
    fields = [f.name for f in dataclasses.fields(rg.E2EIdentities)]
    assert sorted(fields) == sorted(e2e_staff.E2E_STAFF_IDENTITIES.values())
    groups = {"owner": e2e_staff.E2E_OWNER_GROUPS, "business_owner": e2e_staff.E2E_BUSINESS_OWNER_GROUPS}
    for address, name in e2e_staff.E2E_STAFF_IDENTITIES.items():
        principal = SimpleNamespace(email=address, groups=tuple(groups.get(name, ())))
        found = rg._e2e_identities(_request(), OPS, WORKFORCE, principal)
        assert [f for f in fields if getattr(found, f)] == [name] and found.any, address
        assert not e2e_staff.is_e2e_mailbox_address(address), address
        assert pilot_fence.is_e2e_identity(address), address
        assert not rg._e2e_identities(_request(), OPS, "partner", principal).any  # WORKFORCE tokens only


def test_who_writes_nothing() -> None:
    no_write = {f.name for f in dataclasses.fields(rg.E2EIdentities) if rg.E2EIdentities(**{f.name: True}).no_write}
    assert no_write == {"cis_cs", "business_owner"}


def test_the_address_and_the_group_rule() -> None:
    assert BO == "e2e-business-owner@e2e-mail.lumiguides.it.com"
    assert e2e_staff.is_e2e_business_owner_like(f" {BO.upper()} ")
    for email in LOOK_ALIKES.values():
        assert e2e_staff.is_e2e_business_owner_like(email) and not e2e_staff.e2e_business_owner_allowed(email, GROUPS)
    for other in (None, "", 7, BO + ".evil", "x" + BO, e2e_staff.E2E_OWNER_EMAIL):
        assert not e2e_staff.is_e2e_business_owner_like(other)
    assert not e2e_staff.is_e2e_owner_like(BO)
    assert e2e_staff.e2e_business_owner_allowed(BO, GROUPS)
    for email, groups in ((None, GROUPS), (BO, []), (BO, [*GROUPS, "booking-admin"])):
        assert not e2e_staff.e2e_business_owner_allowed(email, groups)


# ── the class guard ──────────────────────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("environment", ["dev", "test", "local"])
def test_on_dev_it_reads_and_is_flagged_no_write_only(pools: LocalPools, environment: str) -> None:
    seen: list = []
    with TestClient(_probe_app(pools, environment, seen)) as c:
        assert c.get(f"{PREFIX}/probe", headers=_headers(pools)).status_code == 200
    assert seen == [(True, False, False, False)]


@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE"])
def test_a_write_route_without_require_group_is_closed_to_it(pools: LocalPools, method: str) -> None:
    seen: list = []
    with TestClient(_probe_app(pools, "dev", seen)) as c:
        path = f"{PREFIX}/unguarded"
        assert _answer(c.request(method, path, headers=_headers(pools))) == REFUSED
        cs = _headers(pools, ["cis-customer_success"], e2e_staff.E2E_CIS_CS_EMAIL)
        assert _answer(c.request(method, path, headers=cs)) == REFUSED
        assert seen == []
        # A real CIS admin, the A10b admin and the A10h owner meet the route's own rules, as before.
        for headers in (
            _headers(pools, email="boss@example.test"),
            _headers(pools, email=e2e_staff.E2E_CIS_ADMIN_EMAIL),
            _headers(pools, ["cis-admin", "booking-admin"], e2e_staff.E2E_OWNER_EMAIL),
        ):
            assert c.request(method, path, headers=headers).status_code == 200
    assert seen == [(False, False, False, False), (False, True, False, False), (False, False, False, True)]


@pytest.mark.parametrize("environment", ["stg", "prod"])
def test_it_is_refused_anywhere_else(pools: LocalPools, environment: str) -> None:
    with TestClient(_probe_app(pools, environment)) as c:
        assert _answer(c.get(f"{PREFIX}/probe", headers=_headers(pools, email=BO.upper()))) == REFUSED
        assert c.get(f"{PREFIX}/probe", headers=_headers(pools, email="boss@example.test")).status_code == 200


@pytest.mark.parametrize(
    ("groups", "email"),
    [
        ([*GROUPS, "booking-admin"], BO),
        ([*GROUPS, GROUP_CRM_PLATFORM_ADMIN], BO),
        ([GROUP_CRM_PLATFORM_ADMIN], BO),
        ([*GROUPS, "crm-ops"], BO),
        (["cis-customer_success"], BO),
        *((GROUPS, email) for email in LOOK_ALIKES.values()),
    ],
    ids=["booking-admin", "platform-admin", "platform-admin-only", "crm-ops", "customer-success", *LOOK_ALIKES],
)
def test_other_groups_and_a_look_alike_are_refused(pools: LocalPools, groups: list[str], email: str) -> None:
    with TestClient(_probe_app(pools, "dev")) as c:
        assert _answer(c.get(f"{PREFIX}/probe", headers=_headers(pools, groups, email))) == REFUSED


def test_the_mfa_switch_does_not_refuse_it(pools: LocalPools, monkeypatch: pytest.MonkeyPatch) -> None:
    real_get = ps.get
    monkeypatch.setattr(ps, "get", lambda key, tid=None: True if key == ps.ADMIN_MFA_REQUIRED else real_get(key, tid))
    admin_mfa.clear_log_throttle()
    with TestClient(_probe_app(pools, "dev")) as c:
        assert c.get(f"{PREFIX}/probe", headers=_headers(pools, amr=["email_otp"])).status_code == 200
        real = _headers(pools, email="boss@example.test", amr=["email_otp"])
        assert _answer(c.get(f"{PREFIX}/probe", headers=real)) == (403, "mfa_required")


# ── the served routes ────────────────────────────────────────────────────────────────────────────────────────────


def test_every_ops_write_of_the_route_table_refuses_it(desk_app: Any, pools: LocalPools) -> None:
    client, state, cis = desk_app
    state["conn"] = conn = base_conn()
    writes = [
        (method, re.sub(r"\{\w+\}", OTHER_ID, r.path.replace("{tenant_id}", str(TENANT))))
        for r in _ops_routes(state["app"])
        for method in r.methods - rg.READ_METHODS
    ]
    assert len(writes) >= 14 and ("POST", f"{T}/studio-invitations") in writes
    for method, path in writes:
        assert _answer(client.request(method, path, headers=_headers(pools))) == REFUSED, (method, path)
    assert cis.calls == [] and _no_invitation_written(conn)


@pytest.mark.parametrize("extra", [{"email": E2E_INVITEE}, {"email": "editor@agency.example"}, {"keep_address": True}])
def test_the_studio_relay_sends_nothing(desk_app: Any, pools: LocalPools, extra: dict) -> None:
    client, state, cis = desk_app
    state["conn"] = conn = base_conn()
    payload = {"cis_invitation_id": str(REQ), "locale": "en", **extra}
    assert _answer(client.post(f"{T}/studio-invitations", json=payload, headers=_headers(pools))) == REFUSED
    assert cis.calls == [] and _no_invitation_written(conn)


def _caller() -> rg.Caller:
    return rg.Caller(
        route_class="ops",
        issuer_kind="workforce",
        client_kind="cis_admin",
        iss="i",
        sub="s",
        groups=("cis-admin", GROUP_CRM_PLATFORM_ADMIN),
        e2e_no_write=True,
    )


def test_the_second_locks_hold_without_the_class_guard() -> None:
    with pytest.raises(HTTPException) as studio_exc:
        asyncio.run(ops_router.studio_invitation(None, TENANT, None, _caller()))  # type: ignore[arg-type]
    with pytest.raises(HTTPException) as group_exc:
        rg.require_group(GROUP_CRM_PLATFORM_ADMIN)(_caller())
    for exc in (studio_exc, group_exc):
        assert (exc.value.status_code, exc.value.detail) == REFUSED


def test_a_real_cis_admin_still_delivers(desk_app: Any, pools: LocalPools) -> None:
    client, state, _ = desk_app
    state["conn"] = base_conn()
    payload = {"cis_invitation_id": str(REQ), "locale": "en", "email": "editor@agency.example"}
    r = client.post(f"{T}/studio-invitations", json=payload, headers=_headers(pools, email="boss@example.test"))
    assert r.status_code == 202, r.text


def test_it_reads_like_a_cis_admin_and_the_console_offers_no_write(desk_app: Any, pools: LocalPools) -> None:
    client, state, cis = desk_app
    state["conn"] = base_conn()
    r = client.get(f"{PREFIX}/console", headers=_headers(pools))
    assert r.status_code == 200 and r.json()["can_write"] is False
    state["conn"] = base_conn()
    assert client.get(T, headers=_headers(pools)).status_code == 200
    assert cis.calls == []  # no desk scope read: a cis-admin has none


def test_the_staff_class_is_closed_to_it(desk_app: Any, pools: LocalPools) -> None:
    client, _, _ = desk_app
    path = f"{STAFF.prefix}/support/agencies"
    assert _answer(client.get(path, headers=_headers(pools))) == (403, "wrong_audience")
    crm_client = {"Authorization": f"Bearer {pools.crm_staff(GROUPS, email=BO)}"}
    assert _answer(client.get(path, headers=crm_client)) == (403, "missing_group")


# ── the workqueue guard ──────────────────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("environment", "groups", "want"),
    [
        ("dev", GROUPS, ("granted", "ok", (False, True, False))),
        ("dev", [*GROUPS, "crm-ops"], ("none", "e2e_read_only", (False, False, False))),
        ("prod", GROUPS, ("none", "e2e_read_only", (False, False, False))),
    ],
)
def test_the_workqueue_guard(pools: LocalPools, environment: str, groups: list[str], want: tuple) -> None:
    request = _request(environment)
    request.app.state.pilot_fence = pilot_fence_off(environment)
    principal = SimpleNamespace(email=BO, groups=tuple(groups), iss="i", sub="s")
    assert asyncio.run(workqueue_guard.person_access(request, principal, "not-a-jwt")) == want
