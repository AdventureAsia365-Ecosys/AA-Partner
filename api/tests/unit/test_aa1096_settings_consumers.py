"""AA-1096 L4: the CRM code that moved onto the admin-editable settings (crm-064) reads them at the time of use, so an
approved platform value takes effect within the reader's cache window with no deploy. Each test puts one approved
platform value into the reader's snapshot (as a refresh would) and checks the consumer sees it.
"""

from __future__ import annotations

import importlib
import uuid
from decimal import Decimal
from typing import Any

import pytest

from app import platform_settings as ps
from app.errors import Invalid
from app.intake import booking_settings
from app.lifecycle import policy, rules, window
from app.llm import budget_limits
from app.llm.providers.bedrock import BedrockConverseProvider
from app.payments import reminders
from app.platform_settings.reader import _Row
from app.proposals import pricing, retail
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import tenant_ctx

TENANT = uuid.UUID("00000000-0000-4000-8000-0000000002a1")


@pytest.fixture(autouse=True)
def _clean() -> Any:
    ps.invalidate()
    ps.READER._snapshot = {}
    yield
    ps.invalidate()
    ps.READER._snapshot = None


def approved(key: str, value: Any) -> None:
    ps.READER._snapshot[(key, None)] = _Row(value=value, version=2)  # type: ignore[index]


def test_reminder_cadence() -> None:
    assert (reminders.every_days(), reminders.max_reminders()) == (3, 5)
    approved(ps.INVOICE_REMINDER_EVERY_DAYS, 7)
    approved(ps.INVOICE_REMINDER_MAX, 0)
    assert (reminders.every_days(), reminders.max_reminders()) == (7, 0)


def test_agency_defaults_without_a_settings_row() -> None:
    # app.payments.service -> app.proposals.service -> holds -> builder -> app.proposals.service is an import cycle
    # that resolves only when app.proposals.builder loads first (as in the app and the full suite); run alone (the
    # pre-push selection) this file failed to collect. Load the builder first, then the payments service.
    importlib.import_module("app.proposals.builder")
    payments = importlib.import_module("app.payments.service")

    approved(ps.REFUND_THRESHOLD_DEFAULT, 2500)
    approved(ps.PRICE_CHECKS_DEFAULT, 90)
    approved(ps.AI_BUDGET_DEFAULT, 1.5)
    assert payments.default_threshold() == Decimal("2500")
    assert booking_settings.default_price_checks() == 90
    assert budget_limits.default_budget_usd() == Decimal("1.5")


@pytest.mark.asyncio
async def test_discount_and_trash_defaults_of_an_agency_without_a_row() -> None:
    approved(ps.DISCOUNT_LIMIT_DEFAULT, 15)
    approved(ps.TRASH_DAYS_DEFAULT, 14)
    approved(ps.ARCHIVE_MONTHS_DEFAULT, 48)
    ctx = tenant_ctx(ScriptedConn())
    assert (await pricing.settings(ctx)).discount_owner_limit_pct == Decimal("15")
    assert await window.trash_days(ctx) == 14
    assert await policy.settings(ctx) == {"trash_days": 14, "auto_archive_months": 48}


@pytest.mark.asyncio
async def test_the_owner_picks_inside_the_platform_range() -> None:
    approved(ps.TRASH_DAYS_MAX, 10)
    approved(ps.ARCHIVE_MONTHS_MIN, 24)
    assert rules.owner_ranges() == {"trash_days": (7, 10), "auto_archive_months": (24, 120)}
    ctx = tenant_ctx(
        ScriptedConn().on("INSERT INTO crm.tenant_settings", {"trash_days": 10, "auto_archive_months": 24})
    )
    with pytest.raises(Invalid, match="7 to 10 days"):
        await policy.update_settings(ctx, trash_days=20, auto_archive_months=None)
    with pytest.raises(Invalid, match="24 to 120 months"):
        await policy.update_settings(ctx, trash_days=None, auto_archive_months=12)
    assert await policy.update_settings(ctx, trash_days=10, auto_archive_months=24) == {
        "trash_days": 10,
        "auto_archive_months": 24,
    }


def test_price_check_bounds_and_markup_ceiling() -> None:
    approved(ps.PRICE_CHECKS_MIN, 20)
    approved(ps.PRICE_CHECKS_MAX, 300)
    assert booking_settings.price_checks_bounds() == (20, 300)
    approved(ps.MARKUP_MAX, 150)
    assert ps.decimal(ps.MARKUP_MAX) == Decimal("150")


@pytest.mark.asyncio
async def test_a_markup_above_the_platform_ceiling_is_refused() -> None:
    approved(ps.MARKUP_MAX, 150)
    ctx = tenant_ctx(ScriptedConn().on("SELECT retail_markup_pct FROM crm.tenant_settings", "{}"))
    with pytest.raises(Invalid, match="0 to 150"):
        await retail.update(ctx, {"hotel_room": 200})
    assert (await retail.read(ctx))["markup_max_pct"] == "150"


@pytest.mark.asyncio
async def test_an_agency_budget_never_passes_its_ceiling() -> None:
    conn = ScriptedConn().on("WHERE v.tenant_id = $1", [])
    ctx = tenant_ctx(conn)
    assert await budget_limits.agency_budget(ctx, {"ai_budget_usd": Decimal("1.25")}) == Decimal("1.25")
    assert await budget_limits.agency_budget(ctx, {"ai_budget_usd": Decimal("5")}) == Decimal(
        "2"
    )  # the platform ceiling
    ps.forget_tenant()
    own = ScriptedConn().on("WHERE v.tenant_id = $1", [{"key": ps.AI_BUDGET_MAX, "value_text": "8", "version": 1}])
    assert await budget_limits.agency_budget(tenant_ctx(own), {"ai_budget_usd": Decimal("5")}) == Decimal("5")


def test_the_draft_token_cap_is_read_at_each_call() -> None:
    provider = BedrockConverseProvider("anthropic.zz-model-v1:0", max_tokens=ps.limit(ps.AI_DRAFT_MAX_TOKENS))
    assert provider._request("hi", None)["inferenceConfig"]["maxTokens"] == 800
    approved(ps.AI_DRAFT_MAX_TOKENS, 400)
    assert provider._request("hi", None)["inferenceConfig"]["maxTokens"] == 400
    assert BedrockConverseProvider("anthropic.zz-model-v1:0", max_tokens=300).output_cap() == 300


@pytest.mark.asyncio
async def test_a_default_outside_a_narrowed_range_is_clamped_into_it() -> None:
    from app.agencies import new_agency_settings

    approved(ps.TRASH_DAYS_MIN, 1)
    approved(ps.TRASH_DAYS_MAX, 5)  # the default (30) is above it: a value written around the registry's check
    approved(ps.ARCHIVE_MONTHS_MIN, 48)  # the default (36) is below it
    approved(ps.PRICE_CHECKS_MIN, 100)  # the default (60) is below it
    ctx = tenant_ctx(ScriptedConn())
    assert await window.trash_days(ctx) == 5
    assert await policy.settings(ctx) == {"trash_days": 5, "auto_archive_months": 48}
    assert booking_settings.default_price_checks() == 100
    assert new_agency_settings()[3:] == (5, 48, 100)
    with pytest.raises(KeyError):
        ps.clamped_default(ps.TRASH_DAYS_MAX)  # only the default of a group is clamped


@pytest.mark.asyncio
async def test_an_inverted_range_is_swapped_so_the_owner_can_still_edit() -> None:
    approved(ps.TRASH_DAYS_MIN, 20)
    approved(ps.TRASH_DAYS_MAX, 5)
    approved(ps.PRICE_CHECKS_MIN, 300)
    approved(ps.PRICE_CHECKS_MAX, 100)
    assert rules.owner_ranges()["trash_days"] == (5, 20)
    assert booking_settings.price_checks_bounds() == (100, 300)
    assert ps.clamped_default(ps.TRASH_DAYS_DEFAULT) == 20  # the default (30) clamped into the swapped range
    ctx = tenant_ctx(
        ScriptedConn().on("INSERT INTO crm.tenant_settings", {"trash_days": 15, "auto_archive_months": 36})
    )
    assert (await policy.update_settings(ctx, trash_days=15, auto_archive_months=None))["trash_days"] == 15


@pytest.mark.asyncio
async def test_an_unchanged_window_outside_a_narrowed_range_still_saves() -> None:
    approved(ps.TRASH_DAYS_MAX, 10)  # the agency picked 20 before AA narrowed the range
    conn = ScriptedConn()
    conn.on("SELECT trash_days, auto_archive_months FROM", {"trash_days": 20, "auto_archive_months": 36})
    conn.on("INSERT INTO crm.tenant_settings", {"trash_days": 20, "auto_archive_months": 48})
    ctx = tenant_ctx(conn)
    out = await policy.update_settings(ctx, trash_days=20, auto_archive_months=48)  # the form sends both windows
    assert out == {"trash_days": 20, "auto_archive_months": 48}
    with pytest.raises(Invalid, match="7 to 10 days"):
        await policy.update_settings(ctx, trash_days=21, auto_archive_months=48)
