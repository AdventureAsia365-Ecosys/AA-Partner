"""AA-939 routes: Team & roles, plan, owner recovery (/crm/v1), the invitation claim (/crm/public/v1) and accept, the
owner-recovery operations (/crm/ops/v1). Python branches with fakes; the SQL and triggers run in tests/integration."""

from __future__ import annotations

import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.main import build_directory, build_mailer, create_app
from app.members import authenticator as authenticator_service
from app.members import invitations as invitation_service
from app.members import recovery as recovery_service
from app.members import team as team_service
from app.members.directory import CognitoDirectory, MemoryDirectory
from app.members.mail import MemoryMailer, SesMailer
from app.routers import invitations as invitations_router
from app.routers import ops as ops_router
from app.routers import team as team_router
from app.settings import Settings
from tests.tokens import LocalPools
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import OTHER_MEMBER, TENANT, fake_tx, tenant_ctx

ID = "00000000-0000-4000-8000-000000000001"
TOKEN = "t" * 43


@pytest.fixture(scope="module")
def pools() -> LocalPools:
    return LocalPools()


async def _pool(_request: Any) -> object:
    return object()


@pytest.fixture
def app_client(pools: LocalPools, monkeypatch: pytest.MonkeyPatch) -> Iterator[tuple[TestClient, Any]]:
    settings = pools.settings(rate_limit_claim_per_minute=2)
    app = create_app(settings, verifier=pools.verifier(settings), keys=object())
    for module in (team_router, invitations_router, ops_router):
        monkeypatch.setattr(module, "request_pool", _pool)
    with TestClient(app) as client:
        yield client, app


def _agency(pools: LocalPools) -> dict[str, str]:
    return {"Authorization": f"Bearer {pools.partner_web()}", "X-AA-Tenant-Id": str(TENANT)}


def _as(monkeypatch: pytest.MonkeyPatch, role: str, conn: ScriptedConn | None = None) -> None:
    monkeypatch.setattr(team_router, "tenant_tx", fake_tx(tenant_ctx(conn or ScriptedConn(), role=role)))


def test_team_routes_reach_their_helpers_as_the_owner(
    app_client: Any, pools: LocalPools, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, app = app_client
    _as(monkeypatch, "owner")
    seen: list[str] = []

    def stub(name: str, value: Any) -> Any:
        async def call(*args: Any, **kwargs: Any) -> Any:
            seen.append(name)
            if name == "invite":
                assert kwargs["web_origin"] == "https://partner.local.test" and kwargs["ttl_hours"] == 168
                assert kwargs["email"] == "lan@agency.example" and kwargs["role"] == "agent"
            return value

        return call

    for name in (
        "team",
        "invite",
        "revoke_invitation",
        "change_role",
        "remove_member",
        "reassign_queue",
        "reassign",
        "plan",
    ):
        monkeypatch.setattr(team_service, name, stub(name, {"ok": name}))
    for name in ("banner", "cancel"):
        monkeypatch.setattr(recovery_service, name, stub(name, {"ok": name}))
    h = _agency(pools)
    assert client.get("/crm/v1/team", headers=h).json() == {"ok": "team"}
    assert (
        client.post(
            "/crm/v1/team/invitations", headers=h, json={"email": "lan@agency.example", "role": "agent"}
        ).status_code
        == 201
    )
    assert client.delete(f"/crm/v1/team/invitations/{ID}", headers=h).status_code == 200
    assert client.patch(f"/crm/v1/team/members/{ID}", headers=h, json={"role": "assistant"}).status_code == 200
    assert client.post(f"/crm/v1/team/members/{ID}/remove", headers=h).status_code == 200
    # AA-1397: the owner's authenticator reset reaches its helper with the owner's own member id (never oneself).
    reset_seen: dict[str, Any] = {}

    async def reset(ctx: Any, directory: Any, mailer: Any, member_id: Any, **kw: Any) -> dict[str, str]:
        reset_seen.update(kw, member_id=str(member_id), directory=directory is app.state.directory)
        return {"ok": "reset"}

    monkeypatch.setattr(authenticator_service, "reset", reset)
    assert client.post(f"/crm/v1/team/members/{ID}/authenticator-reset", headers=h).json() == {"ok": "reset"}
    assert reset_seen["by"] == "by_owner" and reset_seen["member_id"] == ID and reset_seen["directory"] is True
    assert reset_seen["actor_member_id"] is not None
    assert client.get("/crm/v1/team/reassign-queue", headers=h).status_code == 200
    assert (
        client.post(
            "/crm/v1/team/reassign", headers=h, json={"from_member_id": ID, "to_member_id": str(OTHER_MEMBER)}
        ).status_code
        == 200
    )
    assert client.get("/crm/v1/plan", headers=h).status_code == 200
    assert client.get("/crm/v1/recovery", headers=h).status_code == 200
    assert client.post(f"/crm/v1/recovery/{ID}/cancel", headers=h).status_code == 200
    assert seen == [
        "team",
        "invite",
        "revoke_invitation",
        "change_role",
        "remove_member",
        "reassign_queue",
        "reassign",
        "plan",
        "banner",
        "cancel",
    ]
    # Bodies are closed: an unknown field or role is refused before any helper runs.
    assert (
        client.post("/crm/v1/team/invitations", headers=h, json={"email": "a@b.io", "role": "admin"}).status_code == 422
    )
    assert client.patch(f"/crm/v1/team/members/{ID}", headers=h, json={"role": "owner", "x": 1}).status_code == 422


@pytest.mark.parametrize("role", ["agent", "assistant"])
def test_r_team_routes_refuse_agents_and_assistants(
    app_client: Any, pools: LocalPools, monkeypatch: pytest.MonkeyPatch, role: str
) -> None:
    client, _ = app_client
    _as(monkeypatch, role)
    h = _agency(pools)
    for method, path, body in (
        ("GET", "/crm/v1/team", None),
        ("POST", "/crm/v1/team/invitations", {"email": "a@b.io", "role": "agent"}),
        ("DELETE", f"/crm/v1/team/invitations/{ID}", None),
        ("PATCH", f"/crm/v1/team/members/{ID}", {"role": "owner"}),
        ("POST", f"/crm/v1/team/members/{ID}/remove", None),
        ("POST", f"/crm/v1/team/members/{ID}/authenticator-reset", None),  # AA-1397
        ("GET", "/crm/v1/team/reassign-queue", None),
        ("POST", "/crm/v1/team/reassign", {"from_member_id": ID, "to_member_id": ID}),
        ("GET", "/crm/v1/plan", None),
    ):
        res = client.request(method, path, headers=h, json=body)
        assert (res.status_code, res.json()["detail"]) == (403, "role_forbidden"), path


def test_every_role_sees_and_cancels_the_recovery_banner(
    app_client: Any, pools: LocalPools, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = app_client
    for role in ("owner", "agent", "assistant"):
        _as(monkeypatch, role, ScriptedConn().on("SET status = 'cancelled'", uuid.UUID(ID)))
        assert client.get("/crm/v1/recovery", headers=_agency(pools)).json() == {"recovery": None}
        assert client.post(f"/crm/v1/recovery/{ID}/cancel", headers=_agency(pools)).json()["status"] == "cancelled"


def test_invite_needs_mail_and_an_origin(pools: LocalPools, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(team_router, "request_pool", _pool)
    _as(monkeypatch, "owner")
    body = {"email": "a@b.io", "role": "agent"}
    for kwargs, detail in (({"mailer": None}, "mail_not_configured"), ({}, "invitations_not_configured")):
        settings = pools.settings(environment="dev", db_ssl="require") if not kwargs else pools.settings()
        app = create_app(settings, verifier=pools.verifier(settings), keys=object(), **kwargs)
        if not kwargs:
            app.state.mailer = MemoryMailer()
        with TestClient(app) as client:
            res = client.post("/crm/v1/team/invitations", headers=_agency(pools), json=body)
        assert (res.status_code, res.json()["detail"]) == (503, detail)


def test_claim_route(app_client: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    client, app = app_client
    calls: list[str] = []

    async def claim(pool: Any, keys: Any, directory: Any, token: str) -> Any:
        calls.append(token)
        return invitation_service.Claimed(state="created", email="lan@agency.example", temporary_password="Pw-1")

    monkeypatch.setattr(invitation_service, "claim", claim)
    res = client.post("/crm/public/v1/invitations/claim", json={"token": TOKEN})
    assert res.status_code == 200 and res.json()["temporary_password"] == "Pw-1"
    assert res.headers["cache-control"] == "no-store" and calls == [TOKEN]
    assert client.post("/crm/public/v1/invitations/claim", json={"token": TOKEN, "x": 1}).status_code == 422
    # Two per address per minute in this client (a body refused by validation does not count): the third is refused.
    assert client.post("/crm/public/v1/invitations/claim", json={"token": TOKEN}).status_code == 200
    assert client.post("/crm/public/v1/invitations/claim", json={"token": TOKEN}).status_code == 429
    app.state.claim_limiter.allow = lambda key: True
    app.state.directory = None
    assert (
        client.post("/crm/public/v1/invitations/claim", json={"token": TOKEN}).json()["detail"]
        == "directory_not_configured"
    )


def test_accept_route_needs_a_partner_token_and_no_agency_header(
    app_client: Any, pools: LocalPools, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = app_client

    async def accept(pool: Any, caller: Any, token: str) -> dict[str, Any]:
        return {"tenant_id": str(TENANT), "member_id": ID, "member_role": "agent", "caller": caller.sub}

    monkeypatch.setattr(invitation_service, "accept", accept)
    res = client.post(
        "/crm/v1/invitations/accept", json={"token": TOKEN}, headers={"Authorization": f"Bearer {pools.partner_web()}"}
    )
    assert res.status_code == 200 and res.json()["member_role"] == "agent"
    assert client.post("/crm/v1/invitations/accept", json={"token": TOKEN}).status_code == 401
    cis = client.post(
        "/crm/v1/invitations/accept", json={"token": TOKEN}, headers={"Authorization": f"Bearer {pools.cis_admin()}"}
    )
    assert cis.status_code == 403


def test_ops_recovery_routes_need_the_platform_admin_group_for_writes(
    app_client: Any, pools: LocalPools, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = app_client
    seen: list[tuple[str, dict[str, Any]]] = []
    answers: dict[str, dict[str, Any]] = {
        "members": {"members": [], "active_owners": 0, "recovery": None},
        "deactivate_member": {"member_id": ID, "status": "disabled", "signed_out": False, "active_owners": 0},
        "open_request": {"request_id": ID, "status": "pending", "eligible_at": None, "owners_notified": 0},
        "complete_request": {"request_id": ID, "status": "completed", "owner_member_id": ID},
    }

    def stub(name: str) -> Any:
        async def call(*args: Any, **kwargs: Any) -> dict[str, Any]:
            seen.append((name, kwargs))
            return answers[name]

        return call

    for name in answers:
        monkeypatch.setattr(recovery_service, name, stub(name))
    reader = {"Authorization": f"Bearer {pools.cis_admin()}"}
    admin = {"Authorization": f"Bearer {pools.cis_admin(['cis-admin', 'crm-platform-admin'])}"}
    base = f"/crm/ops/v1/tenants/{TENANT}"
    assert client.get(f"{base}/members", headers=reader).json() == answers["members"]
    open_body = {"candidate_member_id": ID, "reason": "owner_left", "ticket_ref": "SUP-12"}
    writes = (
        (f"{base}/members/{ID}/deactivate", None),
        (f"{base}/owner-recovery", open_body),
        (f"{base}/owner-recovery/{ID}/complete", None),
    )
    for path, body in writes:
        assert client.post(path, headers=reader, json=body).json()["detail"] == "missing_group"
        assert client.post(path, headers=admin, json=body).status_code in (200, 201)
    assert [n for n, _ in seen] == ["members", "deactivate_member", "open_request", "complete_request"]
    assert seen[2][1]["reason"] == "owner_left" and seen[2][1]["web_origin"] == "https://partner.local.test"
    assert seen[2][1]["ticket_ref"] == "SUP-12" and seen[1][1]["ticket_ref"] is None
    # AA-941: the ticket is required on the recovery open, and a bad body answers with field names only.
    for bad in ({**open_body, "reason": "x"}, {k: v for k, v in open_body.items() if k != "ticket_ref"}):
        r = client.post(f"{base}/owner-recovery", headers=admin, json=bad)
        assert r.status_code == 422 and r.json()["detail"] == "invalid_request"
    # A partner token never reaches the ops class.
    assert client.get(f"{base}/members", headers={"Authorization": f"Bearer {pools.partner_web()}"}).status_code == 403


def test_build_directory_and_mailer(pools: LocalPools) -> None:
    assert isinstance(build_directory(pools.settings()), MemoryDirectory)
    assert build_directory(Settings(environment="dev")) is None
    configured = pools.settings(cognito_partner_pool_id=pools.settings().cognito_partner_issuer.rsplit("/", 1)[1])
    assert isinstance(build_directory(configured), CognitoDirectory)
    assert isinstance(build_mailer(pools.settings()), MemoryMailer)
    assert build_mailer(Settings(environment="dev")) is None
    ses = Settings(
        environment="dev", ses_from_address="no-reply@example.test", ses_configuration_set="aa-email-dev-transactional"
    )
    assert isinstance(build_mailer(ses), SesMailer)


def test_claim_and_accept_fall_back_to_a_studio_invitation(
    app_client: Any, pools: LocalPools, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AA-979 P2b: a token no CRM invitation has is tried as a Content studio invitation (one join page for both)."""
    from app.errors import NotFound
    from app.members import studio as studio_service

    client, app = app_client
    app.state.claim_limiter.allow = lambda key: True

    async def no_crm_invitation(*args: Any, **kwargs: Any) -> Any:
        raise NotFound("invitation_not_found")

    async def studio_claim(pool: Any, directory: Any, token: str) -> Any:
        return invitation_service.Claimed(state="existing", email="lan@agency.example")

    async def studio_accept(pool: Any, caller: Any, token: str, activation: Any) -> dict[str, Any]:
        return {"kind": "studio", "tenant_id": str(TENANT), "status": "activated"}

    monkeypatch.setattr(invitation_service, "claim", no_crm_invitation)
    monkeypatch.setattr(invitation_service, "accept", no_crm_invitation)
    monkeypatch.setattr(studio_service, "claim", studio_claim)
    monkeypatch.setattr(studio_service, "accept", studio_accept)
    res = client.post("/crm/public/v1/invitations/claim", json={"token": TOKEN})
    assert res.status_code == 200 and res.json() == {"state": "existing", "email": "lan@agency.example"}
    res = client.post(
        "/crm/v1/invitations/accept", json={"token": TOKEN}, headers={"Authorization": f"Bearer {pools.partner_web()}"}
    )
    assert res.status_code == 200 and res.json() == {"kind": "studio", "tenant_id": str(TENANT), "status": "activated"}

    async def other_404(*args: Any, **kwargs: Any) -> Any:
        raise NotFound("tenant_not_found")

    monkeypatch.setattr(invitation_service, "claim", other_404)
    monkeypatch.setattr(invitation_service, "accept", other_404)
    assert client.post("/crm/public/v1/invitations/claim", json={"token": TOKEN}).json()["detail"] == "tenant_not_found"
    res = client.post(
        "/crm/v1/invitations/accept", json={"token": TOKEN}, headers={"Authorization": f"Bearer {pools.partner_web()}"}
    )
    assert res.json()["detail"] == "tenant_not_found"
