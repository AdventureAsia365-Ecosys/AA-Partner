"""AA-1390 — the switch and the limits of the counts relay (``app.workqueue_relay_settings``): the five settings have
the bounds of the code, the relay is off when in doubt and outside Dev, a stored limit is clamped."""

from __future__ import annotations

import contextlib
from typing import Any

import pytest

from app import platform_settings as ps
from app import workqueue_relay_settings as rs
from app.auth import workqueue_guard as wg

ON = rs.RelayValues(True, 60, 900, 2000, 8)


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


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


@pytest.mark.asyncio
async def test_a_stored_switch_that_is_not_a_bool_is_off_not_the_default(monkeypatch) -> None:
    monkeypatch.setenv("ENVIRONMENT", "dev")
    reader = type(ps.READER)(ps.load_definitions(), key_prefix="crm.", schema="crm", clock=Clock())
    monkeypatch.setattr(ps, "READER", reader)
    pool = _Pool()
    row = {
        "key": ps.WORKQUEUE_RELAY_ENABLED,
        "value_text": '"off"',
        "tenant_id": None,
        "version": 2,
        "effective_from": None,
    }
    pool.rows = [row]
    reader.install(pool)
    assert (await rs.current("dev")).enabled is False
