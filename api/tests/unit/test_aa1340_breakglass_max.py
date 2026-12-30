"""AA-1340: the longest emergency access (break-glass) session is a setting inside the crm-033 CHECK (15 to 60).

The default is never above it, a longer request is refused with the maximum in the answer, the console gets it as
``minutes_max``, and a session that is already open keeps its end time.
"""

from __future__ import annotations

import datetime as dt
import uuid
from typing import Any

import pytest

from app import platform_settings as ps
from app.auth.route_guard import Caller
from app.errors import Invalid, ServiceError
from app.platform_settings import service as registry
from app.support import sessions
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import TENANT, fake_tx, system_ctx

STAFF_ISS = "https://issuer.example/workforce"
OPS = Caller("staff", "workforce", "crm-staff", STAFF_ISS, "11111111-1111-4111-8111-111111111111", ("crm-ops",))
STARTED = dt.datetime(2026, 12, 30, 9, 0, tzinfo=dt.UTC)
OPEN_60 = {
    "support_session_id": uuid.UUID("22222222-2222-4222-8222-222222222222"),
    "kind": "breakglass",
    "status": "active",
    "staff_iss": OPS.iss,
    "staff_sub": OPS.sub,
    "ticket_ref": "INC-7",
    "reason_code": "service_outage",
    "show_identity": False,
    "started_at": STARTED,
    "expires_at": STARTED + dt.timedelta(minutes=60),
    "ended_at": None,
    "owner_notified_at": None,
    "live": True,
}


def _settings(monkeypatch: pytest.MonkeyPatch, *, longest: int, default: int) -> None:
    values = {ps.STAFF_BREAKGLASS_MAX_MINUTES: longest, ps.STAFF_BREAKGLASS_DEFAULT_MINUTES: default}
    monkeypatch.setattr(ps, "get", lambda key, tenant_id=None: values[key])


async def _start(monkeypatch: pytest.MonkeyPatch, conn: ScriptedConn, minutes: int) -> dict[str, Any]:
    monkeypatch.setattr(sessions, "staff_tx", fake_tx(system_ctx(conn)))
    return await sessions.start_breakglass(
        conn, OPS, TENANT, ticket_ref="INC-7", reason_code="service_outage", minutes=minutes,  # type: ignore[arg-type]
        directory=None, mailer=None, web_origin="https://partner.example",
    )  # fmt: skip


def test_the_setting_starts_at_the_database_ceiling_and_can_only_go_down() -> None:
    d = ps.definition(ps.STAFF_BREAKGLASS_MAX_MINUTES)
    assert (d.default_value, d.scope_kind) == (60, "platform")
    assert (d.min_value, d.max_value) == (sessions.BREAKGLASS_MINUTES_MIN, sessions.BREAKGLASS_MINUTES_MAX) == (15, 60)
    assert sessions.breakglass_max_minutes() == 60


@pytest.mark.parametrize(("value", "ok"), [(14, False), (15, True), (60, True), (61, False)])
def test_the_registry_takes_15_to_60_only(value: int, ok: bool) -> None:
    d = ps.definition(ps.STAFF_BREAKGLASS_MAX_MINUTES)
    if ok:
        registry.check_value(d, value)
    else:
        with pytest.raises(ServiceError) as err:
            registry.check_value(d, value)
        assert err.value.status_code == 422


@pytest.mark.parametrize(
    ("longest", "default", "expected"),
    [(60, 60, (60, 60)), (30, 60, (30, 30)), (30, 20, (30, 20)), (90, 90, (60, 60)), (5, 60, (15, 15))],
)
def test_the_default_never_passes_the_maximum(
    monkeypatch: pytest.MonkeyPatch, longest: int, default: int, expected: tuple[int, int]
) -> None:
    _settings(monkeypatch, longest=longest, default=default)
    assert (sessions.breakglass_max_minutes(), sessions.breakglass_default_minutes()) == expected


@pytest.mark.asyncio
async def test_a_longer_request_is_refused_and_names_the_maximum(monkeypatch: pytest.MonkeyPatch) -> None:
    _settings(monkeypatch, longest=30, default=60)
    conn = ScriptedConn()
    with pytest.raises(Invalid) as err:
        await _start(monkeypatch, conn, 31)
    assert err.value.status_code == 422
    assert err.value.body() == {
        "detail": "breakglass_minutes_over_max",
        "message": "emergency access can last 30 minutes at most",
        "minutes_max": 30,
    }
    assert conn.sql("INSERT INTO crm.support_session") == []


@pytest.mark.asyncio
async def test_a_request_at_the_maximum_starts(monkeypatch: pytest.MonkeyPatch) -> None:
    _settings(monkeypatch, longest=30, default=60)
    conn = ScriptedConn().on("INSERT INTO crm.support_session", OPEN_60)
    await _start(monkeypatch, conn, 30)
    [args] = conn.sql("INSERT INTO crm.support_session")
    assert args[-1] == 30


@pytest.mark.asyncio
async def test_an_open_session_keeps_its_end_time(monkeypatch: pytest.MonkeyPatch) -> None:
    _settings(monkeypatch, longest=15, default=15)
    conn = ScriptedConn().on("FROM crm.support_session WHERE status = 'active' AND kind = $1", OPEN_60)
    view = await _start(monkeypatch, conn, 60)
    assert view["expires_at"] == OPEN_60["expires_at"].isoformat()
    assert conn.sql("INSERT INTO crm.support_session") == []


@pytest.mark.asyncio
async def test_the_console_reads_the_setting(monkeypatch: pytest.MonkeyPatch) -> None:
    async def no_agencies(_pool: Any) -> list[Any]:
        return []

    monkeypatch.setattr(sessions.registry, "agencies", no_agencies)
    _settings(monkeypatch, longest=45, default=60)
    view = await sessions.breakglass_agencies(ScriptedConn(), OPS)  # type: ignore[arg-type]
    assert (view["minutes_min"], view["minutes_max"], view["minutes_default"]) == (15, 45, 45)
