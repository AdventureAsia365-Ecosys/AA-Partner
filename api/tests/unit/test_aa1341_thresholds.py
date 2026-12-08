"""AA-1341 (crm-097): the CRM thresholds, targets, windows and caps that were code constants are settings.

Each reader follows the agency's own value (a ``platform+tenant`` key read in its context) or the platform's; the JSON
shapes are refused by the registry (422) and replaced by the seeded default in a reader; the pages get the numbers
from the API instead of their own copies.
"""

from __future__ import annotations

import datetime as dt
import json
import uuid
from collections.abc import Iterator
from typing import Any

import pytest

from app import platform_settings as ps
from app import stages, thresholds
from app.duty import service as duty
from app.errors import Conflict, Invalid, NotFound, ServiceError
from app.intake import process as intake_process
from app.observability import reveal_meter
from app.platform_settings import service as registry
from app.proposals import inclusions, pricing
from app.reports import service as reports
from app.support import sessions
from app.tags import model as tags_model
from app.travel_ops import departures, visas
from app.workflows import tick
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import MEMBER, TENANT, FakeVault, system_ctx, tenant_ctx

AGENCY_SQL = "FROM crm.setting_value v WHERE v.tenant_id = $1"
KEYS = (
    ps.PIPELINE_QUIET_DAYS, ps.PIPELINE_STALLED_DAYS, ps.PIPELINE_FIRST_REPLY_HOURS, ps.PIPELINE_DIGEST_HOUR,
    ps.REPORTS_SUCCESS_TARGETS, ps.REPORTS_READY_AGAIN_MONTHS, ps.DUTY_REVEAL_REASON_THRESHOLD,
    ps.DUTY_REVEAL_HOURLY_LIMIT, ps.DUTY_WINDOW_CHOICES, ps.DUTY_WINDOW_DEFAULT, ps.LIMIT_PRICE_RULES,
    ps.LIMIT_INCLUSION_LINES, ps.LIMIT_INCLUSION_LIBRARY, ps.LIMIT_VISA_DOCUMENTS, ps.STAFF_BOARD_WINDOW_CHOICES,
    ps.STAFF_BOARD_WINDOW_DEFAULT, ps.STAFF_BOARD_PAST_DAYS, ps.STAFF_PURGE_WARNING_DAYS,
    ps.STAFF_BREAKGLASS_DEFAULT_MINUTES,
)  # fmt: skip


@pytest.fixture(autouse=True)
def _no_agency_cache() -> Iterator[None]:
    ps.forget_tenant(TENANT)
    yield
    ps.forget_tenant(TENANT)


def _conn(values: dict[str, Any]) -> ScriptedConn:
    """A connection whose agency rows (read in its context) hold ``values``."""
    rows = [{"key": k, "value_text": json.dumps(v), "version": 1} for k, v in values.items()]
    return ScriptedConn().on(AGENCY_SQL, rows)


# ── the registry rows ─────────────────────────────────────────────────────────────────────────────────────────────
def test_every_key_is_seeded_with_the_value_the_code_used() -> None:
    seeded = {k: ps.definition(k).default_value for k in KEYS}
    assert seeded == {
        ps.PIPELINE_QUIET_DAYS: 3,
        ps.PIPELINE_STALLED_DAYS: 14,
        ps.PIPELINE_FIRST_REPLY_HOURS: 2,
        ps.PIPELINE_DIGEST_HOUR: 7,
        ps.REPORTS_SUCCESS_TARGETS: {
            "budget_band_share": 80,
            "first_reply_median": 120,
            "quiet_leads": 0,
            "upgrade_rate": 20,
            "messages_per_won_lead": 3,
            "text_quote_minutes": 2,
            "cost_known_share": 100,
            "deposit_48h_share": 70,
            "ops_release_errors": 0,
            "overdue_before_departure": 0,
            "signed_before_departure_share": 100,
            "overdue_claims": 0,
            "ai_drafts_light_edit_share": 60,
        },  # fmt: skip
        ps.REPORTS_READY_AGAIN_MONTHS: 9,
        ps.DUTY_REVEAL_REASON_THRESHOLD: 5,
        ps.DUTY_REVEAL_HOURLY_LIMIT: 60,
        ps.DUTY_WINDOW_CHOICES: [1, 7, 14],
        ps.DUTY_WINDOW_DEFAULT: 7,
        ps.LIMIT_PRICE_RULES: 50,
        ps.LIMIT_INCLUSION_LINES: 60,
        ps.LIMIT_INCLUSION_LIBRARY: 200,
        ps.LIMIT_VISA_DOCUMENTS: 40,
        ps.STAFF_BOARD_WINDOW_CHOICES: [14, 30, 60, 120],
        ps.STAFF_BOARD_WINDOW_DEFAULT: 60,
        ps.STAFF_BOARD_PAST_DAYS: 14,
        ps.STAFF_PURGE_WARNING_DAYS: 7,
        ps.STAFF_BREAKGLASS_DEFAULT_MINUTES: 60,
    }


def test_the_staff_console_and_the_hourly_limit_are_platform_only() -> None:
    platform_only = {k for k in KEYS if ps.definition(k).scope_kind == "platform"}
    assert platform_only == {
        ps.DUTY_REVEAL_HOURLY_LIMIT, ps.STAFF_BOARD_WINDOW_CHOICES, ps.STAFF_BOARD_WINDOW_DEFAULT,
        ps.STAFF_BOARD_PAST_DAYS, ps.STAFF_PURGE_WARNING_DAYS, ps.STAFF_BREAKGLASS_DEFAULT_MINUTES,
    }  # fmt: skip
    # The two privacy limits need a second person (maker-checker) once two-person approval is on.
    assert {k for k in KEYS if ps.definition(k).approval == "maker_checker"} == {
        ps.DUTY_REVEAL_REASON_THRESHOLD,
        ps.DUTY_REVEAL_HOURLY_LIMIT,
    }


# ── JSON shapes ───────────────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize(
    ("key", "value"),
    [
        (ps.DUTY_WINDOW_CHOICES, []),
        (ps.DUTY_WINDOW_CHOICES, [1, 2, 3, 4, 5, 6, 7]),
        (ps.DUTY_WINDOW_CHOICES, [0, 7]),
        (ps.DUTY_WINDOW_CHOICES, [7, 40]),
        (ps.DUTY_WINDOW_CHOICES, [7, 7]),
        (ps.DUTY_WINDOW_CHOICES, [7.5]),
        (ps.DUTY_WINDOW_CHOICES, {"a": 1}),
        (ps.STAFF_BOARD_WINDOW_CHOICES, [14, 200]),
        (ps.REPORTS_SUCCESS_TARGETS, [80]),
        (ps.REPORTS_SUCCESS_TARGETS, {"unknown_measure": 1}),
        (ps.REPORTS_SUCCESS_TARGETS, {"budget_band_share": 120}),
        (ps.REPORTS_SUCCESS_TARGETS, {"quiet_leads": -1}),
        (ps.REPORTS_SUCCESS_TARGETS, {"quiet_leads": True}),
        (ps.REPORTS_SUCCESS_TARGETS, {"messages_sent": 10}),  # a value-only measure has no target
        (ps.REPORTS_SUCCESS_TARGETS, {"margin_known_share": 100}),  # a measure key is not its target id
        (ps.REPORTS_SUCCESS_TARGETS, {"cost_known_share": 101}),
    ],
)
def test_a_broken_shape_is_refused_by_the_registry(key: str, value: Any) -> None:
    with pytest.raises(ServiceError) as err:
        registry.check_value(ps.definition(key), value)
    assert err.value.code == "out_of_bounds"


@pytest.mark.parametrize(
    ("key", "value"),
    [
        (ps.DUTY_WINDOW_CHOICES, [1, 3, 30]),
        (ps.STAFF_BOARD_WINDOW_CHOICES, [7, 90]),
        (ps.REPORTS_SUCCESS_TARGETS, {"first_reply_median": 30, "deposit_48h_share": 50.5}),
        (ps.REPORTS_SUCCESS_TARGETS, {}),
        (ps.REPORTS_SUCCESS_TARGETS, {"cost_known_share": 90, "overdue_claims": 1, "text_quote_minutes": 5}),
    ],
)
def test_a_good_shape_passes(key: str, value: Any) -> None:
    registry.check_value(ps.definition(key), value)


def test_window_choices_merge_the_default_and_fall_back_on_a_broken_value() -> None:
    assert thresholds.window_choices([14, 1], 7, ps.DUTY_WINDOW_CHOICES) == [1, 7, 14]
    assert thresholds.window_choices([1, 7], 7, ps.DUTY_WINDOW_CHOICES) == [1, 7]
    assert thresholds.window_choices("broken", 3, ps.DUTY_WINDOW_CHOICES) == [1, 3, 7, 14]


def test_targets_fall_back_on_a_broken_value() -> None:
    assert thresholds.success_targets({"quiet_leads": 2}) == {"quiet_leads": 2.0}
    assert thresholds.success_targets({"nope": 1})["budget_band_share"] == 80.0


def test_targets_answer_by_measure_key() -> None:
    got = thresholds.success_targets({"cost_known_share": 90, "overdue_claims": 1, "messages_per_won_lead": 4})
    assert got == {"margin_known_share": 90.0, "commission_unclaimed": 1.0, "messages_per_booked_trip": 4.0}
    seeded = thresholds.success_targets(ps.definition(ps.REPORTS_SUCCESS_TARGETS).default_value)
    assert seeded["text_proposal_minutes"] == 2.0 and seeded["commission_unclaimed"] == 0.0
    assert set(seeded) == {k for k, (_, _, comparator) in reports.SUCCESS.items() if comparator is not None}


def test_target_ids_pass_the_ops_surface() -> None:
    """The setting is served whole on /crm/ops/v1/settings (crm.ops.v1 SettingValue): no target id may name a trip,
    proposal, margin, commission or other agency money field, so the AA staff answer never carries one."""
    from app.ops.serializer import key_forbidden

    ids = [reports.target_id(m) for m, (_, _, comparator) in reports.SUCCESS.items() if comparator is not None]
    assert len(set(ids)) == len(ids)
    assert [i for i in ids if key_forbidden(i)] == []
    seeded = ps.definition(ps.REPORTS_SUCCESS_TARGETS).default_value
    assert [k for k in seeded if key_forbidden(k)] == []
    assert set(reports.TARGET_IDS) <= set(reports.SUCCESS)


# ── readers follow the agency's own value ─────────────────────────────────────────────────────────────────────────
@pytest.mark.asyncio
async def test_quiet_days_follow_the_agency() -> None:
    assert stages.quiet_after_days(TENANT) == 3
    await ps.tenant_refresh(_conn({ps.PIPELINE_QUIET_DAYS: 5}), TENANT)
    assert stages.quiet_after_days(TENANT) == 5
    assert stages.quiet_after_days(uuid.uuid4()) == 3  # another agency: the platform value


@pytest.mark.asyncio
async def test_reason_threshold_and_windows_follow_the_agency() -> None:
    conn = _conn({ps.DUTY_REVEAL_REASON_THRESHOLD: 0, ps.DUTY_WINDOW_CHOICES: [3], ps.DUTY_WINDOW_DEFAULT: 3})
    ctx = tenant_ctx(conn)
    assert await duty.reason_threshold(ctx) == 0
    assert await duty.windows(ctx) == ([3], 3)
    # 0 asks for a reason every time, also for a supplier list of one traveller.
    with pytest.raises(Invalid) as err:
        departures.manifest_reason(None, ("name",), 1, await duty.reason_threshold(ctx))
    assert err.value.extra["threshold"] == 0


def test_the_hourly_limit_is_the_setting_and_a_pinned_meter_keeps_its_own() -> None:
    assert reveal_meter.hourly_limit() == 60
    meter = reveal_meter.RevealMeter(threshold=2)
    meter.record(TENANT, MEMBER, 2)
    assert meter.count(TENANT, MEMBER) == 2


@pytest.mark.asyncio
async def test_list_caps_follow_the_agency() -> None:
    conn = _conn({ps.LIMIT_PRICE_RULES: 2, ps.LIMIT_INCLUSION_LINES: 1, ps.LIMIT_INCLUSION_LIBRARY: 3,
                  ps.LIMIT_VISA_DOCUMENTS: 4})  # fmt: skip
    ctx = tenant_ctx(conn)
    assert await pricing.max_rules(ctx) == 2
    assert await inclusions.max_lines(ctx) == 1
    assert await inclusions.max_items(ctx) == 3
    assert await visas.max_items(ctx) == 4
    conn.on("SELECT count(*) FROM crm.retail_price_rule", 2)
    with pytest.raises(Conflict) as err:
        await pricing.create_rule(ctx, {"name": "P", "kind": "group_size", "min_pax": 3, "adjust_pct": "10"})
    assert err.value.code == "too_many_price_rules" and err.value.extra["limit"] == 2
    with pytest.raises(Invalid) as lines_err:
        await inclusions.replace(ctx, uuid.uuid4(), uuid.uuid4(), [{"kind": "included", "text_en": "x"}] * 2)
    assert lines_err.value.code == "too_many_lines" and lines_err.value.extra["limit"] == 1


def test_ready_to_travel_reads_the_months_it_is_given() -> None:
    done = tags_model.PastTrip(stage="completed", start_date=dt.date(2026, 1, 1), end_date=dt.date(2026, 1, 10))  # type: ignore[call-arg]
    history = tags_model.ClientHistory(False, (done,))
    today = dt.date(2026, 6, 1)
    assert tags_model.ready_to_travel(history, today, 9) is None
    assert tags_model.ready_to_travel(history, today, 4) is not None


def test_report_status_uses_the_agency_target() -> None:
    assert reports._status("first_reply_median", 90, 60) == "below"
    assert reports._status("first_reply_median", 90, 120) == "met"


def test_breakglass_default_is_clamped_into_the_database_bounds(monkeypatch: pytest.MonkeyPatch) -> None:
    assert sessions.breakglass_default_minutes() == 60
    monkeypatch.setattr(ps, "get", lambda key, tenant_id=None: 5)
    assert sessions.breakglass_default_minutes() == sessions.BREAKGLASS_MINUTES_MIN


# ── the enforcement paths with a value other than the default ─────────────────────────────────────────────────────
@pytest.mark.asyncio
async def test_bulk_reveal_asks_for_a_reason_at_the_agency_threshold() -> None:
    ids = [uuid.uuid4() for _ in range(2)]
    lowered = tenant_ctx(_conn({ps.DUTY_REVEAL_REASON_THRESHOLD: 1}))
    with pytest.raises(Invalid) as err:
        await duty.bulk_reveal(lowered, None, ids, ["phone"], None)  # type: ignore[arg-type]
    assert err.value.code == "reason_required" and err.value.extra["threshold"] == 1
    ps.forget_tenant(TENANT)
    # Raised to 8: six travellers pass the reason check without one (and stop at the lookup of the fake rows).
    raised = tenant_ctx(_conn({ps.DUTY_REVEAL_REASON_THRESHOLD: 8}))
    with pytest.raises(NotFound):
        await duty.bulk_reveal(raised, None, [uuid.uuid4() for _ in range(6)], ["phone"], None)  # type: ignore[arg-type]


def test_manifest_reason_follows_the_threshold_it_is_given() -> None:
    assert departures.manifest_reason(None, ("name",), 8, 8) == duty.DEFAULT_REASON
    with pytest.raises(Invalid) as err:
        departures.manifest_reason(None, ("name",), 3, 2)
    assert err.value.extra["threshold"] == 2


def _tick_conn(digest_hour: int) -> ScriptedConn:
    conn = _conn({ps.PIPELINE_DIGEST_HOUR: digest_hour})
    conn.on("SELECT timezone FROM crm.tenant_settings", "Asia/Ho_Chi_Minh")
    conn.on("SELECT task_digest FROM crm.tenant_settings", True)
    conn.on("INSERT INTO crm.job", "job")
    return conn


@pytest.mark.asyncio
async def test_the_morning_email_is_queued_at_the_agency_hour() -> None:
    # 07:10 local (the old fixed hour) with the agency's hour at 10: nothing queued.
    seven = _tick_conn(10)
    counts = await tick.run_agency(system_ctx(seven), FakeVault(), dt.datetime(2026, 11, 1, 0, 10, tzinfo=dt.UTC))  # type: ignore[arg-type]
    assert counts["digest_queued"] == 0
    ps.forget_tenant(TENANT)
    # 10:10 local: queued once for the local date.
    ten = _tick_conn(10)
    counts = await tick.run_agency(system_ctx(ten), FakeVault(), dt.datetime(2026, 11, 1, 3, 10, tzinfo=dt.UTC))  # type: ignore[arg-type]
    assert counts["digest_queued"] == 1
    assert [args[2] for args in ten.sql("INSERT INTO crm.job")] == [f"crm_task_digest:{TENANT}:2026-11-01"]


@pytest.mark.asyncio
async def test_the_reply_task_is_due_after_the_agency_first_reply_hours() -> None:
    conn = _conn({ps.PIPELINE_FIRST_REPLY_HOURS: 5})
    before = dt.datetime.now(dt.UTC)
    await intake_process._reply_task(system_ctx(conn), uuid.uuid4(), None)  # noqa: SLF001
    after = dt.datetime.now(dt.UTC)
    ((_, kind, _, due),) = conn.sql("INSERT INTO crm.task")
    assert kind == intake_process.REPLY_TASK
    assert before + dt.timedelta(hours=5) <= due <= after + dt.timedelta(hours=5)
