"""AA-1399 (scope 5): the join page names the agency and the role before "Open invitation".

``app.members.invitations.preview`` reads the invitation by its token and answers ``{agency, role, state}``: nothing
claimed, no account, no e-mail, no audit row; the claim's refusals (410 used / expired, the expired mark committed).
The route ``POST /crm/public/v1/invitations/preview`` has the public per-address rate limit (not the claim's budget).
"""

from __future__ import annotations

from typing import Any

import pytest

from app.members import invitations
from app.routers import invitations as invitation_router
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import fake_tx
from tests.unit.test_members import TOKEN, _invitation, _system
from tests.unit.test_team_routes import app_client, pools  # noqa: F401 — the shared app fixtures


@pytest.mark.asyncio
@pytest.mark.parametrize(("status", "state"), [("pending", "open"), ("claimed", "claimed")])
async def test_preview_names_the_agency_and_role_and_changes_nothing(
    monkeypatch: pytest.MonkeyPatch, status: str, state: str
) -> None:
    conn = ScriptedConn().on("SELECT display_name FROM crm.tenant", "Juniper Coast Tours")
    ctx = _system(conn)
    monkeypatch.setattr(invitations, "invitation_tx", fake_tx(ctx, _invitation(status, role="assistant")))
    out = await invitations.preview(conn, TOKEN)  # type: ignore[arg-type]
    assert out == {"agency": "Juniper Coast Tours", "role": "assistant", "state": state}
    assert ctx.audit_events == [] and conn.sql("SET status") == []  # no claim, no audit row


@pytest.mark.asyncio
async def test_preview_refuses_closed_invitations_like_the_claim(monkeypatch: pytest.MonkeyPatch) -> None:
    for status, code in (("revoked", "invitation_used"), ("accepted", "invitation_used")):
        conn = ScriptedConn()
        monkeypatch.setattr(invitations, "invitation_tx", fake_tx(_system(conn), _invitation(status)))
        with pytest.raises(invitations.Gone) as exc:
            await invitations.preview(conn, TOKEN)  # type: ignore[arg-type]
        assert exc.value.code == code
    late = ScriptedConn()
    monkeypatch.setattr(invitations, "invitation_tx", fake_tx(_system(late), _invitation(expired=True)))
    with pytest.raises(invitations.Gone) as exc:
        await invitations.preview(late, TOKEN)  # type: ignore[arg-type]
    assert exc.value.code == "invitation_expired" and late.sql("SET status = 'expired'") != []


def test_preview_route(app_client: Any, monkeypatch: pytest.MonkeyPatch) -> None:  # noqa: F811
    client, app = app_client

    async def preview(pool: Any, token: str) -> dict[str, Any]:
        return {"agency": "Juniper Coast Tours", "role": "agent", "state": "open"}

    monkeypatch.setattr(invitation_router.invitations, "preview", preview)
    res = client.post("/crm/public/v1/invitations/preview", json={"token": TOKEN})
    assert res.status_code == 200 and res.json() == {"agency": "Juniper Coast Tours", "role": "agent", "state": "open"}
    assert res.headers["cache-control"] == "no-store"
    assert client.post("/crm/public/v1/invitations/preview", json={"token": "short"}).status_code == 422
    # Not the claim's budget (two per address per minute in this client): previews never use it up.
    for _ in range(3):
        assert client.post("/crm/public/v1/invitations/preview", json={"token": TOKEN}).status_code == 200
    app.state.public_limiter.allow = lambda key: False
    assert client.post("/crm/public/v1/invitations/preview", json={"token": TOKEN}).status_code == 429
