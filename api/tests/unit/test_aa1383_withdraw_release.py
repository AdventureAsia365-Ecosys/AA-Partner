"""AA-1383 (B2B pipeline rehearsal of 06/12/2026): withdrawing a sent builder version releases its Booking hold, so
Booking withdraws the supplier requests only that hold needed and the DMC is no longer reminded.

- :func:`app.proposals.service.withdraw` parks the version's hold in ``hold_release_id`` in the same update and hands
  it to the router (an internal key, never in the answer); a version without a hold hands nothing.
- :func:`app.proposals.holds.release_withdrawn`: ``DELETE /holds/{id}`` at Booking; a refusal (gone, expired,
  confirmed) counts as released, no answer or no Booking client leaves it parked.
- The route releases after the withdraw committed and clears ``hold_release_id`` only when Booking no longer holds it.

All names are invented."""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app import margin
from app.booking.client import BookingRefusal, BookingUnavailable
from app.main import create_app
from app.proposals import holds, service
from app.routers import proposals as router
from tests.tokens import LocalPools
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import TENANT, fake_tx, tenant_ctx
from tests.unit.test_lifecycle_services import LINK, PROPOSAL, _proposal_row

HOLD = "bk-hold-1383"
ONE = "FROM crm.proposal p JOIN crm.trip"


class FakeBooking:
    def __init__(self, error: Exception | None = None) -> None:
        self.error = error
        self.released: list[tuple[uuid.UUID, str]] = []

    async def release(self, tenant_id: uuid.UUID, hold_id: str) -> None:
        self.released.append((tenant_id, hold_id))
        if self.error is not None:
            raise self.error


# ── the service ──────────────────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_withdraw_parks_the_hold_and_hands_it_over() -> None:
    conn = ScriptedConn().on(ONE, _proposal_row(status="sent", link_id=LINK)).on("RETURNING hold_release_id", HOLD)
    out = await service.withdraw(tenant_ctx(conn), PROPOSAL)
    assert out == {"proposal_id": str(PROPOSAL), "status": "withdrawn", service.RELEASE_KEY: HOLD}
    [(sql, args)] = [(s, a) for s, a in conn.calls if "SET status = 'withdrawn'" in s]
    assert args == (PROPOSAL,)
    assert "hold_release_id = coalesce(hold_id, hold_release_id), hold_id = NULL" in sql


@pytest.mark.asyncio
async def test_withdraw_without_a_hold_hands_nothing() -> None:
    conn = ScriptedConn().on(ONE, _proposal_row(status="draft"))
    assert await service.withdraw(tenant_ctx(conn), PROPOSAL) == {"proposal_id": str(PROPOSAL), "status": "withdrawn"}


# ── the Booking call ─────────────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("error", "done"),
    [
        (None, True),
        (BookingRefusal(404, "not_found"), True),
        (BookingRefusal(422, "invalid"), True),
        (BookingUnavailable("timeout"), False),
    ],
)
async def test_release_withdrawn(error: Exception | None, done: bool) -> None:
    booking = FakeBooking(error)
    assert await holds.release_withdrawn(booking, TENANT, HOLD) is done  # type: ignore[arg-type]
    assert booking.released == [(TENANT, HOLD)]


@pytest.mark.asyncio
async def test_no_booking_client_leaves_it_parked() -> None:
    assert await holds.release_withdrawn(None, TENANT, HOLD) is False


# ── the route ────────────────────────────────────────────────────────────────────────────────────


@pytest.fixture(scope="module")
def pools() -> LocalPools:
    return LocalPools()


def _client(pools: LocalPools, monkeypatch: pytest.MonkeyPatch, answer: dict[str, Any], released: bool) -> Any:
    settings = pools.settings()
    app = create_app(settings, verifier=pools.verifier(settings), keys=object())
    conn = ScriptedConn()
    ctx = tenant_ctx(conn, role="owner")
    seen: list[tuple[Any, ...]] = []

    def tx(*a: Any, **kw: Any) -> Any:
        margin.current_member_role.set("owner")
        return fake_tx(ctx)(*a, **kw)

    async def fake_withdraw(_ctx: Any, proposal_id: uuid.UUID) -> dict[str, Any]:
        return dict(answer)

    async def fake_release(client: Any, tenant_id: uuid.UUID, hold_id: str) -> bool:
        seen.append((tenant_id, hold_id))
        return released

    async def pool(_request: Any) -> object:
        return object()

    monkeypatch.setattr(router, "request_pool", pool)
    monkeypatch.setattr(router, "tenant_tx", tx)
    monkeypatch.setattr(service, "withdraw", fake_withdraw)
    monkeypatch.setattr(holds, "release_withdrawn", fake_release)
    headers = {"Authorization": f"Bearer {pools.partner_web()}", "X-AA-Tenant-Id": str(TENANT)}
    return TestClient(app), headers, conn, seen


@pytest.mark.parametrize("released", [True, False])
def test_the_route_releases_after_the_commit(
    pools: LocalPools, monkeypatch: pytest.MonkeyPatch, released: bool
) -> None:
    answer = {"proposal_id": str(PROPOSAL), "status": "withdrawn", service.RELEASE_KEY: HOLD}
    client, headers, conn, seen = _client(pools, monkeypatch, answer, released)
    with client:
        res = client.post(f"/crm/v1/proposals/{PROPOSAL}/withdraw", headers=headers)
    assert res.status_code == 200 and res.json() == {"proposal_id": str(PROPOSAL), "status": "withdrawn"}
    assert seen == [(TENANT, HOLD)]
    assert conn.sql("SET hold_release_id = NULL") == ([(PROPOSAL, HOLD)] if released else [])


def test_the_route_without_a_hold_calls_nobody(pools: LocalPools, monkeypatch: pytest.MonkeyPatch) -> None:
    answer = {"proposal_id": str(PROPOSAL), "status": "withdrawn"}
    client, headers, conn, seen = _client(pools, monkeypatch, answer, True)
    with client:
        assert client.post(f"/crm/v1/proposals/{PROPOSAL}/withdraw", headers=headers).status_code == 200
    assert seen == [] and conn.calls == []
