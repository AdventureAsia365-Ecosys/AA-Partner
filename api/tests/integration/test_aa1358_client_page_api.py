"""AA-1358 (Jira PR-33 R2, step 3 to 4) end to end on PostgreSQL: the client page shows no unconfirmed AA item as
bookable.

A sent builder version whose AA day tour is on request (AA has not confirmed it): the client page labels it "AA is
confirming availability", the hold of the client's choice asks AA's suppliers (``request_suppliers``), the hold box
reads ``confirming`` and accept is 409 ``aa_not_confirmed``; once the supplier's yes arrives on the feed
(``line.supplier_status`` naming the hold's quote and the option) the option is ``instant`` and the client accepts. A
declined supplier sells the option out (the pick falls back to the included option).
"""

from __future__ import annotations

import datetime as dt
from typing import Any

import asyncpg
import pytest

from app.booking import contract, supplier_status
from app.errors import Conflict
from app.proposals import public as page
from app.tenancy import system_tx
from tests.integration.test_builder_api import _pid
from tests.integration.test_client_proposal_api import _accept, _blk, _hold, _raw, _sent

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

TOUR = "Kathmandu valley day tour"
DUE = (dt.datetime.now(dt.UTC) + dt.timedelta(hours=20)).isoformat()


async def _on_request(pool: asyncpg.Pool, s: dict[str, Any]) -> None:
    """The version's AA options as AA answered an on-request tour (no allotment, no departure)."""
    await _raw(pool, s, "UPDATE crm.option SET availability = 'on_request' WHERE proposal_id = $1 AND source = 'aa'",
               _pid(s["v"]))  # fmt: skip


async def _feed(pool: asyncpg.Pool, s: dict[str, Any], option_id: str, state: str) -> tuple[str, str]:
    rows = await _raw(pool, s, "SELECT hold_quote_id FROM crm.proposal WHERE proposal_id = $1", _pid(s["v"]))
    ev = contract.event({"event_id": f"e-{state}", "type": "line.supplier_status", "line_ref": option_id,
                         "quote_id": rows[0]["hold_quote_id"], "supplier_state": state})  # fmt: skip
    async with system_tx(pool, s["tenant"], actor="job:crm_booking_sync") as ctx:
        return await supplier_status.apply_event(ctx, ev)


def _tour(p: dict[str, Any]) -> dict[str, Any]:
    """The included AA day tour (the block's first option, the client's default)."""
    return _blk(p, TOUR)["options"][0]


async def test_an_unconfirmed_aa_item_is_not_bookable_until_its_supplier_says_yes(app_pool: asyncpg.Pool) -> None:
    s = await _sent(app_pool)
    await _on_request(app_pool, s)
    p = await page.read(app_pool, s["keys"], s["token"])
    assert _tour(p)["confirm_class"] == "aa_confirming" and _tour(p)["chosen"]
    classes = {g["confirm_class"]: [i["title"] for i in g["items"]] for g in p["groups"]}
    assert classes["aa_confirming"] == [TOUR] and "partner" not in classes

    s["fake"].supplier_request = {"state": "waiting", "due_at": DUE}
    status, out = await _hold(app_pool, s)
    assert status == 200 and out["page"]["hold"]["status"] == "confirming"
    assert s["fake"].quote_requests[-1]["request_suppliers"] is True
    with pytest.raises(Conflict) as err:
        await _accept(app_pool, s, out["page"])
    assert err.value.code == "aa_not_confirmed"
    rows = await _raw(app_pool, s, "SELECT status FROM crm.proposal WHERE proposal_id = $1", _pid(s["v"]))
    assert rows[0]["status"] == "sent"  # nothing accepted

    assert await _feed(app_pool, s, _tour(p)["option_id"], "confirmed") == ("applied", "option_supplier_status")
    after = await page.read(app_pool, s["keys"], s["token"])
    assert after["hold"]["status"] == "active" and _tour(after)["confirm_class"] == "on_payment"
    assert (await _accept(app_pool, s, after))["status"] == "accepted"


async def test_a_hold_whose_supplier_already_confirmed_is_bookable_at_once(app_pool: asyncpg.Pool) -> None:
    s = await _sent(app_pool)
    await _on_request(app_pool, s)
    s["fake"].supplier_request = {"state": "confirmed"}
    _, out = await _hold(app_pool, s)
    assert out["page"]["hold"]["status"] == "active" and _tour(out["page"])["availability"] == "instant"


async def test_a_supplier_that_declines_sells_the_option_out(app_pool: asyncpg.Pool) -> None:
    s = await _sent(app_pool)
    await _on_request(app_pool, s)
    s["fake"].supplier_request = {"state": "waiting", "due_at": DUE}
    _, out = await _hold(app_pool, s)
    tour = _tour(out["page"])
    assert await _feed(app_pool, s, tour["option_id"], "declined") == ("applied", "option_supplier_status")
    after = await page.read(app_pool, s["keys"], s["token"])
    declined = next(o for o in _blk(after, TOUR)["options"] if o["option_id"] == tour["option_id"])
    assert declined["availability"] == "sold_out" and declined["blocked"] == {"reason": "sold_out"}
