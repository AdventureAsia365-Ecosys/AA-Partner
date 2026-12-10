"""AA-1011 part 3: the calendar push job (:mod:`app.calendar.push`), the connection service
(:mod:`app.calendar.connections`) and the routes, on scripted SQL and a fake calendar client (no network). The real
SQL, the vault, RLS and the token removal run on PostgreSQL in tests/integration/test_aa1011_calendar_db.py."""

from __future__ import annotations

import datetime as dt
import json
import logging
import uuid
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app import platform_settings as ps
from app.calendar import connections, oauth_sync, push
from app.calendar.oauth_sync import PushEvent, RemoteEvent
from app.errors import Conflict, Forbidden, NotFound
from app.jobs.payload_guard import check_payload
from app.jobs.queue import Job
from app.mail.providers import AuthRevoked, Rejected, Transient
from app.mail.providers.http import HttpClient, HttpResponse
from app.mail.state import MailRuntime
from app.main import create_app
from app.routers import calendar as router
from tests.tokens import LocalPools
from tests.unit.fakes import ScriptedConn
from tests.unit.mail_fakes import MailVault, secret_blob
from tests.unit.slice_fakes import MEMBER, OTHER_MEMBER, TENANT, fake_tx, system_ctx, tenant_ctx
from tests.unit.test_aa1011_calendar_oauth import Script

CONN = uuid.UUID("00000000-0000-4000-8000-00000000c011")
CRED = uuid.UUID("00000000-0000-4000-8000-00000000c012")
TRIP = "00000000-0000-4000-8000-00000000a001"
NOW = dt.datetime(2030, 3, 10, 3, 0, tzinfo=dt.UTC)
REFRESH = "rt-secret-value-0001"


def _event(key: str, day: dt.date = dt.date(2030, 3, 20)) -> PushEvent:
    return PushEvent(key, "Departure", "d", True, day, None, None, "UTC")


# ── plan ─────────────────────────────────────────────────────────────────────────────────────────


def test_plan_creates_updates_and_deletes() -> None:
    keep, change, new = _event("departure-a"), _event("departure-b"), _event("task-c")
    remote = [
        RemoteEvent("r1", "departure-a", keep.digest()),
        RemoteEvent("r2", "departure-b", "old"),
        RemoteEvent("r3", "task-gone", "x"),
        RemoteEvent("r4", "departure-a", keep.digest()),  # a second copy of one key
    ]
    got = push.plan([keep, change, new], remote)
    assert [e.key for e in got.creates] == ["task-c"]
    assert got.updates == [("r2", change)]
    assert [r.event_id for r in got.deletes] == ["r3", "r4"] and got.size == 4


def test_to_push_writes_a_readable_title_and_links_back() -> None:
    tz = dt.UTC
    departure = {"kind": "departure", "id": f"departure-{TRIP}", "date": dt.date(2030, 3, 20), "all_day": True,
                 "trip_id": TRIP, "title": "Lotus coast, 5 nights", "travellers": 3}  # fmt: skip
    pushed = push.to_push(departure, tz, "https://portal.test")
    assert pushed.summary == "Departure: Lotus coast, 5 nights (3 travellers)"
    assert pushed.description == f"Open in the CRM: https://portal.test/pipeline/{TRIP}"
    at = dt.datetime(2030, 3, 20, 9, tzinfo=tz)
    task = {"kind": "task", "id": "task-1", "date": at.date(), "starts_at": at, "all_day": False, "trip_id": None,
            "task_kind": "collect_deposit"}  # fmt: skip
    pushed = push.to_push(task, tz, "https://portal.test")
    assert pushed.summary == "Task: Collect deposit" and pushed.ends_at == at + dt.timedelta(minutes=15)
    assert pushed.description == "Open in the CRM: https://portal.test/tasks"
    assert push.to_push(task, tz, "").description == "From your partner CRM"
    vi = push.to_push(departure, tz, "https://portal.test", locale="vi")
    assert vi.summary == "Khởi hành: Lotus coast, 5 nights (3 khách)" and vi.description.startswith("Mở trong CRM: ")


# ── sync_connection ──────────────────────────────────────────────────────────────────────────────


class FakeCalendar:
    def __init__(self, remote: list[RemoteEvent] | None = None, error: Exception | None = None,
                 rotated: dict[str, Any] | None = None, configured: bool = True) -> None:  # fmt: skip
        self.remote = remote or []
        self.error = error
        self.rotated = rotated
        self.configured = configured
        self.calls: list[tuple[str, Any]] = []
        self.revoked: list[dict[str, Any]] = []

    async def access_token(self, secret: dict[str, Any]) -> tuple[str, dict[str, Any] | None]:
        self.calls.append(("token", secret["refresh_token"]))
        return "at", self.rotated

    async def list_ours(self, token: str, connection_id: Any, since: Any, until: Any) -> list[RemoteEvent]:
        self.calls.append(("list", (since is None, until is None)))
        if self.error:
            raise self.error
        return list(self.remote)

    async def create(self, token: str, connection_id: Any, event: PushEvent) -> str:
        self.calls.append(("create", event.key))
        return "new"

    async def update(self, token: str, connection_id: Any, external: str, event: PushEvent) -> None:
        self.calls.append(("update", external))

    async def delete(self, token: str, external: str) -> None:
        self.calls.append(("delete", external))

    async def revoke(self, secret: dict[str, Any]) -> bool:  # a tripwire: the push must never call it (S294 review)
        self.revoked.append(secret)
        return True


def _row(status: str = "active", member_active: bool = True, scope: str = "mine") -> dict[str, Any]:
    return {"calendar_connection_id": CONN, "member_id": MEMBER, "provider": "google", "scope": scope,
            "status": status, "credential_id": CRED, "member_active": member_active,
            "secret_enc": secret_blob(refresh_token=REFRESH, address="lan@example.test")}  # fmt: skip


def _setup(monkeypatch: pytest.MonkeyPatch, row: dict[str, Any] | None, items: list[dict[str, Any]] | None = None):  # noqa: ANN202
    conn = ScriptedConn()
    conn.on("JOIN crm.integration_credential ic", row)
    conn.on("SELECT coalesce((SELECT timezone", "UTC")
    monkeypatch.setattr(push, "system_tx", fake_tx(system_ctx(conn)))
    monkeypatch.setattr(push, "Vault", lambda keys, ctx: MailVault())
    seen: dict[str, Any] = {}

    async def fake_events(ctx: Any, *, start: dt.date, end: dt.date, member_id: Any, tz: Any) -> list[dict[str, Any]]:
        seen.update(start=start, end=end, member_id=member_id)
        return list(items or [])

    monkeypatch.setattr(push.calendar_events, "events", fake_events)
    return conn, seen


def _runtime(client: Any) -> push.Runtime:
    return push.Runtime(keys=object(), clients={"google": client}, web_origin="https://partner.test")  # type: ignore[arg-type]


DEPARTURE = {"kind": "departure", "id": f"departure-{TRIP}", "date": dt.date(2030, 3, 20), "all_day": True,
             "trip_id": TRIP, "title": "Lotus coast", "travellers": 2}  # fmt: skip
TASK_ID = "00000000-0000-4000-8000-00000000b001"
RETURN = {"kind": "return", "id": "return-a", "date": dt.date(2030, 3, 25), "all_day": True, "trip_id": TRIP}


@pytest.mark.asyncio
async def test_push_writes_the_missing_events_in_the_window_and_records_the_result(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    conn, seen = _setup(monkeypatch, _row(), [DEPARTURE, RETURN])
    client = FakeCalendar(
        remote=[RemoteEvent("r9", f"task-{TASK_ID}", "x"), RemoteEvent("r8", "legacy-key", "x")],
        rotated={"refresh_token": "rt-2", "address": "a"},
    )
    caplog.set_level(logging.DEBUG)
    out = await push.sync_connection(conn, _runtime(client), TENANT, CONN, now=NOW)  # type: ignore[arg-type]
    # ids, codes and counts only: a key of another shape is counted, never listed (S310)
    assert out == {"outcome": "pushed", "calendar_connection_id": str(CONN), "provider": "google",
                   "created_count": 1, "updated_count": 0, "deleted_count": 2, "left_count": 0,
                   "created_trip_ids": [TRIP], "deleted_task_ids": [TASK_ID]}  # fmt: skip
    check_payload(out)
    assert ("create", f"departure-{TRIP}") in client.calls and ("delete", "r9") in client.calls
    assert not any(c == ("create", "return-a") for c in client.calls)  # only departures and tasks
    assert seen == {"start": dt.date(2030, 3, 3), "end": dt.date(2030, 7, 8), "member_id": MEMBER}
    assert (
        conn.sql("UPDATE crm.integration_credential SET secret_enc")[0][1]
        == b"secret:" + b'{"refresh_token": "rt-2", "address": "a"}'
    )
    assert conn.sql("UPDATE crm.calendar_connection")[0] == (CONN, None, 1)
    assert REFRESH not in caplog.text and "rt-2" not in caplog.text
    assert "lan@example.test" not in json.dumps(out) + caplog.text and "Lotus" not in json.dumps(out) + caplog.text


@pytest.mark.asyncio
async def test_agency_scope_and_the_batch_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    items = [dict(DEPARTURE, id=f"departure-{i}") for i in range(5)]
    conn, seen = _setup(monkeypatch, _row(scope="agency"), items)
    real_get = ps.get
    monkeypatch.setattr(push.ps, "get", lambda key, *a: 2 if key == ps.CALENDAR_PUSH_BATCH_SIZE else real_get(key))
    out = await push.sync_connection(conn, _runtime(FakeCalendar()), TENANT, CONN, now=NOW)  # type: ignore[arg-type]
    assert out["created_count"] == 2 and out["left_count"] == 3 and seen["member_id"] is None


@pytest.mark.asyncio
async def test_a_disconnect_removes_every_event_and_deletes_the_token(monkeypatch: pytest.MonkeyPatch) -> None:
    conn, _ = _setup(monkeypatch, _row(status="revoked"))
    remote = [RemoteEvent(f"r{i}", f"task-{i}", "h") for i in range(5)]
    client = FakeCalendar(remote=remote)
    real_get = ps.get
    monkeypatch.setattr(push.ps, "get", lambda key, *a: 2 if key == ps.CALENDAR_PUSH_BATCH_SIZE else real_get(key))
    out = await push.sync_connection(conn, _runtime(client), TENANT, CONN, now=NOW)  # type: ignore[arg-type]
    assert out["outcome"] == "removed" and out["deleted_count"] == 5 and out["left_count"] == 0  # no batch cap
    assert ("list", (True, True)) in client.calls  # every date, not only the window
    assert client.revoked == []  # never at the provider: the OAuth client is the mailbox's too
    assert conn.sql("DELETE FROM crm.integration_credential") == [(CRED,)]


@pytest.mark.asyncio
async def test_a_google_disconnect_never_calls_the_revoke_endpoint(monkeypatch: pytest.MonkeyPatch) -> None:
    """Review fix (S294): a member whose Gmail mailbox and Google calendar share one Google account disconnects the
    calendar only. The real Google client on a scripted transport (any other request fails the test) refreshes the
    token, lists and deletes the event, and makes no call to Google's revoke endpoint, so the shared grant (and the
    mailbox) stays; the CRM's calendar credential row alone is deleted."""
    conn, _ = _setup(monkeypatch, _row(status="revoked"))
    script = Script([
        ("POST", "oauth2.googleapis.com/token", HttpResponse(200, b'{"access_token": "at-1", "expires_in": 3600}')),
        ("GET", "calendars/primary/events?", HttpResponse(200, json.dumps({"items": [
            {"id": "r1", "extendedProperties": {"private": {"aaCrmKey": "task-1", "aaCrmHash": "h"}}}]}).encode())),
        ("DELETE", "events/r1", HttpResponse(204, b"")),
    ])  # fmt: skip
    client = oauth_sync.GoogleCalendar(oauth_sync.CAL_GOOGLE, ("gid", "gs"), HttpClient(script))
    out = await push.sync_connection(conn, _runtime(client), TENANT, CONN, now=NOW)  # type: ignore[arg-type]
    assert out["outcome"] == "removed" and out["deleted_count"] == 1
    assert [r.method for r in script.requests] == ["POST", "GET", "DELETE"]
    assert not any("revoke" in r.url for r in script.requests) and script.answers == []
    assert conn.sql("DELETE FROM crm.integration_credential") == [(CRED,)]


@pytest.mark.asyncio
async def test_a_member_who_left_is_cleaned_up_like_a_disconnect(monkeypatch: pytest.MonkeyPatch) -> None:
    conn, _ = _setup(monkeypatch, _row(member_active=False))
    out = await push.sync_connection(conn, _runtime(FakeCalendar()), TENANT, CONN, now=NOW)  # type: ignore[arg-type]
    assert out["outcome"] == "removed" and conn.sql("DELETE FROM crm.integration_credential") == [(CRED,)]


@pytest.mark.asyncio
async def test_a_removal_retries_an_outage_until_its_last_attempt_then_deletes_the_token(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    conn, _ = _setup(monkeypatch, _row(status="revoked"))
    client = FakeCalendar(error=Transient("unreachable"), rotated={"refresh_token": "rt-9", "address": "a"})
    with pytest.raises(Transient):
        await push.sync_connection(conn, _runtime(client), TENANT, CONN, now=NOW, final_attempt=False)  # type: ignore[arg-type]
    assert conn.sql("DELETE FROM crm.integration_credential") == []
    assert conn.sql("UPDATE crm.integration_credential SET secret_enc")  # the rotated token is kept for the retry
    out = await push.sync_connection(conn, _runtime(client), TENANT, CONN, now=NOW, final_attempt=True)  # type: ignore[arg-type]
    assert out == {"outcome": "removed_with_error", "calendar_connection_id": str(CONN), "provider": "google",
                   "created_count": 0, "updated_count": 0, "deleted_count": 0,
                   "reason_code": "unreachable"}  # fmt: skip
    assert conn.sql("DELETE FROM crm.integration_credential") == [(CRED,)]
    conn2, _ = _setup(monkeypatch, _row(status="revoked"))
    out = await push.sync_connection(conn2, _runtime(FakeCalendar(error=AuthRevoked("auth_revoked"))), TENANT, CONN,
                                     now=NOW, final_attempt=False)  # type: ignore[arg-type]  # fmt: skip
    assert out["outcome"] == "removed_with_error" and conn2.sql("DELETE FROM crm.integration_credential") == [(CRED,)]


@pytest.mark.parametrize(
    ("error", "outcome", "code"),
    [
        (AuthRevoked("auth_revoked"), "auth_failed", "auth_revoked"),
        (AuthRevoked("permission_missing"), "auth_failed", "permission_missing"),
        (Transient("token_endpoint"), "failed", "unreachable"),
        (Rejected("provider_rejected"), "failed", "vendor_rejected"),
    ],
)
@pytest.mark.asyncio
async def test_a_refused_push_keeps_the_connection_with_its_failure_class(
    monkeypatch: pytest.MonkeyPatch, error: Exception, outcome: str, code: str
) -> None:
    conn, _ = _setup(monkeypatch, _row(), [DEPARTURE])
    out = await push.sync_connection(conn, _runtime(FakeCalendar(error=error)), TENANT, CONN, now=NOW)  # type: ignore[arg-type]
    assert out["outcome"] == outcome and out["reason_code"] == code and out["calendar_connection_id"] == str(CONN)
    assert conn.sql("UPDATE crm.calendar_connection")[0] == (CONN, code, None)
    assert conn.sql("DELETE FROM crm.integration_credential") == []


@pytest.mark.asyncio
async def test_a_403_records_the_provider_reason_in_the_result_and_the_log_never_the_message(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """S309: the first live push failed with a bare 403. The real Google client on a scripted transport: the result
    and the log name the reason code and the status; the token, the message and the address never appear."""
    conn, _ = _setup(monkeypatch, _row(), [DEPARTURE])
    leaky = {"error": {"code": 403, "message": "insufficient scopes for lan@example.test",
                       "errors": [{"reason": "insufficientPermissions", "message": "lan@example.test"}]}}  # fmt: skip
    script = Script([
        ("POST", "oauth2.googleapis.com/token", HttpResponse(200, b'{"access_token": "at-secret-1"}')),
        ("GET", "calendars/primary/events?", HttpResponse(403, json.dumps(leaky).encode())),
    ])  # fmt: skip
    client = oauth_sync.GoogleCalendar(oauth_sync.CAL_GOOGLE, ("gid", "gs"), HttpClient(script))
    caplog.set_level(logging.DEBUG)
    out = await push.sync_connection(conn, _runtime(client), TENANT, CONN, now=NOW)  # type: ignore[arg-type]
    assert out == {"outcome": "auth_failed", "calendar_connection_id": str(CONN), "provider": "google",
                   "created_count": 0, "updated_count": 0, "deleted_count": 0, "reason_code": "permission_missing",
                   "provider_reason": "insufficientPermissions", "provider_status": 403}  # fmt: skip
    check_payload(out, what="result")
    assert "provider_reason=insufficientPermissions" in caplog.text and "provider_status=403" in caplog.text
    text = json.dumps(out) + caplog.text
    assert "lan@example.test" not in text and "at-secret-1" not in text and REFRESH not in text
    assert "insufficient scopes" not in text
    assert conn.sql("UPDATE crm.calendar_connection")[0] == (CONN, "permission_missing", None)


@pytest.mark.parametrize(
    ("token", "outcome", "code", "reason"),
    [
        (HttpResponse(400, b'{"error": "invalid_grant", "error_description": "lan@example.test"}'), "auth_failed",
         "auth_revoked", "invalid_grant"),
        (HttpResponse(401, b'{"error": "invalid_client"}'), "failed", "vendor_rejected", "invalid_client"),
        (HttpResponse(400, b'{"error": "unauthorized_client"}'), "failed", "vendor_rejected", "unauthorized_client"),
    ],
)  # fmt: skip
@pytest.mark.asyncio
async def test_a_refused_token_refresh_records_the_oauth_error_code(
    monkeypatch: pytest.MonkeyPatch, token: HttpResponse, outcome: str, code: str, reason: str
) -> None:
    """Review S310: the member's refused grant asks a reconnect (auth_revoked); AA's own client refused does not
    (vendor_rejected: the card asks only for auth_revoked / permission_missing)."""
    conn, _ = _setup(monkeypatch, _row(), [DEPARTURE])
    script = Script([("POST", "oauth2.googleapis.com/token", token)])
    client = oauth_sync.GoogleCalendar(oauth_sync.CAL_GOOGLE, ("gid", "gs"), HttpClient(script))
    out = await push.sync_connection(conn, _runtime(client), TENANT, CONN, now=NOW)  # type: ignore[arg-type]
    assert (out["outcome"], out["reason_code"], out["provider_reason"]) == (outcome, code, reason)
    assert out["provider_status"] == token.status and "example.test" not in json.dumps(out)
    check_payload(out, what="result")
    assert conn.sql("UPDATE crm.calendar_connection")[0] == (CONN, code, None)


@pytest.mark.asyncio
async def test_a_run_stopped_half_way_keeps_what_it_wrote_and_lists_at_most_the_cap(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    trips = [str(uuid.UUID(int=0xA000 + i)) for i in range(push.IDS_CAP + 10)]
    items = [dict(DEPARTURE, id=f"departure-{t}", trip_id=t) for t in trips]
    conn, _ = _setup(monkeypatch, _row(), items)
    out = await push.sync_connection(conn, _runtime(FakeCalendar()), TENANT, CONN, now=NOW)  # type: ignore[arg-type]
    assert out["created_count"] == len(trips) and out["created_trip_ids"] == trips[: push.IDS_CAP]
    check_payload(out, what="result")

    class FailsOnUpdate(FakeCalendar):
        async def update(self, token: str, connection_id: Any, external: str, event: PushEvent) -> None:
            raise Transient("unreachable", provider_reason="backendError", provider_status=503)

    conn, _ = _setup(monkeypatch, _row(), [DEPARTURE, dict(DEPARTURE, id=f"departure-{trips[0]}", trip_id=trips[0])])
    client = FailsOnUpdate(remote=[RemoteEvent("r1", f"departure-{trips[0]}", "stale")])
    out = await push.sync_connection(conn, _runtime(client), TENANT, CONN, now=NOW)  # type: ignore[arg-type]
    assert out["outcome"] == "failed" and out["created_trip_ids"] == [TRIP] and out["created_count"] == 1
    assert (out["reason_code"], out["provider_reason"], out["provider_status"]) == ("unreachable", "backendError", 503)


@pytest.mark.asyncio
async def test_the_sweep_counts_failure_classes_and_names_the_failed_connections(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    second = uuid.UUID(int=8)

    async def fake_sync(pool: Any, runtime: Any, tenant: Any, connection: Any, *, now: Any, final_attempt: bool = True):  # noqa: ANN202
        if connection == CONN:
            return {"outcome": "pushed", "provider": "google", "created_count": 2, "updated_count": 1,
                    "deleted_count": 0, "created_trip_ids": [TRIP]}  # fmt: skip
        return {"outcome": "auth_failed", "provider": "google", "reason_code": "permission_missing",
                "provider_reason": "insufficientPermissions", "provider_status": 403}  # fmt: skip

    class Agency:
        tenant_id = TENANT

    async def agencies(pool: Any) -> list[Any]:
        return [Agency()]

    async def ids(pool: Any, tenant: Any) -> list[uuid.UUID]:
        return [CONN, second]

    monkeypatch.setattr(push, "sync_connection", fake_sync)
    monkeypatch.setattr(push.registry, "agencies", agencies)
    monkeypatch.setattr(push, "_connections", ids)
    out = await push.build_handler(_runtime(FakeCalendar()))(object(), _job({"purpose": "slot_schedule"}))  # type: ignore[arg-type]
    assert out == {"status": "ok", "auth_failed_count": 1, "pushed_count": 1, "created_count": 2, "updated_count": 1,
                   "deleted_count": 0, "reason_permission_missing_count": 1, "error_count": 0, "reason_code": None,
                   "provider_reason": "insufficientPermissions",
                   "failed_calendar_connection_ids": [str(second)]}  # fmt: skip
    check_payload(out, what="result")


@pytest.mark.asyncio
async def test_gone_and_not_configured(monkeypatch: pytest.MonkeyPatch) -> None:
    conn, _ = _setup(monkeypatch, None)
    assert await push.sync_connection(conn, _runtime(FakeCalendar()), TENANT, CONN, now=NOW) == {"outcome": "gone"}  # type: ignore[arg-type]
    conn, _ = _setup(monkeypatch, _row())
    off = FakeCalendar(configured=False)
    assert (await push.sync_connection(conn, _runtime(off), TENANT, CONN, now=NOW))["outcome"] == "not_configured"  # type: ignore[arg-type]
    conn, _ = _setup(monkeypatch, _row(status="revoked"))
    out = await push.sync_connection(conn, _runtime(off), TENANT, CONN, now=NOW)  # type: ignore[arg-type]
    assert out["outcome"] == "removed_not_configured" and conn.sql("DELETE FROM crm.integration_credential")


# ── the handler, the queue rows, the schedule ────────────────────────────────────────────────────


def _job(payload: dict[str, Any], attempt: int = 1, max_attempts: int = 3) -> Job:
    return Job(id="1", kind="crm_calendar_push", payload=payload, attempt=attempt, max_attempts=max_attempts)


@pytest.mark.asyncio
async def test_handler_runs_one_connection_or_sweeps_every_agency(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[Any, ...]] = []

    async def fake_sync(pool: Any, runtime: Any, tenant: Any, connection: Any, *, now: Any, final_attempt: bool = True):  # noqa: ANN202
        calls.append((tenant, connection, final_attempt))
        if connection == CONN:
            return {"outcome": "pushed"}
        if connection == CRED:
            raise Forbidden("tenant_locked")
        raise RuntimeError("boom")

    monkeypatch.setattr(push, "sync_connection", fake_sync)
    handler = push.build_handler(_runtime(FakeCalendar()))
    one = {"tenant_id": str(TENANT), "calendar_connection_id": str(CONN), "mode": "connect"}
    got = await handler(object(), _job(one, attempt=3))  # type: ignore[arg-type]
    assert got == {"status": "ok", "calendar_connection_id": str(CONN), "outcome": "pushed"}
    check_payload(got, what="result")  # S310: the worker's guard failed every connect / disconnect row on "outcome"
    assert calls[-1] == (TENANT, CONN, True)
    locked = dict(one, calendar_connection_id=str(CRED))
    assert (await handler(object(), _job(locked)))["outcome"] == "skipped_agency"  # type: ignore[arg-type]

    class Agency:
        tenant_id = TENANT

    async def agencies(pool: Any) -> list[Any]:
        return [Agency(), type("Gone", (), {"tenant_id": uuid.uuid4()})()]

    async def ids(pool: Any, tenant: Any) -> list[uuid.UUID]:
        if tenant != TENANT:
            raise NotFound("tenant_not_found")
        return [CONN, CRED, uuid.UUID(int=7)]

    monkeypatch.setattr(push.registry, "agencies", agencies)
    monkeypatch.setattr(push, "_connections", ids)
    out = await handler(object(), _job({"purpose": "slot_schedule"}, max_attempts=1))  # type: ignore[arg-type]
    assert out == {"status": "partial", "pushed_count": 1, "skipped_agency_count": 1, "created_count": 0,
                   "updated_count": 0, "deleted_count": 0, "error_count": 1, "reason_code": "RuntimeError",
                   "provider_reason": None, "failed_calendar_connection_ids": [str(uuid.UUID(int=7))]}  # fmt: skip
    check_payload(out)
    assert await push.build_handler(push.Runtime(keys=None, clients={}))(object(), _job({})) == {  # type: ignore[arg-type]
        "status": "not_configured"
    }


@pytest.mark.asyncio
async def test_queue_rows_hold_ids_only_and_the_slot_is_queued_once() -> None:
    conn = ScriptedConn()
    await push.enqueue_connection(conn, TENANT, CONN, "disconnect")
    (kind, payload, key, attempts, by, _delay) = conn.sql("INSERT INTO crm.job")[0]
    assert kind == "crm_calendar_push" and key.startswith(f"crm_calendar_push:{CONN}:disconnect:")
    assert attempts == ps.get(ps.CALENDAR_PUSH_MAX_ATTEMPTS) == 3 and "secret" not in payload
    with pytest.raises(ValueError):
        await push.enqueue_connection(conn, TENANT, CONN, "sync")
    hook = push.HourlyCalendarPush(lambda: NOW)
    await hook(conn)  # type: ignore[arg-type]
    assert await hook(conn) is None  # type: ignore[arg-type]
    slots = [args for args in conn.sql("INSERT INTO crm.job") if args[2].startswith("crm_calendar_push:slot:")]
    assert len(slots) == 1 and slots[0][3] == 1


# ── the connection service ───────────────────────────────────────────────────────────────────────

ROW = {"calendar_connection_id": CONN, "member_id": MEMBER, "provider": "google", "scope": "mine", "status": "active",
       "address_enc": b"enc:calendar_connection.address_enc:lan@example.test", "failure_class": None,
       "last_sync_at": NOW, "last_ok_at": NOW, "event_count": 4, "revoked_at": None, "created_at": NOW}  # fmt: skip


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ["owner", "agent"])
async def test_view_never_returns_a_token(role: str) -> None:
    conn = ScriptedConn().on("WHERE c.member_id = $1", [ROW])
    ctx = tenant_ctx(conn, role=role, member=OTHER_MEMBER)
    out = await connections.view(ctx, MailVault(), {"google": FakeCalendar()})
    # Only the caller's own connections, the owner included (the read stays open after the CRM plan ended, AA-1189 D6).
    assert conn.sql("WHERE c.member_id = $1") == [(OTHER_MEMBER,)]
    assert out["providers"] == {"google": True, "microsoft": False} and out["kinds"] == ["departure", "task"]
    (item,) = out["connections"]
    assert item["address"] == "lan@example.test" and item["event_count"] == 4
    assert not any("secret" in k or k.endswith("_enc") for k in item)


@pytest.mark.asyncio
async def test_connect_seals_the_token_and_queues_a_push() -> None:
    conn = ScriptedConn().on("WHERE c.calendar_connection_id = $1", ROW)
    ctx = tenant_ctx(conn, role="agent")
    out = await connections.connect(ctx, MailVault(), provider="google", scope="mine",
                                    secret={"refresh_token": REFRESH, "address": "Lan@Example.test"})  # fmt: skip
    (cred_id, provider, member, sealed) = conn.sql("INSERT INTO crm.integration_credential")[0]
    assert provider == "google_calendar" and member == MEMBER and sealed.startswith(b"secret:")
    inserted = conn.sql("INSERT INTO crm.calendar_connection")[0]
    assert inserted[2:5] == ("google", "mine", cred_id) and b"lan@example.test" in inserted[5]
    assert conn.sql("INSERT INTO crm.job")[0][0] == "crm_calendar_push"
    assert out["connection"]["calendar_connection_id"] == str(CONN)
    assert [a.action for a in ctx.audit_events] == ["calendar_connect"]


@pytest.mark.asyncio
async def test_reconnect_reuses_the_rows_and_a_pending_disconnect_is_409() -> None:
    conn = ScriptedConn().on("WHERE c.calendar_connection_id = $1", ROW)
    conn.on("WHERE member_id = $1 AND provider = $2", {"calendar_connection_id": CONN, "status": "active",
                                                        "credential_id": CRED})  # fmt: skip
    conn.on("SELECT integration_credential_id FROM crm.integration_credential", CRED)
    await connections.connect(tenant_ctx(conn), MailVault(), provider="google", scope="agency",
                              secret={"refresh_token": "rt-3", "address": "a@example.test"})  # fmt: skip
    assert conn.sql("UPDATE crm.integration_credential")[0][0] == CRED
    assert conn.sql("UPDATE crm.calendar_connection SET scope")[0][:2] == (CONN, "agency")
    assert conn.sql("INSERT INTO crm.calendar_connection") == []
    revoked = {"calendar_connection_id": CONN, "status": "revoked", "credential_id": CRED}
    pending = ScriptedConn().on("WHERE member_id = $1 AND provider = $2", revoked)
    with pytest.raises(Conflict, match="cleaned up"):
        await connections.connect(tenant_ctx(pending), MailVault(), provider="google", scope="mine",
                                  secret={"refresh_token": "x", "address": "a@example.test"})  # fmt: skip


@pytest.mark.asyncio
async def test_disconnect_own_or_owner_only() -> None:
    conn = ScriptedConn().on("WHERE c.calendar_connection_id = $1", dict(ROW, status="revoked"))
    conn.on("FOR UPDATE", {"member_id": MEMBER, "status": "active"})
    ctx = tenant_ctx(conn, role="agent")
    out = await connections.disconnect(ctx, MailVault(), CONN)
    assert out["connection"]["status"] == "revoked"
    assert conn.sql("SET status = 'revoked'")[0] == (CONN, f"member:{MEMBER}")
    assert conn.sql("INSERT INTO crm.job")[0][1].count("disconnect") == 1
    other = ScriptedConn().on("FOR UPDATE", {"member_id": MEMBER, "status": "active"})
    with pytest.raises(Forbidden):
        await connections.disconnect(tenant_ctx(other, role="agent", member=OTHER_MEMBER), MailVault(), CONN)
    owner = ScriptedConn().on("FOR UPDATE", {"member_id": MEMBER, "status": "active"}).on(
        "WHERE c.calendar_connection_id = $1", ROW)  # fmt: skip
    await connections.disconnect(tenant_ctx(owner, role="owner", member=OTHER_MEMBER), MailVault(), CONN)
    assert owner.sql("SET status = 'revoked'")
    with pytest.raises(NotFound):
        await connections.disconnect(tenant_ctx(ScriptedConn()), MailVault(), CONN)


# ── routes ───────────────────────────────────────────────────────────────────────────────────────


@pytest.fixture(scope="module")
def pools() -> LocalPools:
    return LocalPools()


async def _pool(_request: Any) -> object:
    return object()


def test_routes_reach_their_helpers(pools: LocalPools, monkeypatch: pytest.MonkeyPatch) -> None:
    settings = pools.settings()
    runtime = MailRuntime(keys=object(), calendars={"google": FakeCalendar()})  # type: ignore[arg-type]
    app = create_app(settings, verifier=pools.verifier(settings), keys=object(), mail_runtime=runtime)
    monkeypatch.setattr(router, "request_pool", _pool)
    monkeypatch.setattr(router, "tenant_tx", fake_tx(tenant_ctx(ScriptedConn(), role="assistant")))
    monkeypatch.setattr(router, "Vault", lambda keys, ctx: MailVault())
    monkeypatch.setattr(router, "require_keys", lambda keys: keys)
    calls: list[str] = []
    starts: list[tuple[Any, ...]] = []

    def stub(name: str) -> Any:
        async def fn(*args: Any, **kwargs: Any) -> Any:
            calls.append(name)
            if name == "start":
                starts.append(args[-3:])
            if name == "complete":
                return oauth_sync.Completed("google", "mine", {"refresh_token": "x", "address": "a@example.test"})
            return {"ok": name}

        return fn

    for module, name in ((connections, "view"), (connections, "connect"), (connections, "disconnect"),
                         (oauth_sync, "start"), (oauth_sync, "complete")):  # fmt: skip
        monkeypatch.setattr(module, name, stub(name))
    headers = {"Authorization": f"Bearer {pools.partner_web()}", "X-AA-Tenant-Id": str(TENANT)}
    with TestClient(app) as client:
        assert client.get("/crm/v1/calendar/connections", headers=headers).json() == {"ok": "view"}
        body = {"provider": "google", "scope": "mine"}
        assert client.post("/crm/v1/calendar/connections/oauth/start", json=body, headers=headers).status_code == 200
        done = client.post("/crm/v1/calendar/connections/oauth/complete", json={"code": "c", "state": "cal.x"},
                           headers=headers)  # fmt: skip
        assert done.status_code == 201 and done.json() == {"ok": "connect"}
        assert client.post(f"/crm/v1/calendar/connections/{CONN}/disconnect", headers=headers).status_code == 200
        bad = client.post("/crm/v1/calendar/connections/oauth/start", json={"provider": "apple"}, headers=headers)
        assert bad.status_code == 422
        # S310: the CRM's Settings > Your calendar asks the consent to come back to the CRM.
        crm = {"provider": "google", "scope": "mine", "return_to": "crm"}
        assert client.post("/crm/v1/calendar/connections/oauth/start", json=crm, headers=headers).status_code == 200
        elsewhere = {"provider": "google", "return_to": "https://evil.example.test"}
        refused = client.post("/crm/v1/calendar/connections/oauth/start", json=elsewhere, headers=headers)
        assert refused.status_code == 422
    assert calls == ["view", "start", "complete", "connect", "disconnect", "start"]
    assert starts == [("google", "mine", "studio"), ("google", "mine", "crm")]
