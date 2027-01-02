"""AA-1390 — GET /crm/staff/v1/today/peers: the relay that asks CIS and Booking for the signed-in AA staff member's
counts with the person's own access token (root ADR 0025 decision 6; relay tests 2, 5, 6, 7, 10 and 11 of 6.9). Port
of the AA-Booking test of the same name.

- who may be asked for: another client, the self-service scope, no verified token and the switch give their state with
  ZERO calls, also when the person's own answer is in the cache;
- where the token comes from: the STAFF class guard only, and only for a request it let through;
- what goes out: exactly Authorization, Accept and a constant User-Agent (Sentry on), no query, no redirect
  followed, no cookie;
- what each answer becomes, the cache rules, the limits; log lines without token, name, e-mail or count.
httpx MockTransport, a fake clock, local RSA keys: no network."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from typing import Any
from unittest.mock import patch

import httpx
import pytest
import sentry_sdk
from fastapi import HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials
from fastapi.testclient import TestClient

from app import platform_settings as ps
from app import workqueue_peers as wp
from app import workqueue_relay_settings as rs
from app.auth import admin_mfa, e2e_staff, route_guard
from app.auth import workqueue_guard as wg
from app.auth.identity_config import AGENCY, OPS, ROUTE_CLASSES, STAFF
from app.auth.identity_verifier import Principal
from app.main import create_app
from app.observability import sentry
from app.routers import staff_today_peers
from app.routers import workqueue as serve
from app.settings import SettingsError, load_settings
from tests.tokens import CIS_ADMIN_CLIENT, CRM_STAFF_CLIENT, WORKFORCE_ISSUER, LocalPools

ROOT = Path(__file__).resolve().parents[3]
PATH = "/crm/staff/v1/today/peers"
ORIGIN = "https://api-cis.lumiguides.it.com"
BOOKING_ORIGIN = "https://api-booking.lumiguides.it.com"
CIS_URL = ORIGIN + "/workqueue/v1/counts"
BOOKING_URL = BOOKING_ORIGIN + "/booking/workqueue/v1/counts"
EMAIL = "quynh@example.test"
ON = rs.RelayValues(True, 60, 900, 2000, 8)
POOLS = LocalPools()
SETTINGS = POOLS.settings()


def queue(key: str = "review_waiting", counted: Any = 7, **extra: Any) -> dict[str, Any]:
    band = {**wp.BOOKING.queues, **wp.CIS.queues}.get(key, "do")
    return {"key": key, "band": band, "counted": counted, "late": None, "due_today": None, "available": True, **extra}


def counts(*queues: dict[str, Any], access: str = "granted", **extra: Any) -> dict[str, Any]:
    return {
        "contract": "workqueue.counts.v1",
        "app": "cis",
        "checked_at": "2026-12-29T01:12:00Z",
        "access": access,
        "queues": list(queues),
        **extra,
    }


class FakePeer:
    """A serve route: answers ``self.answer`` (a body, a (status, body, headers) or a handler), keeps requests."""

    def __init__(self, answer: Any = None) -> None:
        self.answer = counts(queue()) if answer is None else answer
        self.requests: list[httpx.Request] = []

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        answer = self.answer
        if isinstance(answer, Exception):
            raise answer
        if callable(answer):
            return await answer(request)
        status, body, headers = answer if isinstance(answer, tuple) else (200, answer, {})
        if isinstance(body, dict):
            return httpx.Response(status, json=body, headers=headers)
        return httpx.Response(status, content=body, headers=headers)


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def make_relay(peer: Any, clock: Callable[[], float] | None = None, **settings: Any) -> wp.Relay:
    """A relay that asks CIS only (Booking without an origin), unless ``settings`` names one."""
    values = {"workqueue_peer_cis_origin": ORIGIN, "workqueue_peer_booking_origin": "", **settings}
    return wp.Relay(replace(SETTINGS, **values), transport=httpx.MockTransport(peer), clock=clock or Clock())


def session(sub: str = "sub-a", amr: tuple[str, ...] = ("pwd", "otp"), **claims: Any) -> tuple[Principal, str]:
    client = claims.pop("client_id", CRM_STAFF_CLIENT)
    token = POOLS.workforce.token(client, ["crm-ops"], sub=sub, email=EMAIL, amr=list(amr), **claims)
    return Principal(WORKFORCE_ISSUER, sub, client, ("crm-ops",), EMAIL, None, sub), token


async def cis(relay: wp.Relay, who: Any = None, values: rs.RelayValues = ON) -> wp.PeerCounts:
    out = await relay.fetch_peers(session() if who is None else who, values)
    assert [p.app for p in out.peers] == ["cis", "booking"]
    return out.peers[0]


def counted(p: wp.PeerCounts) -> dict[str, int | None]:
    return {q.key: q.counted for q in p.queues}


# ── the registry ──────────────────────────────────────────────────────────────────────────────────────────────


def test_the_peer_keys_are_the_registry_blocks() -> None:
    apps = json.loads((ROOT / "docs/contracts/rules/workqueue.registry.v1.json").read_text())["apps"]
    for peer in wp.PEERS:
        assert list(peer.queues.items()) == [(k, q["band"]) for k, q in apps[peer.app]["queues"].items()]
    assert {p.app for p in wp.PEERS} | {serve.APP} == set(apps)


# ── zero calls, also with a warm cache ────────────────────────────────────────────────────────────────────────

SCOPE = "openid aws.cognito.signin.user.admin"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("who", "values", "state"),
    [
        ({"client_id": CIS_ADMIN_CLIENT}, ON, "unavailable"),
        ({"scope": SCOPE}, ON, "unavailable"),
        ({"scope": ["openid"]}, ON, "unavailable"),
        (None, ON, "unavailable"),
        ({}, replace(ON, enabled=False), "disabled"),
        (None, replace(ON, enabled=False), "disabled"),
    ],
    ids=["other_client", "admin_scope", "odd_scope", "no_token", "relay_off", "relay_off_no_token"],
)
async def test_nothing_is_sent_and_no_kept_count_is_shown(who, values, state) -> None:
    peer = FakePeer()
    relay = make_relay(peer, workqueue_peer_booking_origin=BOOKING_ORIGIN)
    refused = None if who is None else session(**who)
    for warm in (False, True):
        if warm:
            assert (await cis(relay)).state == "ok" and len(peer.requests) == 2
        out = (await relay.fetch_peers(refused, values)).peers
        assert out == [wp.PeerCounts(app=app, state=state) for app in ("cis", "booking")]
        assert len(peer.requests) == 2 * int(warm)


@pytest.mark.asyncio
async def test_an_unconfigured_crm_staff_client_sends_nothing() -> None:
    peer = FakePeer()
    relay = make_relay(peer, cognito_crm_staff_client_id="")
    assert (await cis(relay, session())).state == "unavailable" and peer.requests == []


@pytest.mark.asyncio
async def test_no_origin_is_unavailable_without_a_call() -> None:
    peer = FakePeer()
    assert (await cis(make_relay(peer, workqueue_peer_cis_origin=""))).state == "unavailable" and peer.requests == []


# ── the two peers ─────────────────────────────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_both_apps_are_asked_together_and_one_failure_leaves_the_other() -> None:
    both_in = asyncio.Event()

    async def answer(request: httpx.Request) -> httpx.Response:
        if len(peer.requests) == 2:
            both_in.set()
        await asyncio.wait_for(both_in.wait(), 1)  # neither waits for the other's answer
        if request.url.host == "api-cis.lumiguides.it.com":
            return httpx.Response(500)
        return httpx.Response(
            200, json=counts(queue("supplier_bills_to_pay", 2), queue("my_open_cases", 0), app="booking")
        )

    peer = FakePeer(answer)
    relay = make_relay(peer, workqueue_peer_booking_origin=BOOKING_ORIGIN)
    who = session()
    first, second = (await relay.fetch_peers(who, ON)).peers
    assert {str(r.url) for r in peer.requests} == {CIS_URL, BOOKING_URL}
    assert {r.headers["authorization"] for r in peer.requests} == {f"Bearer {who[1]}"}
    assert first == wp.PeerCounts(app="cis", state="unavailable")
    assert (second.state, counted(second)) == ("ok", {"my_open_cases": 0, "supplier_bills_to_pay": 2})


@pytest.mark.asyncio
async def test_an_answer_of_the_other_app_is_refused() -> None:
    relay = make_relay(FakePeer(), workqueue_peer_booking_origin=BOOKING_ORIGIN)  # always says app=cis
    first, second = (await relay.fetch_peers(session(), ON)).peers
    assert (first.state, second) == ("ok", wp.PeerCounts(app="booking", state="unavailable"))


# ── what goes out ─────────────────────────────────────────────────────────────────────────────────────────────


class _Capture(sentry_sdk.transport.Transport):
    def capture_envelope(self, envelope: Any) -> None:
        pass


@pytest.mark.asyncio
async def test_exactly_three_headers_leave_with_sentry_on() -> None:
    who = session()
    peer = FakePeer((200, counts(queue()), {"Set-Cookie": "track=1; Domain=lumiguides.it.com; Path=/"}))
    clock = Clock()
    settings = replace(
        SETTINGS, environment="dev", db_ssl="require", sentry_dsn="https://public@o1.ingest.example.test/1"
    )
    real_init = sentry_sdk.init
    with patch("sentry_sdk.init", lambda **kw: real_init(**{**kw, "traces_sample_rate": 1.0}, transport=_Capture)):
        assert sentry.init_sentry(settings)
    try:
        assert sentry_sdk.get_client().get_integration("httpx") is not None  # it starts by itself
        with sentry_sdk.start_transaction(name="today"):
            relay = make_relay(peer, clock)
            await cis(relay, who)
            clock.now += 61  # a second call: a cookie the peer set must not come back
            await cis(relay, who)
    finally:
        sentry_sdk.get_client().close()
        real_init()  # back to a disabled client for the rest of the run
    assert len(peer.requests) == 2
    for request in peer.requests:
        assert (request.method, str(request.url), request.content) == ("GET", CIS_URL, b"")
        assert dict(request.headers) == {
            "host": "api-cis.lumiguides.it.com",
            "authorization": f"Bearer {who[1]}",
            "accept": "application/json",
            # Required: the web ACL of the peer's API blocks a request without one (AWSManagedRulesCommonRuleSet,
            # sub-rule NoUserAgent_HEADER) with a 403 before the app sees it. MockTransport has no web ACL.
            "user-agent": "aa-crm-relay",
        }


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [301, 302, 303, 307, 308])
async def test_a_redirect_is_refused(status: int) -> None:
    peer = FakePeer((status, b"", {"Location": "https://elsewhere.example.test/"}))
    assert (await cis(make_relay(peer))).state == "unavailable"
    assert [str(r.url) for r in peer.requests] == [CIS_URL]


@pytest.mark.asyncio
async def test_the_environment_adds_no_proxy_and_no_netrc(monkeypatch) -> None:
    monkeypatch.setenv("HTTPS_PROXY", "http://proxy.example.test:3128")
    relay = make_relay(FakePeer())
    await cis(relay)
    assert relay._client is not None and relay._client.trust_env is False and relay._client._mounts == {}
    await relay.aclose()
    assert relay._client is None


# ── what each answer becomes ──────────────────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_a_good_answer_is_kept_for_the_fresh_window() -> None:
    peer, clock = FakePeer(counts(queue("content_to_publish", 0), queue("review_waiting", 4))), Clock()
    relay = make_relay(peer, clock)
    first = await cis(relay)
    assert (first.state, first.age_s, counted(first)) == ("ok", 0, {"review_waiting": 4, "content_to_publish": 0})
    assert [q.key for q in first.queues] == ["review_waiting", "content_to_publish"]  # the registry's order
    clock.now += 59
    again = await cis(relay)
    assert (again.state, again.age_s, len(peer.requests)) == ("ok", 59, 1)
    assert again.checked_at == first.checked_at and first.checked_at.tzinfo is not None
    clock.now += 1
    assert (await cis(relay)).age_s == 0 and len(peer.requests) == 2
    clock.now += 11
    await cis(relay, values=replace(ON, fresh_s=10))  # the setting in force decides, also for a kept answer
    assert len(peer.requests) == 3


@pytest.mark.asyncio
@pytest.mark.parametrize("hole", [{"counted": None}, {"available": False}, {"available": False, "counted": None}])
async def test_a_queue_without_a_number_is_partial_never_zero(hole: dict[str, Any]) -> None:
    peer = FakePeer(counts(queue("review_waiting", 4), queue("supply_drafts", **{"counted": 9, **hole})))
    relay = make_relay(peer)
    out = await cis(relay)
    assert out.state == "partial" and counted(out) == {"review_waiting": 4, "supply_drafts": None}
    assert [q.available for q in out.queues] == [True, False]
    assert await cis(relay) == out and len(peer.requests) == 1


BAD = {
    "timeout": httpx.ReadTimeout("slow"),
    "network": httpx.ConnectError("no route"),
    "odd_error": RuntimeError("boom"),
    "500": (500, {"detail": "x"}, {}),
    "503": (503, {"detail": "unavailable"}, {}),
    "503_list": (503, b"[]", {}),
    "503_html": (503, b"<html></html>", {}),
    "404": (404, {"detail": "Not Found"}, {}),
    "302": (302, b"", {"Location": CIS_URL}),
    "204": (204, b"", {}),
    "html": (200, b"<html><body>Sign in</body></html>", {"Content-Type": "text/html"}),
    "empty": (200, b"", {}),
    "nan": (200, json.dumps(counts(queue(counted=float("nan")))).encode(), {}),
    "infinity": (200, json.dumps(counts(queue(counted=float("inf")))).encode(), {}),
    "fraction": counts(queue(counted=1.5)),
    "float": counts(queue(counted=3.0)),
    "text": counts(queue(counted="3")),
    "bool": counts(queue(counted=True)),
    "negative": counts(queue(counted=-1)),
    "too_big": counts(queue(counted=100_001)),
    "late_too_big": counts(queue(late=100_001)),
    "missing_field": counts({"key": "review_waiting", "band": "decide", "counted": 1}),
    "odd_available": counts(queue(available="yes")),
    "duplicate": counts(queue(counted=1), queue(counted=2)),
    "too_many": counts(*[queue(f"made_up_{n}") for n in range(65)]),
    "other_app": counts(queue(), app="booking"),
    "other_contract": counts(queue(), contract="workqueue.counts.v2"),
    "odd_access": counts(queue(), access="admin"),
    "odd_time": counts(queue(), checked_at="soon"),
    "list": (200, b"[]", {}),
    "deep": (200, b"[" * 60_000, {}),
    "too_long": counts(queue(), note="x" * 70_000),
    "encoded": (200, b"x", {"Content-Encoding": "br"}),
}


@pytest.mark.asyncio
@pytest.mark.parametrize("bad", list(BAD))
async def test_a_failure_shows_the_last_counts_as_stale_then_unavailable(bad: str) -> None:
    peer, clock = FakePeer(BAD[bad]), Clock()
    relay = make_relay(peer, clock)
    assert await cis(relay) == wp.PeerCounts(app="cis", state="unavailable")  # nothing kept: no number at all
    peer.answer = counts(queue(counted=7))
    good = await cis(relay)
    assert good.state == "ok" and len(peer.requests) == 2  # the failure itself was not kept
    peer.answer = BAD[bad]
    clock.now += 900
    old = await cis(relay)
    assert (old.state, old.age_s, counted(old)) == ("stale", 900, {"review_waiting": 7})
    assert old.checked_at == good.checked_at
    clock.now += 1  # the age runs from the last good answer, not from the last try
    assert await cis(relay) == wp.PeerCounts(app="cis", state="unavailable")
    assert len(peer.requests) == 4


@pytest.mark.asyncio
async def test_stale_max_zero_never_shows_an_old_count() -> None:
    peer, clock = FakePeer(), Clock()
    relay, values = make_relay(peer, clock), replace(ON, stale_max_s=0)
    await cis(relay, values=values)
    peer.answer, clock.now = BAD["500"], clock.now + 61
    assert (await cis(relay, values=values)).state == "unavailable"


@pytest.mark.asyncio
@pytest.mark.parametrize("answer", [(401, {}, {}), (403, {}, {}), (503, {"detail": "workqueue_disabled"}, {})])
async def test_a_refusal_or_the_serve_switch_drops_the_kept_counts(answer: Any) -> None:
    peer, clock = FakePeer(), Clock()
    relay = make_relay(peer, clock)
    await cis(relay)
    peer.answer, clock.now = answer, clock.now + 61
    assert await cis(relay) == wp.PeerCounts(app="cis", state="unavailable")
    peer.answer = BAD["500"]
    assert (await cis(relay)).state == "unavailable"  # dropped: a later failure has nothing to show as stale


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("header", "wait"),
    [("5", 5), ("0", 1), ("60", 60), ("99999", 60), ("9" * 5000, 60), ("-1", 60), ("²", 60), (None, 60),
     ("Wed, 30 Dec 2026 00:00:00 GMT", 60)],
)  # fmt: skip
async def test_rate_limited_waits_for_retry_after(header: str | None, wait: int) -> None:
    peer, clock = FakePeer(), Clock()
    relay = make_relay(peer, clock)
    await cis(relay)
    headers = {} if header is None else {"Retry-After": header.encode()}
    peer.answer, clock.now = (429, {"detail": "rate_limited"}, headers), clock.now + 100
    first = await cis(relay)
    assert (first.state, first.age_s, counted(first)) == ("rate_limited", 100, {"review_waiting": 7})
    clock.now += wait - 0.5
    assert (await cis(relay)).state == "rate_limited" and len(peer.requests) == 2  # no call while told to wait
    peer.answer, clock.now = counts(queue(counted=1)), clock.now + 1
    assert counted(await cis(relay)) == {"review_waiting": 1} and len(peer.requests) == 3


@pytest.mark.asyncio
async def test_rate_limited_without_a_young_count_has_no_number() -> None:
    peer, clock = FakePeer((429, {}, {"Retry-After": "60"})), Clock()
    relay = make_relay(peer, clock)
    assert await cis(relay) == wp.PeerCounts(app="cis", state="rate_limited") == await cis(relay)
    assert len(peer.requests) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("access", ["none", "link_required", "mfa_required"])
async def test_an_access_state_is_kept_without_counts(access: str) -> None:
    peer, clock = FakePeer(), Clock()
    relay = make_relay(peer, clock)
    await cis(relay)
    peer.answer, clock.now = counts(queue(counted=9), access=access), clock.now + 61
    out = await cis(relay)
    assert (out.state, out.queues) == (access, [])
    assert (await cis(relay)).state == access and len(peer.requests) == 2  # one call per fresh window
    peer.answer, clock.now = BAD["500"], clock.now + 61
    assert await cis(relay) == wp.PeerCounts(app="cis", state="unavailable")  # the old counts are gone


@pytest.mark.asyncio
async def test_unknown_keys_and_fields_are_dropped_and_logged_without_their_text(caplog) -> None:
    peer = FakePeer(counts(queue(counted=2, title="Secret Tour"), queue("made_up_key", 5), owner_name="Secret Person"))
    with caplog.at_level(logging.DEBUG):
        out = await cis(make_relay(peer))
    assert out.state == "ok" and counted(out) == {"review_waiting": 2}
    assert "unknown_queues=1 unknown_fields=2" in caplog.text
    assert "Secret" not in caplog.text + out.model_dump_json() and "made_up_key" not in caplog.text


# ── who shares an answer ──────────────────────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_another_person_or_other_factors_never_share_an_answer() -> None:
    peer = FakePeer()
    relay = make_relay(peer)
    people = [
        session("sub-a", ("pwd", "otp")),
        session("sub-a", ("email_otp",)),
        session("sub-a", ()),
        session("sub-b", ("pwd", "otp")),
    ]
    await asyncio.gather(*(cis(relay, who) for who in people))  # together: no shared call either
    assert [r.headers["authorization"] for r in peer.requests] == [f"Bearer {token}" for _, token in people]
    await cis(relay, session("sub-a", ("otp", "pwd"), exp_in=800))  # a renewed token, the same person and factors
    assert len(peer.requests) == 4


def test_an_e2e_identity_has_its_own_key() -> None:
    principal, token = session()
    e2e = replace(principal, email=e2e_staff.E2E_CRM_STAFF_EMAIL)
    keys = [wp.caller_or_refusal(SETTINGS, (p, token)) for p in (principal, e2e)]
    assert all(isinstance(k, wp._Caller) for k in keys) and keys[0].identity != keys[1].identity
    assert token not in repr(keys[0])


@pytest.mark.asyncio
async def test_loads_that_arrive_together_share_one_call_and_survive_a_closed_browser() -> None:
    gate = asyncio.Event()

    async def held(_: httpx.Request) -> httpx.Response:
        await gate.wait()
        return httpx.Response(200, json=counts(queue()))

    peer = FakePeer(held)
    relay = make_relay(peer)
    loads = [asyncio.create_task(cis(relay)) for _ in range(5)]
    await asyncio.sleep(0.01)
    loads[0].cancel()  # the one that started the call goes away
    gate.set()
    done = await asyncio.gather(*loads, return_exceptions=True)
    assert isinstance(done[0], asyncio.CancelledError) and [p.state for p in done[1:]] == ["ok"] * 4
    assert len(peer.requests) == 1 and relay._flights == {}


@pytest.mark.asyncio
async def test_the_cache_is_bounded(monkeypatch) -> None:
    monkeypatch.setattr(wp, "MAX_ENTRIES", 3)
    peer = FakePeer()
    relay = make_relay(peer)
    for n in range(5):
        await cis(relay, session(f"sub-{n}"))
    assert len(relay._entries) == 3 and {k[2] for k in relay._entries} == {"sub-2", "sub-3", "sub-4"}


# ── limits ────────────────────────────────────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
@pytest.mark.parametrize("limit", [8, 3])
async def test_fifty_people_at_once_stay_within_the_limit(limit: int) -> None:
    out, most = 0, 0

    async def slow(_: httpx.Request) -> httpx.Response:
        nonlocal out, most
        out += 1
        most = max(most, out)
        await asyncio.sleep(0.005)
        out -= 1
        return httpx.Response(200, json=counts(queue()))

    peer = FakePeer(slow)
    relay, values = make_relay(peer), replace(ON, max_parallel=limit)
    people = [session(f"sub-{n}") for n in range(50)]
    got = await asyncio.gather(*(cis(relay, who, values=values) for who in people))
    assert [p.state for p in got] == ["ok"] * 50 and (most, len(peer.requests)) == (limit, 50)


class Drip(httpx.AsyncByteStream):
    """A body that never ends: each byte arrives in time, the whole never does."""

    async def __aiter__(self):
        while True:
            await asyncio.sleep(0.02)
            yield b" "


@pytest.mark.asyncio
async def test_a_slow_body_and_the_wait_for_a_slot_stop_at_the_total_limit(caplog) -> None:
    async def drip(_: httpx.Request) -> httpx.Response:
        return httpx.Response(200, stream=Drip())

    peer = FakePeer(drip)
    relay, values = make_relay(peer), replace(ON, timeout_ms=500, max_parallel=1)
    loop = asyncio.get_running_loop()
    started = loop.time()
    with caplog.at_level(logging.INFO):
        got = await asyncio.gather(*(cis(relay, session(f"sub-{n}"), values=values) for n in range(3)))
    assert [p.state for p in got] == ["unavailable"] * 3
    assert 0.4 < loop.time() - started < 1.4  # the waiting ones did not get a limit of their own after the first
    assert caplog.text.count("reason=timeout") == 3


# ── logs ──────────────────────────────────────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_the_log_line_holds_no_token_name_email_count_or_body(caplog) -> None:
    who = session()
    peer, clock = FakePeer(counts(queue(counted=73_519))), Clock()
    relay = make_relay(peer, clock)
    with caplog.at_level(logging.DEBUG):
        await cis(relay, who)
        for answer in (httpx.ConnectError(who[1]), (401, {"detail": "body text"}, {}), (200, b"body text", {})):
            peer.answer, clock.now = answer, clock.now + 61
            await cis(relay, who)
        await cis(relay, session(scope=SCOPE))
    lines = [r.getMessage() for r in caplog.records if r.name == wp.__name__ and "app=cis" in r.getMessage()]
    assert "workqueue_peer_read app=cis state=ok status=200 reason=- " in lines[0]
    assert "queues=1 stale=False sub=sub-a" in lines[0]
    assert "state=stale status=- reason=ConnectError" in lines[1] and "stale=True" in lines[1]
    assert "state=unavailable status=401 reason=refused" in lines[2]
    assert "status=200 reason=bad_body_not_json" in lines[3]
    assert "workqueue_peer_not_asked app=cis state=unavailable reason=self_service_scope" in lines[4]
    for secret in (who[1], who[1].split(".")[2], "Bearer", EMAIL, "73519", "body text"):
        assert secret not in caplog.text


# ── origins ───────────────────────────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("name", ["workqueue_peer_cis_origin", "workqueue_peer_booking_origin"])
@pytest.mark.parametrize(
    "origin",
    [
        "http://api-cis.lumiguides.it.com",
        "https://api-cis.lumiguides.it.com/",
        "https://api-cis.lumiguides.it.com/x",
        "https://api-cis.lumiguides.it.com:8443",
        "https://api-cis.lumiguides.it.com?x=1",
        "https://api-cis.lumiguides.it.com#x",
        "https://api-cis.lumiguides.it.com\n",
        "https://user@api-cis.lumiguides.it.com",
        "https://api-cis.lumiguides.it.com@evil.example",
        "https://api-cis.lumiguides.it.com.evil.example",
        "https://evil.example/.lumiguides.it.com",
        "https://evillumiguides.it.com",
        "https://lumiguides.it.com",
        "https://api-cis-lumiguides-it-com",
        "api-cis.lumiguides.it.com",
    ],
)
def test_a_bad_origin_stops_start_up(name: str, origin: str) -> None:
    with pytest.raises(SettingsError, match=name.upper()):
        replace(SETTINGS, **{name: origin})


def test_a_bad_origin_in_the_environment_stops_load_settings() -> None:
    with pytest.raises(SettingsError, match="WORKQUEUE_PEER_CIS_ORIGIN"):
        load_settings({"ENVIRONMENT": "dev", "WORKQUEUE_PEER_CIS_ORIGIN": "https://evil.example"})


@pytest.mark.parametrize(
    ("environment", "expected"),
    [
        ("dev", (ORIGIN, BOOKING_ORIGIN)),
        ("test", (ORIGIN, BOOKING_ORIGIN)),
        ("local", (ORIGIN, BOOKING_ORIGIN)),
        ("prod", ("", "")),
        ("stg", ("", "")),
    ],
)
def test_the_origins_have_defaults_in_dev_only(environment: str, expected: tuple[str, str]) -> None:
    s = load_settings({"ENVIRONMENT": environment})
    assert (s.workqueue_peer_cis_origin, s.workqueue_peer_booking_origin) == expected
    named = load_settings({"ENVIRONMENT": environment, "WORKQUEUE_PEER_CIS_ORIGIN": "https://cis2.lumiguides.it.com"})
    assert named.workqueue_peer_cis_origin == "https://cis2.lumiguides.it.com"


# ── the route, through the real class guard ───────────────────────────────────────────────────────────────────


def _app(peer: Any) -> TestClient:
    settings = replace(SETTINGS, workqueue_peer_cis_origin=ORIGIN, workqueue_peer_booking_origin=BOOKING_ORIGIN)
    relay = wp.Relay(settings, transport=httpx.MockTransport(peer))
    return TestClient(create_app(settings, verifier=POOLS.verifier(settings), workqueue_relay=relay))


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


@pytest.mark.parametrize("group", ["crm-ops", "crm-support"])
def test_a_staff_member_of_either_group_gets_the_counts_with_the_token_of_this_request(group: str) -> None:
    async def answer(request: httpx.Request) -> httpx.Response:
        if request.url.host.startswith("api-cis"):
            return httpx.Response(200, json=counts(queue()))
        return httpx.Response(200, json=counts(access="none", app="booking"))

    peer = FakePeer(answer)
    token = POOLS.crm_staff([group], amr=["pwd", "otp"])
    with _app(peer) as c:
        r = c.get(PATH, headers=_auth(token))
        relay = c.app.state.workqueue_relay
        assert relay._client is not None
    assert relay._client is None  # closed with the app
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    first, second = r.json()["peers"]
    assert set(first) == {"app", "state", "checked_at", "age_s", "queues"}
    assert (first["app"], first["state"], first["queues"]) == ("cis", "ok", [queue()])
    assert (second["app"], second["state"], second["queues"]) == ("booking", "none", [])
    assert [x.headers["authorization"] for x in peer.requests] == [f"Bearer {token}"] * 2


def test_a_query_string_never_reaches_a_peer() -> None:
    peer = FakePeer()
    with _app(peer) as c:
        r = c.get(PATH + "?origin=https://evil.example&app=x", headers=_auth(POOLS.crm_staff(amr=["pwd", "otp"])))
        assert r.status_code == 200
    assert {str(r.url) for r in peer.requests} == {CIS_URL, BOOKING_URL}


def test_a_request_the_guard_refuses_sends_nothing() -> None:
    peer = FakePeer()
    with _app(peer) as c:
        assert c.get(PATH).status_code == 401
        for token, status in (
            ("not.a.token", 401),
            (POOLS.crm_staff(exp_in=-60), 401),
            (POOLS.cis_admin(["cis-admin", "crm-ops"]), 403),
            (POOLS.booking_staff(["crm-ops"]), 403),
            (POOLS.breakglass(), 403),
            (POOLS.partner_web(), 403),
            (POOLS.crm_staff(["cis-admin"]), 403),
        ):
            assert c.get(PATH, headers=_auth(token)).status_code == status
    assert peer.requests == []


def test_a_self_service_scope_token_sends_nothing_after_the_persons_own_load() -> None:
    peer = FakePeer()
    with _app(peer) as c:
        assert c.get(PATH, headers=_auth(POOLS.crm_staff())).json()["peers"][0]["state"] == "ok"
        r = c.get(PATH, headers=_auth(POOLS.crm_staff(scope=SCOPE)))
    empty = {"state": "unavailable", "checked_at": None, "age_s": None, "queues": []}
    assert r.json()["peers"] == [{"app": "cis", **empty}, {"app": "booking", **empty}]
    assert len(peer.requests) == 2


def test_the_token_never_comes_from_the_raw_header() -> None:
    """A route reached without the guard's verified pair (here: the guard replaced) sends nothing."""
    peer = FakePeer()
    c = _app(peer)
    guard = next(d.dependency for d in staff_today_peers.router.dependencies if d.dependency.route_class is STAFF)
    c.app.dependency_overrides[guard] = lambda: None
    with c:
        r = c.get(PATH, headers=_auth(POOLS.crm_staff()))
    assert [p["state"] for p in r.json()["peers"]] == ["unavailable"] * 2 and peer.requests == []


def test_the_switch_off_sends_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    async def aget(key: str) -> Any:
        return False if key == ps.WORKQUEUE_RELAY_ENABLED else ps.get(key)

    monkeypatch.setattr(ps, "aget", aget)
    peer = FakePeer()
    with _app(peer) as c:
        r = c.get(PATH, headers=_auth(POOLS.crm_staff()))
    assert [p["state"] for p in r.json()["peers"]] == ["disabled"] * 2 and peer.requests == []


# ── request.state.workforce: the staff class only, never a refused request ────────────────────────────────────


async def _guarded(route_class: Any, token: str, **settings: Any) -> Any:
    """The request state after the class guard ran on ``token`` (the refusal kept on ``state.refused``)."""
    pools_settings = POOLS.settings(**settings)
    app = create_app(pools_settings, verifier=POOLS.verifier(pools_settings))
    request = Request({"type": "http", "method": "GET", "path": "/", "headers": [], "query_string": b"", "app": app})
    try:
        await route_guard.guard_for(route_class)(
            request, HTTPAuthorizationCredentials(scheme="Bearer", credentials=token)
        )
    except HTTPException as exc:
        request.state.refused = exc.detail
    return request.state


@pytest.mark.asyncio
async def test_only_the_staff_class_keeps_the_verified_token() -> None:
    token = POOLS.crm_staff(amr=["pwd", "otp"])
    state = await _guarded(STAFF, token)
    principal, kept = state.workforce
    assert (principal.client_id, kept) == (CRM_STAFF_CLIENT, token)
    assert token not in repr(state.caller)  # the caller every route reads still holds no token
    for route_class, other in ((AGENCY, POOLS.partner_web()), (OPS, POOLS.cis_admin(amr=["pwd", "otp"]))):
        state = await _guarded(route_class, other)
        assert state.caller.route_class == route_class.name and not hasattr(state, "workforce")
    assert {rc.name for rc in ROUTE_CLASSES} == {"agency", "ops", "staff", "workqueue"}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "refused", ["missing_group", "wrong_audience", "invalid_token", "e2e_read_only", "mfa_required"]
)
async def test_a_refused_request_keeps_no_token(refused: str, monkeypatch: pytest.MonkeyPatch) -> None:
    token, settings = POOLS.crm_staff(), {}
    if refused == "missing_group":
        token = POOLS.crm_staff(["cis-support"])
    elif refused == "wrong_audience":
        token = POOLS.cis_admin(["crm-ops"])
    elif refused == "invalid_token":
        token = POOLS.crm_staff(exp_in=-60)
    elif refused == "e2e_read_only":  # the Dev-only identity outside Dev: refused after the group check
        monkeypatch.setattr(route_guard, "_environment", lambda _request: "prod")
        token = POOLS.crm_staff(email=e2e_staff.E2E_CRM_STAFF_EMAIL)
    else:  # the last check of the guard for this class
        monkeypatch.setattr(admin_mfa, "required", lambda: True)
    state = await _guarded(STAFF, token, **settings)
    assert state.refused == refused and not hasattr(state, "workforce")


# ── the settings ──────────────────────────────────────────────────────────────────────────────────────────────

KEYS = {
    ps.WORKQUEUE_RELAY_ENABLED: ("bool", None, None, True),
    ps.WORKQUEUE_RELAY_FRESH_S: ("int", 10, 300, 60),
    ps.WORKQUEUE_RELAY_STALE_MAX_S: ("int", 0, 900, 900),
    ps.WORKQUEUE_RELAY_TIMEOUT_MS: ("int", 500, 3000, 2000),
    ps.WORKQUEUE_RELAY_MAX_PARALLEL: ("int", 1, 32, 8),
}


def _serve(monkeypatch: pytest.MonkeyPatch, **values: Any) -> None:
    async def aget(key: str) -> Any:
        value = values.get(key.rsplit(".", 1)[1].removeprefix("relay_"), KEYS[key][3])
        if isinstance(value, Exception):
            raise value
        return value

    monkeypatch.setattr(ps, "aget", aget)


def test_the_five_settings_have_the_code_bounds() -> None:
    for key, expected in KEYS.items():
        d = ps.definition(key)
        assert (d.value_type, d.min_value, d.max_value, d.default_value) == expected, key
        assert (d.approval, d.tenant_scoped, d.env_override) == ("single", False, None), key
    assert [KEYS[k][1:] for k in list(KEYS)[1:]] == [rs.FRESH_S, rs.STALE_MAX_S, rs.TIMEOUT_MS, rs.MAX_PARALLEL]


@pytest.mark.asyncio
async def test_the_seeded_values_are_in_force_in_dev() -> None:
    assert await rs.current("dev") == ON


@pytest.mark.asyncio
@pytest.mark.parametrize("environment", ["prod", "stg", "", "dev2"])
async def test_the_relay_is_off_outside_dev_until_phase_b(environment: str, monkeypatch) -> None:
    assert (await rs.current(environment)).enabled is False
    monkeypatch.setattr(wg, "PHASE_B_LIVE", True)
    assert (await rs.current(environment)).enabled is True


@pytest.mark.asyncio
@pytest.mark.parametrize("value", [False, None, "true", 1, KeyError("unknown")])
async def test_anything_but_a_real_true_is_off(value: Any, monkeypatch) -> None:
    _serve(monkeypatch, enabled=value)
    assert (await rs.current("dev")).enabled is False


@pytest.mark.asyncio
async def test_the_limits_are_clamped_whatever_is_stored(monkeypatch) -> None:
    _serve(monkeypatch, fresh_s=1, stale_max_s=5000, timeout_ms=99_999, max_parallel=0)
    assert await rs.current("dev") == rs.RelayValues(True, 10, 900, 3000, 1)
    _serve(monkeypatch, fresh_s=None, stale_max_s=True, timeout_ms="x", max_parallel=float("inf"))
    assert await rs.current("dev") == ON


class _Pool:
    """A pool whose settings read answers ``rows`` or raises."""

    def __init__(self) -> None:
        self.rows: Any = []

    @contextlib.asynccontextmanager
    async def acquire(self) -> Any:
        yield self

    async def fetch(self, *_: Any) -> Any:
        if isinstance(self.rows, Exception):
            raise self.rows
        return self.rows


@pytest.mark.asyncio
async def test_off_until_the_database_was_read_and_after_a_failed_read(monkeypatch) -> None:
    monkeypatch.setenv("ENVIRONMENT", "dev")
    now = Clock()
    definitions = ps.load_definitions()
    reader = type(ps.READER)(definitions, key_prefix="crm.", schema="crm", clock=now)
    monkeypatch.setattr(ps, "READER", reader)
    assert (await rs.current("dev")).enabled is False  # never read: the compiled default is only a guess
    pool = _Pool()
    reader.install(pool)
    assert (await rs.current("dev")).enabled is True
    pool.rows, now.now = ConnectionError("gone"), now.now + 31
    assert (await rs.current("dev")).enabled is False  # the last good snapshot may hide an "off"
    assert (await rs.current("dev")).enabled is False  # also inside the window before the next try
    pool.rows, now.now = [], now.now + 31
    assert (await rs.current("dev")).enabled is True
