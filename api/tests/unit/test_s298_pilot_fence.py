"""S298 (AA-1054 follow-up, root ADR 0006a A15): the CIS pilot fence in the CRM API.

The CRM reads ``cis.platform.pilot_e2e_fence`` over catalog.http.v1 1.6 (``GET /catalog/v1/pilot-fence``) and the
class guard refuses a WORKFORCE token of the E2E mailbox domain with 403 ``e2e_pilot_fence`` while it is on and 403
``e2e_pilot_fence_unknown`` while it is unknown or unreadable (fail closed). Real staff never read it. No DB, no network
(a FakeCis answers); invented names only."""

from __future__ import annotations

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

from app.auth import e2e_staff, identity_config, pilot_fence
from app.auth.identity_config import OPS, STAFF
from app.auth.route_guard import Caller, class_router, current_caller
from app.catalog.client import CatalogClient, CatalogUnavailable
from app.main import create_app
from tests.aa_fakes import FakeCis, catalog_config
from tests.tokens import LocalPools

E2E = e2e_staff.E2E_CRM_STAFF_EMAIL
REAL = "ops@example.test"


@pytest.fixture(scope="module")
def pools() -> LocalPools:
    return LocalPools()


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


# ── who counts ───────────────────────────────────────────────────────────────────────────────────────────────────


def test_every_address_of_the_e2e_domain_counts() -> None:
    for email in (E2E, e2e_staff.E2E_CIS_ADMIN_EMAIL, e2e_staff.E2E_CIS_CS_EMAIL, e2e_staff.E2E_OWNER_EMAIL,
                  " NEW-ONE@E2E-MAIL.LUMIGUIDES.IT.COM ", "x@e2e-mail.lumiguides.it.com"):  # fmt: skip
        assert pilot_fence.is_e2e_identity(email), email
    for email in (None, "", 7, REAL, "x@e2e-mail.lumiguides.it.com.evil.test", "x@sub.e2e-mail.lumiguides.it.com",
                  "e2e-mail.lumiguides.it.com"):  # fmt: skip
        assert not pilot_fence.is_e2e_identity(email), email


# ── the CIS read ─────────────────────────────────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
@pytest.mark.parametrize("state", ["on", "off", "unknown"])
async def test_the_client_reads_the_contract_answer(state: str) -> None:
    cis = FakeCis(pilot_fence={"state": state, "cache_s": 45})
    assert await CatalogClient(catalog_config(cis)).get_pilot_fence() == (state, 45)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "body",
    [
        {"state": "ON", "cache_s": 30},
        {"state": True, "cache_s": 30},
        {"state": "on", "cache_s": 0},
        {"state": "on", "cache_s": True},
        {"state": "on"},
        ["on"],
    ],  # fmt: skip
)
async def test_an_answer_outside_the_contract_is_unavailable(body: object) -> None:
    cis = FakeCis(pilot_fence=body)  # type: ignore[arg-type]
    with pytest.raises(CatalogUnavailable) as e:
        await CatalogClient(catalog_config(cis)).get_pilot_fence()
    assert e.value.error_class == "cis_contract"


@pytest.mark.asyncio
async def test_cis_down_is_unavailable() -> None:
    with pytest.raises(CatalogUnavailable):
        await CatalogClient(catalog_config(FakeCis(down=True))).get_pilot_fence()


# ── the process cache ────────────────────────────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
@pytest.mark.parametrize(("environment", "want"), [("test", "off"), ("local", "off"), ("dev", "unknown"),
                                                   ("prod", "unknown"), ("", "unknown")])  # fmt: skip
async def test_without_a_cis_client(environment: str, want: str) -> None:
    assert await pilot_fence.PilotFence(None, environment=environment).state() == want


@pytest.mark.asyncio
async def test_the_answer_is_kept_for_cache_s_then_read_again() -> None:
    cis, clock = FakeCis(pilot_fence={"state": "off", "cache_s": 30}), Clock()
    fence = pilot_fence.PilotFence(catalog_config(cis), environment="dev", clock=clock)
    assert await fence.state() == "off"
    cis.pilot_fence = {"state": "on", "cache_s": 30}
    clock.now += 29
    assert await fence.state() == "off" and cis.calls["pilot_fence"] == 1
    clock.now += 2
    assert await fence.state() == "on" and cis.calls["pilot_fence"] == 2


@pytest.mark.asyncio
async def test_a_failed_read_fails_closed_and_is_retried_later() -> None:
    cis, clock = FakeCis(pilot_fence={"state": "off", "cache_s": 30}), Clock()
    fence = pilot_fence.PilotFence(catalog_config(cis), environment="dev", clock=clock)
    assert await fence.state() == "off"
    cis.down = True
    clock.now += 31
    assert await fence.state() == "unknown"  # a confirmed off is not kept past its window
    cis.down = False
    clock.now += pilot_fence.RETRY_S - 1
    assert await fence.state() == "unknown" and cis.calls["pilot_fence"] == 1
    clock.now += 2
    assert await fence.state() == "off" and cis.calls["pilot_fence"] == 2


@pytest.mark.asyncio
async def test_an_app_without_a_reader() -> None:
    class State:
        pass

    state = State()
    assert await pilot_fence.current(state) == "unknown"
    state.settings = type("S", (), {"environment": "test"})()  # type: ignore[attr-defined]
    assert await pilot_fence.current(state) == "off"


# ── the class guard ──────────────────────────────────────────────────────────────────────────────────────────────


def _probe_app(pools: LocalPools, environment: str, cis: FakeCis | None) -> FastAPI:
    """One route per class (STAFF, OPS): the guard alone; ``cis`` None = an app with no CIS client."""
    settings = pools.settings(environment=environment, db_ssl="require")
    app = FastAPI()
    app.state.settings = settings
    app.state.verifier = pools.verifier(settings)
    app.state.identity = identity_config.identity_from_settings(settings)
    app.state.pilot_fence = pilot_fence.PilotFence(catalog_config(cis) if cis else None, environment=environment)
    for route_class in (STAFF, OPS):
        router = class_router(route_class)

        @router.get("/probe")
        async def probe(caller: Caller = Depends(current_caller)) -> dict[str, bool]:  # noqa: B008
            return {"ok": True}

        app.include_router(router)
    return app


def _get(c: TestClient, prefix: str, token: str):  # noqa: ANN202
    return c.get(f"{prefix}/probe", headers={"Authorization": f"Bearer {token}"})


@pytest.mark.parametrize(
    ("state", "want"),
    [("off", 200), ("on", "e2e_pilot_fence"), ("unknown", "e2e_pilot_fence_unknown")],
)  # fmt: skip
def test_the_guard_follows_the_switch_for_e2e_identities_only(pools: LocalPools, state: str, want: object) -> None:
    cis = FakeCis(pilot_fence={"state": state, "cache_s": 30})
    with TestClient(_probe_app(pools, "dev", cis)) as c:
        e2e = _get(c, STAFF.prefix, pools.crm_staff(["crm-ops", "crm-support"], email=E2E))
        admin = _get(c, OPS.prefix, pools.cis_admin(["cis-admin"], email=e2e_staff.E2E_CIS_ADMIN_EMAIL))
        for res in (e2e, admin):
            if want == 200:
                assert res.status_code == 200
            else:
                assert (res.status_code, res.json()["detail"]) == (403, want)
        reads = cis.calls["pilot_fence"]
        assert _get(c, STAFF.prefix, pools.crm_staff(["crm-ops"], email=REAL)).status_code == 200
        assert _get(c, OPS.prefix, pools.cis_admin(["cis-admin"], email=REAL)).status_code == 200
        assert cis.calls["pilot_fence"] == reads == 1  # real staff never read it; one read per cache window


def test_cis_unreadable_refuses_e2e_and_never_real_staff(pools: LocalPools) -> None:
    for cis in (FakeCis(down=True), None):
        with TestClient(_probe_app(pools, "dev", cis)) as c:
            res = _get(c, STAFF.prefix, pools.crm_staff(["crm-ops", "crm-support"], email=E2E))
            assert (res.status_code, res.json()["detail"]) == (403, "e2e_pilot_fence_unknown")
            assert _get(c, STAFF.prefix, pools.crm_staff(["crm-ops"], email=REAL)).status_code == 200


def test_outside_dev_the_dev_only_lock_answers_first(pools: LocalPools) -> None:
    cis = FakeCis(pilot_fence={"state": "on", "cache_s": 30})
    with TestClient(_probe_app(pools, "prod", cis)) as c:
        res = _get(c, STAFF.prefix, pools.crm_staff(["crm-ops"], email=E2E))
        assert (res.status_code, res.json()["detail"]) == (403, "e2e_read_only")
        assert cis.calls["pilot_fence"] == 0


def test_the_app_wires_the_reader(pools: LocalPools) -> None:
    settings = pools.settings()
    with TestClient(create_app(settings, verifier=pools.verifier(settings))) as c:
        assert isinstance(c.app.state.pilot_fence, pilot_fence.PilotFence)  # type: ignore[attr-defined]
