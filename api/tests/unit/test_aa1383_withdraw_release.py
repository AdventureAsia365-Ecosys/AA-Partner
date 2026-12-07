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
from collections import Counter
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app import margin
from app.booking import aa_lines, proposal_checks, sync
from app.booking.client import BookingRefusal, BookingUnavailable
from app.booking.sync import BookingSync
from app.errors import Forbidden
from app.jobs.kinds import BOOKING_SYNC
from app.main import create_app
from app.proposals import holds, service
from app.routers import proposals as router
from tests.tokens import LocalPools
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import TENANT, fake_tx, system_ctx, tenant_ctx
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


# ── fix round: a closed trip's sent version (Lost, cancelled) and a parked withdraw, released by the Booking sync ──


class Sequenced(FakeBooking):
    """Answers each release in turn: None (released) or the error to raise."""

    def __init__(self, answers: dict[str, Exception | None]) -> None:
        super().__init__()
        self.answers = answers

    async def release(self, tenant_id: uuid.UUID, hold_id: str) -> None:
        self.released.append((tenant_id, hold_id))
        error = self.answers.get(hold_id)
        if error is not None:
            raise error


P1, P2, P3, P4 = (uuid.UUID(f"00000000-0000-4000-8000-00000000138{i}") for i in range(1, 5))


@pytest.mark.asyncio
async def test_the_sync_releases_the_holds_of_closed_trips(monkeypatch: pytest.MonkeyPatch) -> None:
    """``BookingSync.version_holds``: each parked hold is released outside any transaction and cleared once Booking no
    longer holds it (a refusal: gone, expired, confirmed); a 5xx stays parked; no answer stops the run's asking."""
    conn = ScriptedConn()
    seen: list[tuple[Any, ...]] = []

    async def parked_due(_ctx: Any, closed_after_s: int, limit: int) -> list[tuple[uuid.UUID, str]]:
        seen.append((closed_after_s, limit))
        return [(P1, "h-ok"), (P2, "h-gone"), (P3, "h-5xx"), (P4, "h-down")]

    monkeypatch.setattr(sync, "system_tx", fake_tx(system_ctx(conn)))
    monkeypatch.setattr(holds, "parked_due", parked_due)
    booking = Sequenced({"h-gone": BookingRefusal(404, "not_found"), "h-5xx": BookingUnavailable("booking_5xx"),
                         "h-down": BookingUnavailable("booking_timeout")})  # fmt: skip
    counts: Counter[str] = Counter()
    out = await BookingSync(booking).version_holds(object(), TENANT, counts)  # type: ignore[arg-type]
    assert out == "booking_timeout"
    assert seen == [(aa_lines.RELEASE_DELAY_S, sync.MAX_REQUESTS)]  # past the stage Undo window only
    assert [h for _, h in booking.released] == ["h-ok", "h-gone", "h-5xx", "h-down"]
    assert conn.sql("SET hold_release_id = NULL") == [(P1, "h-ok"), (P2, "h-gone")]
    assert counts == Counter({"version_hold_released": 2, "version_hold_retry": 2})
    # The agency is checked again on the next minute run (work left), not only after the backstop interval.
    assert proposal_checks.work_done(counts) == 4


@pytest.mark.asyncio
async def test_a_failing_version_hold_read_does_not_stop_the_agency(monkeypatch: pytest.MonkeyPatch) -> None:
    async def broken(*_a: Any) -> list[Any]:
        raise RuntimeError("check_violation")

    monkeypatch.setattr(sync, "system_tx", fake_tx(system_ctx()))
    monkeypatch.setattr(holds, "parked_due", broken)
    counts: Counter[str] = Counter()
    assert await BookingSync(FakeBooking()).version_holds(object(), TENANT, counts) is None  # type: ignore[arg-type]
    assert counts == Counter({"version_hold_error": 1})

    async def locked(*_a: Any) -> list[Any]:
        raise Forbidden("agency_locked")

    monkeypatch.setattr(holds, "parked_due", locked)
    with pytest.raises(Forbidden):
        await BookingSync(FakeBooking()).version_holds(object(), TENANT, Counter())  # type: ignore[arg-type]


@pytest.mark.asyncio
async def test_parked_due_parks_then_lists() -> None:
    conn = ScriptedConn().on("SELECT p.proposal_id, p.hold_release_id", [{"proposal_id": P1, "hold_release_id": HOLD}])
    conn.on(" ".join(holds.PARKED_GATE_SQL.split()), True)
    assert await holds.parked_due(system_ctx(conn), 15, 20) == [(P1, HOLD)]
    flats = [flat for flat, _ in conn.calls]
    assert flats[0] == " ".join(holds.PARKED_GATE_SQL.split())  # S307: the agency gate first
    assert flats[1] == " ".join(holds.PARK_CLOSED_SQL.split()) and "UPDATE crm.proposal p" in flats[1]  # park
    assert flats[2].startswith("SELECT p.proposal_id, p.hold_release_id")  # then list
    assert [args for _, args in conn.calls] == [(), (15, 20), (15, 20)]


@pytest.mark.asyncio
async def test_parked_due_skips_an_agency_with_no_version_hold() -> None:
    """S307 (AA-1209, C4.3 W50 finding 3): no sent version holding or parking a hold and no withdrawn version parking
    one: neither the park UPDATE nor the list runs."""
    conn = ScriptedConn().on(" ".join(holds.PARKED_GATE_SQL.split()), False)
    assert await holds.parked_due(system_ctx(conn), 15, 20) == []
    assert len(conn.calls) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("entered", [1765000000, None])
async def test_lost_nudges_the_sync_after_the_undo_window(entered: int | None) -> None:
    """``close_trip``: a trip whose sent version still holds queues one Booking sync run after the Undo window (keyed
    by trip and stage time, so one Lost queues it once); that run releases the hold only if the trip is still closed,
    so an Undo inside the window keeps it. A trip without such a hold queues nothing more."""
    trip = uuid.UUID("00000000-0000-4000-8000-000000001385")
    conn = ScriptedConn().on("SELECT extract(epoch FROM t.stage_entered_at)", entered)
    assert await aa_lines.close_trip(system_ctx(conn), trip) == 0
    jobs = conn.sql("INSERT INTO crm.job")
    if entered is None:
        assert jobs == []
        return
    [(kind, payload, key, attempts, _by, delay)] = jobs
    assert kind == BOOKING_SYNC and payload == f'{{"tenant_id": "{TENANT}"}}'
    assert key == f"{BOOKING_SYNC}:version-hold:{trip}:{entered}" and attempts == aa_lines.NUDGE_ATTEMPTS
    assert delay == aa_lines.RELEASE_DELAY_S + 1
