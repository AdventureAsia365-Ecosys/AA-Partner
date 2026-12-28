"""AA-1331: the USD values of the pipeline board on PostgreSQL, as crm_app through ``tenant_tx()``.

- a trip is worth its live USD proposal: accepted beats sent beats published; a draft, a trashed one and one in another
  currency do not count, and nothing is converted;
- a stage sums all its trips, not only the 50 cards it loads, under the same waiting_on / owner filter as its count;
- the assistant's board carries no value key;
- RLS: another agency's proposals never reach the sum.

Invented names and amounts only.
"""

from __future__ import annotations

import datetime as dt
import json
import uuid
from decimal import Decimal
from typing import Any

import asyncpg
import pytest

from app import pipeline
from app.tenancy import tenant_tx
from app.vault import Vault
from tests.integration.test_ops_release_api import _seed, _setup

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

TRIP_SQL = (
    "INSERT INTO crm.trip (trip_id, title, stage, waiting_on, owner_member_id, destinations) "
    "VALUES ($1, $2, $3, $4, $5, ARRAY['vietnam'])"
)
PROPOSAL_SQL = """
INSERT INTO crm.proposal (trip_id, version, status, kind, body_enc, currency, total_amount, deposit_amount, price_hash,
                          sent_at, published_at, accepted_at, accepted_name_enc, accepted_price_hash,
                          accepted_total_amount, accepted_deposit_amount, accepted_selection_sha256,
                          deleted_at, deleted_by, purge_after, room_config, deposit_pct, starts_on)
VALUES ($1, $2, $3, 'builder', $4, $5, $6, $6, $7, $8, $9, $10, $11, $12, $13, $13, $14, $15, $16, $17,
        '[{"adults": 2}]', 100, DATE '2027-06-01')
"""
NOW = dt.datetime(2026, 12, 1, 9, 0, tzinfo=dt.UTC)
BLOB, HASH = b"x" * 40, b"h" * 32


async def _trip(
    pool: asyncpg.Pool, s: dict[str, Any], stage: str, waiting: str = "client", owner: uuid.UUID | None = None
) -> uuid.UUID:
    trip = uuid.uuid4()
    await _seed(pool, s["tenant"], TRIP_SQL, trip, "Lantern loop", stage, waiting, owner)
    return trip


async def _proposal(
    pool: asyncpg.Pool, s: dict[str, Any], trip: uuid.UUID, version: int, status: str, total: str,
    currency: str = "USD", chosen: str | None = None, trashed: bool = False,
) -> None:  # fmt: skip
    accepted, sent = status == "accepted", status in ("sent", "accepted")
    await _seed(
        pool, s["tenant"], PROPOSAL_SQL, trip, version, status, BLOB, currency, Decimal(total),
        None if status == "draft" else HASH, NOW if sent else None, None if status == "draft" else NOW,
        NOW if accepted else None, BLOB if accepted else None, HASH if accepted else None,
        Decimal(chosen) if chosen else None, HASH if chosen else None,
        NOW if trashed else None, "member:test" if trashed else None, NOW + dt.timedelta(days=30) if trashed else None,
    )  # fmt: skip


async def _board(pool: asyncpg.Pool, s: dict[str, Any], role: str = "owner", **flt: Any) -> dict[str, Any]:
    async with tenant_tx(pool, s["who"][role][0], s["tenant"]) as ctx:
        return await pipeline.board(ctx, Vault(s["keys"], ctx), pipeline.BoardFilter(**flt))


def _stage(view: dict[str, Any], stage: str) -> dict[str, Any]:
    return next(s for s in view["stages"] if s["stage"] == stage)


def _total(view: dict[str, Any], stage: str) -> tuple[int, str, int]:
    s = _stage(view, stage)
    return s["count"], s["value_usd"], s["value_missing"]


async def test_the_live_usd_proposal_is_the_value(app_pool: asyncpg.Pool) -> None:
    s = await _setup(app_pool)
    trips = {name: await _trip(app_pool, s, "proposal") for name in ("accepted", "sent", "published", "none")}
    # The published version is the newest in each: the status decides, never the version.
    await _proposal(app_pool, s, trips["accepted"], 1, "accepted", "1000.00", chosen="1150.25")
    await _proposal(app_pool, s, trips["accepted"], 2, "sent", "2000.00")
    await _proposal(app_pool, s, trips["accepted"], 3, "published", "3000.00")
    await _proposal(app_pool, s, trips["sent"], 1, "sent", "400.00")
    await _proposal(app_pool, s, trips["sent"], 2, "published", "500.00")
    await _proposal(app_pool, s, trips["published"], 1, "published", "60.00")
    await _proposal(app_pool, s, trips["none"], 1, "draft", "7000.00")
    await _proposal(app_pool, s, trips["none"], 2, "sent", "8000.00", currency="EUR")
    await _proposal(app_pool, s, trips["none"], 3, "published", "9000.00", trashed=True)
    view = await _board(app_pool, s, "agent")
    cards = {c["trip_id"]: c["value_usd"] for c in _stage(view, "proposal")["cards"]}
    assert cards == {
        str(trips["accepted"]): "1150.25", str(trips["sent"]): "400.00", str(trips["published"]): "60.00",
        str(trips["none"]): None,
    }  # fmt: skip
    assert _total(view, "proposal") == (4, "1610.25", 1)
    assert _total(view, "travelling") == (0, "0.00", 0)
    assert "value_" not in json.dumps(await _board(app_pool, s, "assistant"))


async def test_a_stage_sums_every_trip_under_the_filter(app_pool: asyncpg.Pool) -> None:
    s, other = await _setup(app_pool), await _setup(app_pool)
    agent = s["who"]["agent"][1]
    count = pipeline.PER_STAGE + 3
    for i in range(count):
        mine = i < 2
        trip = await _trip(app_pool, s, "qualifying", "agency" if i == 0 else "client", agent if mine else None)
        await _proposal(app_pool, s, trip, 1, "sent", "10.50")
    stranger = await _trip(app_pool, other, "qualifying")
    await _proposal(app_pool, other, stranger, 1, "sent", "99999.00")
    view = await _board(app_pool, s, "agent")
    stage = _stage(view, "qualifying")
    assert stage["truncated"] and len(stage["cards"]) == pipeline.PER_STAGE
    assert _total(view, "qualifying") == (count, "556.50", 0)
    assert _total(await _board(app_pool, s, "agent", owner="me"), "qualifying") == (2, "21.00", 0)
    assert _total(await _board(app_pool, s, "agent", waiting_on="agency"), "qualifying") == (1, "10.50", 0)
    # An issue filter leaves the cards with the issue: none here, so nothing is summed.
    assert _total(await _board(app_pool, s, "agent", issue="aa_cancelled"), "qualifying") == (0, "0.00", 0)
    assert _total(await _board(app_pool, other), "qualifying") == (1, "99999.00", 0)
