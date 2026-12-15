"""The integration bootstrap refuses a local cluster that AA-Booking's bootstrap already set up (lesson S296).

Two lanes ran the Booking and the Partner integration tests on one local Postgres: each bootstrap rewrote the shared
role ``booking`` (Partner sets it NOLOGIN), so the other app's tests broke. The guard is the refusal itself; CI starts a
fresh container per job and never meets it.
"""

from __future__ import annotations

import asyncio
import inspect

import pytest

from tests.integration import bootstrap_roles


class _FakeConn:
    def __init__(self, *, booking_login: bool | None, databases: tuple[str, ...] = ()) -> None:
        self._booking_login = booking_login
        self._databases = databases

    async def fetchval(self, query: str, *args: object) -> object:
        assert "rolcanlogin" in query and args == ("booking",)
        return self._booking_login

    async def fetch(self, query: str, *args: object) -> list[dict[str, str]]:
        assert "pg_database" in query
        wanted = args[0]
        return [{"datname": name} for name in self._databases if name in wanted]


def test_refuses_a_cluster_where_booking_can_log_in() -> None:
    with pytest.raises(SystemExit, match="this cluster serves the other app's tests; use a separate cluster"):
        asyncio.run(bootstrap_roles.refuse_shared_cluster(_FakeConn(booking_login=True)))


def test_refuses_a_cluster_with_the_booking_test_database() -> None:
    with pytest.raises(SystemExit, match="database booking_ci exists"):
        asyncio.run(bootstrap_roles.refuse_shared_cluster(_FakeConn(booking_login=False, databases=("booking_ci",))))


def test_passes_a_fresh_cluster() -> None:
    asyncio.run(bootstrap_roles.refuse_shared_cluster(_FakeConn(booking_login=None, databases=("crm_ci",))))


def test_passes_a_rerun_on_its_own_cluster() -> None:
    # Partner's own bootstrap leaves booking NOLOGIN, so running it again on the same cluster stays allowed.
    assert asyncio.run(bootstrap_roles.foreign_app_marks(_FakeConn(booking_login=False))) == []


def test_bootstrap_checks_before_touching_any_role() -> None:
    source = inspect.getsource(bootstrap_roles.bootstrap)
    assert 0 < source.index("await refuse_shared_cluster(conn)") < source.index("await _ensure_role(")
