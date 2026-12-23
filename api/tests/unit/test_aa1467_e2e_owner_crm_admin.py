"""AA-1467 (S320, root ADR 0006a A10h-2): the Dev-only E2E owner with ``crm-platform-admin`` on ``/crm/ops/v1``.

Role x route: with the A10h-2 set (``cis-admin`` + ``booking-admin`` + ``crm-platform-admin``) the E2E owner reaches
exactly two platform-admin writes, create an agency and invite its first owner, and only for a synthetic, non-pilot
agency (403 ``e2e_synthetic_only``) and an E2E mailbox first owner (403 ``e2e_read_only``); every other write of the
group refuses it (403 ``e2e_read_only``). With the A10h set it holds no write group (403 ``missing_group``). A real
platform admin is unchanged (no synthetic read). Scripted connection, recorded console calls: no network, no DB.
"""

from __future__ import annotations

import importlib
import pkgutil
import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi import HTTPException
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from app import routers as routers_pkg
from app.auth import e2e_staff
from app.main import create_app
from app.members.mail import MemoryMailer
from app.ops import console
from app.routers import ops as ops_router
from app.vault.wrapping import LocalKeyWrapper
from tests.tokens import LocalPools
from tests.unit.fakes import ScriptedConn

TENANT = uuid.UUID("00000000-0000-4000-8000-0000000000b7")
OTHER_ID = uuid.UUID("00000000-0000-4000-8000-0000000000b8")
PREFIX = "/crm/ops/v1"
OWNER = e2e_staff.E2E_OWNER_EMAIL
A10H = ["cis-admin", "booking-admin"]
A10H_2 = [*A10H, "crm-platform-admin"]
E2E_FIRST_OWNER = "e2e-test-first-owner@e2e-mail.lumiguides.it.com"
SYNTHETIC_SQL = "SELECT is_synthetic IS TRUE AND is_pilot IS NOT TRUE FROM crm.tenant"
INVITE = f"{PREFIX}/tenants/{TENANT}/owner-invite"
CREATE = f"{PREFIX}/tenants"
REACHED = "reached_the_console"  # the recorded console call answers 409 with this detail


class _Keys:
    active_provider = "local"
    _local = LocalKeyWrapper.ephemeral()

    def wrapper(self, provider: str) -> LocalKeyWrapper:
        return self._local


@pytest.fixture(scope="module")
def pools() -> LocalPools:
    return LocalPools()


@pytest.fixture
def env(pools: LocalPools, monkeypatch: pytest.MonkeyPatch) -> Iterator[dict[str, Any]]:
    settings = pools.settings()  # environment "test": a Dev-only environment for the E2E identities
    app = create_app(settings, verifier=pools.verifier(settings), keys=_Keys(), mailer=MemoryMailer())
    state: dict[str, Any] = {"conn": ScriptedConn([(SYNTHETIC_SQL, True)]), "created": [], "invited": []}

    async def pool(_request: Any) -> ScriptedConn:
        return state["conn"]

    async def create_agency(_pool: Any, **kw: Any) -> dict[str, Any]:
        state["created"].append(kw)
        raise HTTPException(status_code=409, detail=REACHED)

    async def invite_first_owner(_pool: Any, tenant_id: uuid.UUID, **kw: Any) -> dict[str, Any]:
        state["invited"].append((tenant_id, kw["owner_email"]))
        raise HTTPException(status_code=409, detail=REACHED)

    monkeypatch.setattr(ops_router, "request_pool", pool)
    monkeypatch.setattr(console, "create_agency", create_agency)
    monkeypatch.setattr(console, "invite_first_owner", invite_first_owner)
    with TestClient(app, raise_server_exceptions=False) as client:
        state.update(client=client, app=app, pools=pools)
        yield state


def bearer(pools: LocalPools, groups: list[str], email: str = OWNER) -> dict[str, str]:
    return {"Authorization": f"Bearer {pools.cis_admin(groups, email=email)}"}


def detail(r: Any) -> tuple[int, Any]:
    return r.status_code, r.json().get("detail")


def create_body(synthetic: Any = True) -> dict[str, Any]:
    return {"tenant_id": str(OTHER_ID), "agency_name": "Lantern Bay Travel", "is_synthetic": synthetic,
            "ticket_ref": "OPS-1467"}  # fmt: skip


def invite_body(email: str = E2E_FIRST_OWNER) -> dict[str, Any]:
    return {"owner_email": email, "ticket_ref": "OPS-1467"}


# ── the constants ───────────────────────────────────────────────────────────────────────────────────────────────────


def test_exactly_two_group_sets() -> None:
    assert e2e_staff.E2E_OWNER_GROUP_SETS == {frozenset(A10H), frozenset(A10H_2)}
    assert e2e_staff.E2E_OWNER_CRM_ADMIN_GROUPS - e2e_staff.E2E_OWNER_GROUPS == {"crm-platform-admin"}
    assert e2e_staff.e2e_owner_allowed(OWNER, A10H) and e2e_staff.e2e_owner_allowed(OWNER, list(reversed(A10H_2)))
    for groups in (
        [*A10H, "crm-ops"],
        [*A10H, "crm-support"],
        [*A10H_2, "crm-ops"],
        ["cis-admin", "crm-platform-admin"],
    ):
        assert not e2e_staff.e2e_owner_allowed(OWNER, groups), groups
    assert not e2e_staff.e2e_owner_allowed(OWNER + "\u200b", A10H_2)


def test_only_the_two_listed_routes_open_the_e2e_owner_door() -> None:
    """The route-level opt-in (require_group(..., e2e_owner_synthetic=True)) sits on exactly the listed writes, in
    every router module of the app."""

    def opted_in(dependant: Any) -> bool:
        return any(getattr(d.call, "e2e_owner_synthetic", False) or opted_in(d) for d in dependant.dependencies)

    found: set[tuple[str, str]] = set()
    for info in pkgutil.iter_modules(routers_pkg.__path__):
        router = getattr(importlib.import_module(f"{routers_pkg.__name__}.{info.name}"), "router", None)
        for r in getattr(router, "routes", ()):
            if isinstance(r, APIRoute) and opted_in(r.dependant):
                found |= {(m, r.path.removeprefix(PREFIX)) for m in r.methods}
    assert found == e2e_staff.E2E_OWNER_PLATFORM_WRITES


# ── every other platform-admin write ────────────────────────────────────────────────────────────────────────────────


def _other_writes(env: dict[str, Any]) -> list[tuple[str, str]]:
    spec = env["client"].app.openapi()
    allowed = {(m, PREFIX + p) for m, p in e2e_staff.E2E_OWNER_PLATFORM_WRITES}
    out = []
    for path, ops in spec["paths"].items():
        if not path.startswith(PREFIX) or path.endswith("/studio-invitations"):
            continue
        for method in ops:
            if method.upper() in ("POST", "PUT", "PATCH", "DELETE") and (method.upper(), path) not in allowed:
                concrete = path.replace("{tenant_id}", str(TENANT))
                for name in ("{job_id}", "{member_id}", "{request_id}"):
                    concrete = concrete.replace(name, str(OTHER_ID))
                out.append((method.upper(), concrete))
    return out


def test_every_other_platform_admin_write_refuses_the_a10h_2_owner(env: dict[str, Any]) -> None:
    writes = _other_writes(env)
    assert len(writes) >= 11
    headers = bearer(env["pools"], A10H_2)
    for method, path in writes:
        assert detail(env["client"].request(method, path, headers=headers)) == (403, "e2e_read_only"), (method, path)
    assert env["created"] == [] and env["invited"] == []


def test_with_the_a10h_set_it_holds_no_write_group(env: dict[str, Any]) -> None:
    headers = bearer(env["pools"], A10H)
    for method, path in [*_other_writes(env), ("POST", CREATE), ("POST", INVITE)]:
        assert detail(env["client"].request(method, path, headers=headers)) == (403, "missing_group"), (method, path)
    assert env["created"] == [] and env["invited"] == []


# ── create an agency ────────────────────────────────────────────────────────────────────────────────────────────────


def test_the_a10h_2_owner_creates_a_synthetic_agency(env: dict[str, Any]) -> None:
    r = env["client"].post(CREATE, headers=bearer(env["pools"], A10H_2), json=create_body())
    assert detail(r) == (409, REACHED), r.text
    assert [(c["tenant_id"], c["is_synthetic"]) for c in env["created"]] == [(OTHER_ID, True)]


def test_the_a10h_2_owner_may_not_create_a_real_agency(env: dict[str, Any]) -> None:
    r = env["client"].post(CREATE, headers=bearer(env["pools"], A10H_2), json=create_body(False))
    assert detail(r) == (403, "e2e_synthetic_only")
    assert env["created"] == []


def test_a_real_platform_admin_create_is_unchanged(env: dict[str, Any]) -> None:
    headers = bearer(env["pools"], ["cis-admin", "crm-platform-admin"], email="ops-lead@example.test")
    assert env["client"].post(CREATE, headers=headers, json=create_body(False)).json()["detail"] == REACHED
    assert [c["is_synthetic"] for c in env["created"]] == [False]  # the console's own environment rule decides


# ── invite the first owner ──────────────────────────────────────────────────────────────────────────────────────────


def test_the_a10h_2_owner_invites_an_e2e_first_owner_of_a_synthetic_agency(env: dict[str, Any]) -> None:
    r = env["client"].post(INVITE, headers=bearer(env["pools"], A10H_2), json=invite_body())
    assert detail(r) == (409, REACHED), r.text
    assert env["invited"] == [(TENANT, E2E_FIRST_OWNER)]
    assert env["conn"].sql(SYNTHETIC_SQL)


@pytest.mark.parametrize("synthetic", [False, None], ids=["real-or-pilot-agency", "no-agency"])
def test_the_a10h_2_owner_may_not_invite_on_a_real_agency(env: dict[str, Any], synthetic: bool | None) -> None:
    env["conn"] = ScriptedConn([(SYNTHETIC_SQL, synthetic)])
    r = env["client"].post(INVITE, headers=bearer(env["pools"], A10H_2), json=invite_body())
    assert detail(r) == (403, "e2e_synthetic_only")
    assert env["invited"] == [] and not env["app"].state.mailer.sent


@pytest.mark.parametrize(
    "address",
    ["owner@lanternbay.example", OWNER, e2e_staff.E2E_CIS_ADMIN_EMAIL, "someone@sub.e2e-mail.lumiguides.it.com"],
)
def test_the_a10h_2_owner_invites_only_an_e2e_mailbox(env: dict[str, Any], address: str) -> None:
    r = env["client"].post(INVITE, headers=bearer(env["pools"], A10H_2), json=invite_body(address))
    assert detail(r) == (403, "e2e_read_only")
    assert env["invited"] == [] and not env["app"].state.mailer.sent


def test_a_real_platform_admin_invite_is_unchanged(env: dict[str, Any]) -> None:
    env["conn"] = ScriptedConn([(SYNTHETIC_SQL, False)])
    headers = bearer(env["pools"], ["cis-admin", "crm-platform-admin"], email="ops-lead@example.test")
    r = env["client"].post(INVITE, headers=headers, json=invite_body("owner@lanternbay.example"))
    assert detail(r) == (409, REACHED), r.text
    assert env["invited"] == [(TENANT, "owner@lanternbay.example")]
    assert not env["conn"].sql(SYNTHETIC_SQL)  # no synthetic read for anyone but the E2E owner


# ── the other identities and environments ───────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("email", [e2e_staff.E2E_CIS_ADMIN_EMAIL, e2e_staff.E2E_CIS_CS_EMAIL])
def test_the_a10h_2_set_opens_nothing_for_another_e2e_address(env: dict[str, Any], email: str) -> None:
    headers = bearer(env["pools"], A10H_2, email=email)
    assert env["client"].post(CREATE, headers=headers, json=create_body()).status_code == 403
    assert env["client"].post(INVITE, headers=headers, json=invite_body()).status_code == 403
    assert env["created"] == [] and env["invited"] == []


@pytest.mark.parametrize("environment", ["stg", "prod"])
def test_the_a10h_2_owner_is_refused_outside_dev(pools: LocalPools, environment: str) -> None:
    settings = pools.settings(environment=environment, db_ssl="require")
    app = create_app(settings, verifier=pools.verifier(settings), keys=_Keys(), mailer=MemoryMailer())
    with TestClient(app, raise_server_exceptions=False) as client:
        r = client.post(CREATE, headers=bearer(pools, A10H_2), json=create_body())
    assert detail(r) == (403, "e2e_read_only")
