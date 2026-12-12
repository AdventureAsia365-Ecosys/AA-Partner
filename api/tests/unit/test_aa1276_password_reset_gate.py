"""AA-1276 (root ADR 0006f amendment A2): the throttle of the CRM web's own "Forgot password" page.

``POST /crm/public/v1/password-reset/attempt`` answers 200 while the step may run and 429 ``rate_limited`` once the
e-mail address digest used its hour for that step (crm-106 setting, per hour). The per-visitor limit (the other
crm-106 setting) is counted by the web, never here (AA-1276 review: behind the web's NAT every visitor is one address
here): every answer states its value in ``X-CRM-Reset-Visitor-Limit`` and the API counts no client address, so many
visitors never share one bucket. The answer never depends on an account (the API never looks one up), and the log
line names the step and the limit, never the key. No database, no Cognito. Invented values only.
"""

from __future__ import annotations

import hashlib
import logging
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app import platform_settings as ps
from app.main import create_app
from app.ratelimit import FixedWindowLimiter
from app.routers import password_reset
from tests.tokens import LocalPools

URL = "/crm/public/v1/password-reset/attempt"
KEY_A = hashlib.sha256(b"lan@saffron-trails.example").hexdigest()
KEY_B = hashlib.sha256(b"minh@juniper-coast.example").hexdigest()
VIEWER_1 = {"CloudFront-Viewer-Address": "203.0.113.7:46532"}
VIEWER_2 = {"CloudFront-Viewer-Address": "198.51.100.9:51000"}


@pytest.fixture
def client() -> Iterator[tuple[TestClient, Any]]:
    pools = LocalPools()
    settings = pools.settings()
    app = create_app(settings, verifier=pools.verifier(settings), keys=object())
    with TestClient(app) as c:
        yield c, app


def _limits(app: Any, *, visitor: int, address: int) -> None:
    app.state.password_reset_visitor_limit = lambda: visitor
    app.state.password_reset_address_limiter = FixedWindowLimiter(address, window_s=password_reset.RESET_WINDOW_S)


def test_the_limits_read_the_two_settings(client: tuple[TestClient, Any]) -> None:
    c, app = client
    assert ps.RATE_RESET_PER_ADDRESS == "crm.rate.password_reset_per_address_per_hour"
    assert ps.RATE_RESET_PER_IP == "crm.rate.password_reset_per_ip_per_hour"
    assert (ps.get(ps.RATE_RESET_PER_ADDRESS), ps.get(ps.RATE_RESET_PER_IP)) == (5, 30)
    assert app.state.password_reset_address_limiter._limit == 5
    assert app.state.password_reset_address_limiter.window_s == 3600
    assert app.state.password_reset_visitor_limit() == 30
    res = c.post(URL, json={"step": "code", "address_key": KEY_A}, headers=VIEWER_1)
    assert res.headers["x-crm-reset-visitor-limit"] == "30"
    assert not hasattr(app.state, "password_reset_ip_limiter")


def test_allowed_steps_answer_ok_without_caching(client: tuple[TestClient, Any]) -> None:
    c, _ = client
    for step in ("code", "confirm"):
        res = c.post(URL, json={"step": step, "address_key": KEY_A}, headers=VIEWER_1)
        assert res.status_code == 200 and res.json() == {"ok": True}
        assert res.headers["cache-control"] == "no-store"


@pytest.mark.parametrize(
    "body",
    [
        {"step": "other", "address_key": KEY_A},
        {"step": "code", "address_key": KEY_A.upper()},
        {"step": "code", "address_key": "lan@saffron-trails.example"},
        {"step": "code"},
        {"step": "code", "address_key": KEY_A, "email": "lan@saffron-trails.example"},
    ],
)
def test_a_malformed_body_is_refused(client: tuple[TestClient, Any], body: dict[str, Any]) -> None:
    c, _ = client
    assert c.post(URL, json=body, headers=VIEWER_1).status_code == 422


def test_per_address_per_step(client: tuple[TestClient, Any], caplog: pytest.LogCaptureFixture) -> None:
    c, app = client
    _limits(app, visitor=100, address=2)
    for _ in range(2):
        assert c.post(URL, json={"step": "code", "address_key": KEY_A}, headers=VIEWER_1).status_code == 200
    with caplog.at_level(logging.INFO, logger="app.routers.password_reset"):
        refused = c.post(URL, json={"step": "code", "address_key": KEY_A}, headers=VIEWER_2)
    assert refused.status_code == 429 and refused.json()["detail"] == "rate_limited"
    assert refused.headers["retry-after"] == "3600"
    assert "step=code limit=address" in caplog.text and KEY_A not in caplog.text
    # The other step has its own bucket, and another address is not affected.
    assert c.post(URL, json={"step": "confirm", "address_key": KEY_A}, headers=VIEWER_1).status_code == 200
    assert c.post(URL, json={"step": "code", "address_key": KEY_B}, headers=VIEWER_1).status_code == 200


def test_no_client_address_is_counted_here_and_every_answer_states_the_visitor_limit(
    client: tuple[TestClient, Any],
) -> None:
    """The web relays every visitor from one NAT address: a per-address count here would make one bucket for all of
    them. Many steps from one address pass; the visitor limit travels in a header on 200 and 429 alike, read now."""
    c, app = client
    _limits(app, visitor=2, address=100)
    for i in range(40):
        res = c.post(URL, json={"step": "code" if i % 2 else "confirm", "address_key": KEY_B if i % 3 else KEY_A},
                     headers=VIEWER_1)  # fmt: skip
        assert res.status_code == 200 and res.headers["x-crm-reset-visitor-limit"] == "2"
    _limits(app, visitor=7, address=1)
    assert c.post(URL, json={"step": "code", "address_key": KEY_A}).headers["x-crm-reset-visitor-limit"] == "7"
    refused = c.post(URL, json={"step": "code", "address_key": KEY_A})
    assert refused.status_code == 429 and refused.headers["x-crm-reset-visitor-limit"] == "7"
    assert refused.headers["cache-control"] == "no-store"


def test_zero_turns_a_limit_off(client: tuple[TestClient, Any]) -> None:
    c, app = client
    _limits(app, visitor=0, address=0)
    for _ in range(40):
        res = c.post(URL, json={"step": "code", "address_key": KEY_A}, headers=VIEWER_1)
        assert res.status_code == 200 and res.headers["x-crm-reset-visitor-limit"] == "0"
