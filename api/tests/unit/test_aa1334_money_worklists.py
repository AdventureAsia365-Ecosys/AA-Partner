"""AA-1334: the receivables aging, the ledger grouped by trip, the client name of a refund and the trip title of a
partner commission, with a scripted connection (the SQL runs in tests/integration/test_aa1334_money_db.py)."""

from __future__ import annotations

import datetime as dt
import uuid
from decimal import Decimal
from typing import Any

import pytest

import app.proposals.builder  # noqa: F401 (first: app.payments.service alone meets an import cycle)
from app import platform_settings as ps
from app import thresholds
from app.errors import Invalid
from app.invoices import aging
from app.invoices import service as invoices
from app.ledger import by_trip, lines
from app.partners import service as partners
from app.payments import service as payments
from app.platform_settings import service as registry
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import FakeVault, tenant_ctx
from tests.unit.test_ledger import LINE, TRIP, _conn, _line_row

TODAY = dt.date(2026, 12, 25)


# ── aging ─────────────────────────────────────────────────────────────────────────────────────────


def test_the_seeded_buckets() -> None:
    assert ps.definition(ps.AGING_BUCKET_DAYS).default_value == [30, 60, 90]
    assert [(b.key, b.first, b.last) for b in aging.buckets()] == [
        ("not_due", 0, 0),
        ("d1", 1, 30),
        ("d31", 31, 60),
        ("d61", 61, 90),
        ("d91", 91, None),
    ]


def test_a_bucket_is_a_range_of_due_dates() -> None:
    ranges = {b.key: b.due_range(TODAY) for b in aging.buckets()}
    assert ranges["not_due"] == (TODAY, None)
    assert ranges["d1"] == (dt.date(2026, 11, 25), dt.date(2026, 12, 24))
    assert ranges["d91"] == (None, dt.date(2026, 9, 25))
    with pytest.raises(Invalid) as refused:
        aging.pick("d15")
    assert refused.value.code == "invalid_bucket"


@pytest.mark.parametrize("value", [[], [30, 30], [60, 30], [0, 30], [30, 400], [1, 2, 3, 4, 5, 6], [True], ["30"], 30])
def test_a_broken_list_is_refused_and_a_reader_serves_the_default(value: Any) -> None:
    with pytest.raises(Exception, match="aging") as refused:
        registry.check_value(ps.definition(ps.AGING_BUCKET_DAYS), value)
    assert getattr(refused.value, "status_code", 422) == 422
    assert thresholds.aging_days(value) == [30, 60, 90]


def test_another_rhythm() -> None:
    registry.check_value(ps.definition(ps.AGING_BUCKET_DAYS), [15, 45])
    assert thresholds.aging_days([15, 45]) == [15, 45]


@pytest.mark.asyncio
async def test_receivables_carry_the_aging_and_the_counts() -> None:
    conn = (
        ScriptedConn()
        .on("now() AT TIME ZONE", TODAY)
        .on("width_bucket", [
            {"bucket": 0, "currency": "USD", "n": 2, "balance": Decimal("300")},
            {"bucket": 1, "currency": "EUR", "n": 1, "balance": Decimal("20.5")},
            {"bucket": 1, "currency": "USD", "n": 1, "balance": Decimal("80")},
        ])
        .on("GROUP BY i.status", [{"status": "open", "n": 3}, {"status": "expired", "n": 1},
                                  {"status": "void", "n": 5}])
    )  # fmt: skip
    out = await invoices.receivables(tenant_ctx(conn), None, "d1")
    assert [b["count"] for b in out["aging"]] == [2, 2, 0, 0, 0]
    assert out["aging"][1]["totals"] == [{"currency": "EUR", "amount": "20.50"}, {"currency": "USD", "amount": "80.00"}]
    assert out["counts"]["unpaid"] == 4 and out["counts"]["void"] == 5 and out["counts"]["paid"] == 0
    (listed,) = conn.sql("i.due_on >= $3")
    assert listed[2:] == (dt.date(2026, 11, 25), dt.date(2026, 12, 24), False)
    (counted,) = conn.sql("width_bucket")
    assert counted == (list(invoices.RECEIVABLE), TODAY, [1, 31, 61, 91])
    await invoices.receivables(tenant_ctx(conn), None, "not_due")
    assert conn.sql("i.due_on >= $3")[-1][2:] == (TODAY, None, True)
    with pytest.raises(Invalid) as refused:
        await invoices.receivables(tenant_ctx(conn), "paid", "d1")
    assert refused.value.code == "status_or_bucket"


# ── the ledger by trip ────────────────────────────────────────────────────────────────────────────


def test_the_search_takes_wildcards_literally() -> None:
    assert by_trip.like("  ") is None and by_trip.like(None) is None
    assert by_trip.like("50%_a\\b") == "%50\\%\\_a\\\\b%"


@pytest.mark.asyncio
async def test_a_page_of_trips() -> None:
    other_trip, other_line = uuid.uuid4(), uuid.uuid4()
    conn = _conn(**{
        "now() AT TIME ZONE": TODAY,
        "GROUP BY m.status": [{"status": "confirmed", "n": 3}, {"status": "cancelled", "n": 2}],
        "count(DISTINCT m.trip_id)": 7,
        "array_agg": [{"trip_id": other_trip, "line_ids": [other_line]}, {"trip_id": TRIP, "line_ids": [LINE]}],
        "l.booking_line_id = ANY": [_line_row(), _line_row(booking_line_id=other_line, trip_id=other_trip)],
    })  # fmt: skip
    ctx = tenant_ctx(conn, role="assistant")
    out = await by_trip.page(ctx, status="active", q="hue", date_from=None, date_to=None, number=2, size=5)
    # The lines follow the page's trip order.
    assert [x["trip_id"] for x in out["lines"]] == [str(other_trip), str(TRIP)]
    assert (out["trips"], out["page"], out["page_size"]) == (7, 2, 5)
    assert out["counts"]["active"] == 3 and out["counts"]["all"] == 5 and out["counts"]["planning"] == 0
    assert "totals" not in out and "money" not in out["lines"][0]
    (paged,) = conn.sql("array_agg")
    assert paged[2] == "%hue%" and sorted(paged[3]) == ["confirmed", "planning", "requested"] and paged[5:] == (5, 5)
    assert ctx.audit_events[-1].action == "list_view"
    await by_trip.page(ctx, status="all", q=None, date_from=None, date_to=None, number=1, size=5)
    assert sorted(conn.sql("array_agg")[-1][3]) == sorted(lines.STATUSES)
    with pytest.raises(Invalid):
        await by_trip.page(ctx, status="booked", q=None, date_from=None, date_to=None, number=1, size=5)


# ── names ─────────────────────────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_a_refund_names_the_client_when_the_keys_are_there(monkeypatch: pytest.MonkeyPatch) -> None:
    lead = uuid.uuid4()
    row = {"refund_id": uuid.uuid4(), "trip_id": TRIP, "trip_title": "Laos", "number": "INV-000001",
           "lead_traveler_id": lead, "lead_name_enc": b"sealed"}  # fmt: skip
    monkeypatch.setattr(payments.invoices, "refund_view", lambda r: {"refund_id": str(r["refund_id"])})
    opened: list[Any] = []

    class Vault(FakeVault):
        async def decrypt(self, *args: Any, **kwargs: Any) -> str:
            opened.append(args)
            return "Mai Tran"

    conn = ScriptedConn().on("FROM crm.refund_request r JOIN", [row, {**row, "refund_id": uuid.uuid4()}])
    ctx = tenant_ctx(conn)
    out = await payments.list_refunds(ctx, None, Vault())  # type: ignore[arg-type]
    assert [r["client_name"] for r in out["refund_requests"]] == ["Mai Tran"] * 2
    assert len(opened) == 1  # one trip lead is opened once
    assert ctx.audit_events[-1].fields == ("display_name",)
    without = await payments.list_refunds(tenant_ctx(conn), None)
    assert without["refund_requests"][0]["client_name"] is None


def test_the_statement_never_names_the_trip() -> None:
    assert "trip_title" not in partners.STATEMENT_COLUMNS
