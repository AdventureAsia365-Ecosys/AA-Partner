"""AA-1399: an authenticator reset ends every CRM session of the person.

- the route guard reads ``auth_time`` (epoch seconds of the sign-in) from the verified token onto the caller (the
  vendored CIS verifier is untouched);
- ``tenant_tx()`` and the memberships lookup refuse a token signed in before the person's last revocation
  (``crm.session_revocation``, crm-102) with 401 ``session_revoked``; a token without ``auth_time`` is refused once a
  revocation exists; no revocation = no change;
- through the app: ``/crm/v1/me`` and ``/crm/v1/memberships`` answer 401 ``{"detail": "session_revoked"}``, the
  reason code the web acts on (clear the cookies, full sign-in);
- S311: once a revocation exists, a token without a Cognito session id (``sid``, present while the partner pool's
  session tracking is on) is refused too, however fresh its ``auth_time`` (a silent managed-login answer carries a
  fresh one); the route guard reads ``sid`` onto the caller.

The SQL itself (the LEFT JOIN, the rounding up to whole seconds) runs on PostgreSQL in
tests/integration/test_aa1399_session_revocation_db.py.
"""

from __future__ import annotations

import time
import uuid
from typing import Any

import jwt
import pytest
from fastapi.testclient import TestClient

from app.auth.route_guard import Caller
from app.errors import Unauthorized
from app.main import create_app
from app.session_revocation import refuse_revoked, token_auth_time, token_session, token_session_id
from app.tenancy import caller_memberships, tenant_tx
from tests.tokens import PARTNER_ISSUER, SUB, LocalPools
from tests.unit.fakes import ScriptedConn
from tests.unit.test_tenancy import MEMBERSHIP_ROW, FakeDatabase

TENANT = uuid.UUID("00000000-0000-4000-8000-0000000000a1")
MEMBER = uuid.UUID("00000000-0000-4000-8000-0000000000b1")
REVOKED = 1_796_205_600  # 2026-12-02 10:00:00 UTC
SID = "tkn0000000000000000000000001"  # an invented Cognito token session id (28 characters)


def _caller(auth_time: int | None, session_id: str | None = SID) -> Caller:
    return Caller(
        "agency", "partner", "partner-web", PARTNER_ISSUER, SUB, (), auth_time=auth_time, session_id=session_id
    )


def _conn(revoked_after: int | None) -> ScriptedConn:
    conn = ScriptedConn().on("FROM crm.tenant WHERE", "active")
    conn.on("FROM crm.member", {"member_id": MEMBER, "role": "agent", "revoked_after": revoked_after})
    return conn


@pytest.mark.parametrize(
    ("auth_time", "session_id", "revoked_after", "refused"),
    [
        (REVOKED - 1, SID, REVOKED, True),  # signed in before the reset
        (None, SID, REVOKED, True),  # no auth_time once a revocation exists: fail closed
        (REVOKED, SID, REVOKED, False),  # signed in at (or after) the revocation, rounded up
        (REVOKED + 60, SID, REVOKED, False),
        (REVOKED + 60, None, REVOKED, True),  # S311: fresh auth_time but no sid (untracked pool): fail closed
        (None, None, None, False),  # never revoked: tokens without auth_time or sid work as before
        (REVOKED - 1, None, None, False),
    ],
)
def test_refuse_revoked(
    auth_time: int | None, session_id: str | None, revoked_after: int | None, refused: bool
) -> None:
    if not refused:
        refuse_revoked(_caller(auth_time, session_id), revoked_after)
        return
    with pytest.raises(Unauthorized) as exc:
        refuse_revoked(_caller(auth_time, session_id), revoked_after)
    assert (exc.value.code, exc.value.status_code) == ("session_revoked", 401)


@pytest.mark.asyncio
async def test_tenant_tx_refuses_a_token_signed_in_before_the_revocation() -> None:
    conn = _conn(REVOKED)
    with pytest.raises(Unauthorized, match="sessions were ended"):
        async with tenant_tx(conn, _caller(REVOKED - 30), TENANT):
            pytest.fail("the route's work must not run")
    assert conn.sql("'app.member_role'") == []  # refused before any role or actor is set
    async with tenant_tx(_conn(REVOKED), _caller(REVOKED + 30), TENANT) as ctx:
        assert ctx.member_id == MEMBER


@pytest.mark.asyncio
async def test_memberships_refuse_a_revoked_person() -> None:
    conn = ScriptedConn().on("FROM crm.member m", [{**MEMBERSHIP_ROW, "revoked_after": REVOKED}])
    with pytest.raises(Unauthorized):
        await caller_memberships(conn, _caller(REVOKED - 1))
    found = await caller_memberships(conn, _caller(REVOKED + 1))
    assert [m.tenant_id for m in found] == [MEMBERSHIP_ROW["tenant_id"]]


@pytest.mark.parametrize(
    ("value", "expected"),
    [(1_796_205_600, 1_796_205_600), (0, 0), (True, None), (-5, None), ("1796205600", None), (None, None)],
)
def test_auth_time_claim(value: Any, expected: int | None) -> None:
    token = jwt.encode({"sub": SUB, "auth_time": value}, None, algorithm="none")  # unsigned: the claim reader only
    assert token_auth_time(token) == expected


@pytest.mark.parametrize("token", [None, "", "not-a-jwt", 42])
def test_auth_time_of_a_malformed_token_is_none(token: Any) -> None:
    assert token_auth_time(token) is None
    assert token_session_id(token) is None
    assert token_session(token) == (None, None)


@pytest.mark.parametrize(
    ("value", "expected"),
    [(SID, SID), ("", None), ("   ", None), (42, None), (None, None), ("s" * 129, None), ("s" * 128, "s" * 128)],
)
def test_session_id_claim(value: Any, expected: str | None) -> None:
    token = jwt.encode({"sub": SUB, "sid": value, "auth_time": 7}, None, algorithm="none")  # unsigned: reader only
    assert token_session_id(token) == expected
    assert token_session(token) == (7, expected)


def test_vendored_verifier_is_not_edited() -> None:
    """The verifier is a byte copy of AA-CIS-App (scripts/check_vendored_copies.py): auth_time is read beside it."""
    import app.auth.identity_verifier as verifier

    assert not hasattr(verifier, "_epoch")
    assert "auth_time" not in verifier.Principal.__dataclass_fields__
    assert "sid" not in verifier.Principal.__dataclass_fields__


def test_routes_answer_session_revoked_with_the_token_auth_time() -> None:
    """End to end through the route guard: the token's auth_time reaches tenant_tx() and the memberships lookup."""
    pools = LocalPools()
    settings = pools.settings()
    revoked = int(time.time()) - 60
    conn = _conn(revoked)
    conn.on("ORDER BY t.display_name", [{**MEMBERSHIP_ROW, "revoked_after": revoked}])  # the memberships lookup
    app = create_app(settings, FakeDatabase(conn, settings), pools.verifier(settings))
    old = {"Authorization": f"Bearer {pools.partner_web(auth_time=revoked - 600, sid=SID)}"}
    fresh = {"Authorization": f"Bearer {pools.partner_web(auth_time=revoked + 30, sid=SID)}"}
    silent = {"Authorization": f"Bearer {pools.partner_web(auth_time=revoked + 30)}"}  # S311 shape: fresh, no sid
    with TestClient(app) as c:
        me = c.get("/crm/v1/me", headers={**old, "X-AA-Tenant-Id": str(TENANT)})
        listed = c.get("/crm/v1/memberships", headers=old)
        listed_fresh = c.get("/crm/v1/memberships", headers=fresh)
        me_silent = c.get("/crm/v1/me", headers={**silent, "X-AA-Tenant-Id": str(TENANT)})
        listed_silent = c.get("/crm/v1/memberships", headers=silent)
    assert (me.status_code, me.json()["detail"]) == (401, "session_revoked")
    assert (listed.status_code, listed.json()["detail"]) == (401, "session_revoked")
    assert listed_fresh.status_code == 200
    assert (me_silent.status_code, me_silent.json()["detail"]) == (401, "session_revoked")
    assert (listed_silent.status_code, listed_silent.json()["detail"]) == (401, "session_revoked")
