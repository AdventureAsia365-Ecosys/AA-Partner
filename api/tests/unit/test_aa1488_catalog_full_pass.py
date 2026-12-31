"""AA-1488: one hourly run of ``crm_catalog_sync`` reads the whole AA catalogue, so a tour CIS serves is in the CRM
within the hour. Before, a run stopped after 10 pages (500 tours) and a full pass of 1,070 tours took three hours."""

from __future__ import annotations

import datetime as dt
from types import SimpleNamespace
from typing import Any

import pytest

from app.catalog import content, store, sync
from app.catalog.client import TourAnswer
from app.jobs.queue import Job

JOB = Job("j", "crm_catalog_sync", {}, 1, 3)
PAGE = 50


class Cis:
    """Pages of tours by number; every tour is new to the CRM from ``new_from`` on."""

    def __init__(self, total: int) -> None:
        self.total, self.pages, self.gets = total, 0, []

    async def list_tours(self, cursor: str | None) -> tuple[list[Any], str | None]:
        start = int(cursor or 0)
        self.pages += 1
        end = min(start + PAGE, self.total)
        return [SimpleNamespace(source_id=f"T-{n}", content_hash="h") for n in range(start, end)], (
            str(end) if end < self.total else None
        )

    async def get_tour(self, source_id: str, _etag: str | None) -> TourAnswer:
        self.gets.append(source_id)
        return TourAnswer(state="not_modified")


@pytest.fixture
def state(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    seen: dict[str, Any] = {"cursor": None, "cached": set(), "done": 0}

    async def load_state(_pool: object) -> store.SyncState:
        return store.SyncState(seen["cursor"], dt.datetime.now(dt.UTC), None, 0, None)

    async def save_cursor(_pool: object, cursor: str | None) -> None:
        seen["cursor"] = cursor

    async def pass_done(_pool: object) -> None:
        seen["cursor"], seen["done"] = None, seen["done"] + 1

    async def known(_pool: object, ids: list[str]) -> dict[str, Any]:
        row = {"content_hash": "h", "served_state": "served", "etag": None}
        return {i: row for i in ids if i in seen["cached"]}

    async def nothing(*_args: object) -> None:
        return None

    async def none_stale(*_args: object) -> list[Any]:
        return []

    for name, fake in {
        "load_state": load_state, "save_cursor": save_cursor, "pass_done": pass_done, "known": known,
        "touch": nothing, "succeed": nothing, "stale": none_stale,
    }.items():  # fmt: skip
        monkeypatch.setattr(store, name, fake)
    monkeypatch.setattr(content, "refresh_safely", nothing)
    return seen


def _sync(cis: Cis) -> sync.CatalogSync:
    job = sync.CatalogSync(None)
    job._client = cis  # type: ignore[assignment]
    return job


@pytest.mark.asyncio
async def test_one_run_reads_a_catalogue_of_1200_tours(state: dict[str, Any]) -> None:
    state["cached"] = {f"T-{n}" for n in range(1200) if n < 1176}  # 24 new tours at the end of the list
    cis = Cis(1200)
    result = await _sync(cis)(object(), JOB)  # type: ignore[arg-type]
    assert result["status"] == "pass_done"
    assert cis.pages == 24
    assert cis.gets == [f"T-{n}" for n in range(1176, 1200)]
    assert state["done"] == 1


@pytest.mark.asyncio
async def test_one_run_takes_a_whole_new_country(state: dict[str, Any]) -> None:
    cis = Cis(344)
    assert (await _sync(cis)(object(), JOB))["status"] == "pass_done"  # type: ignore[arg-type]
    assert len(cis.gets) == 344


@pytest.mark.asyncio
async def test_a_runaway_list_stops_warns_and_goes_on_next_run(
    state: dict[str, Any], monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setattr(sync, "MAX_PAGES", 3)
    state["cached"] = {f"T-{n}" for n in range(200)}
    cis = Cis(200)
    job = _sync(cis)
    assert (await job(object(), JOB))["status"] == "partial"  # type: ignore[arg-type]
    assert state["cursor"] == "150"
    assert "crm_catalog_sync_partial" in caplog.text
    assert (await job(object(), JOB))["status"] == "pass_done"  # type: ignore[arg-type]
    assert cis.pages == 4
