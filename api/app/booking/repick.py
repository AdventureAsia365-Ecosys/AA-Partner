"""A price option AA withdrew before a hold (AA-1466, booking.b2b.v1 1.26): the AA line waits for the agency to pick.

When the agency picked one of a tour's AA price options (AA-1456) and AA later stops offering it, Booking prices
nothing for the line: its re-quote answers the line in ``Quote.lines_to_repick`` (:func:`app.booking.contract.
repick_line`) and a hold of the older quote is refused 409 ``price_option_withdrawn``. Either way the line:

- **keeps its price** (no money head is written: AA never switches the price by itself and never absorbs a
  difference) and its quote;
- reads ``aa_result_code`` ``price_option_withdrawn`` ("This price is no longer available: pick another price", with
  the prices AA offers now, read live on the Bookings tab); a line never quoted yet reads ``failed``. ``hold`` is no
  longer offered (:func:`app.booking.views.actions`); ``requote`` and ``release`` stay. The next quote that prices
  the line clears the code;
- tells the agency: the trip owner's bell (``booking.aa_price_option_withdrawn``), once per withdrawal (a repeated
  answer rings none).

The other lines of the trip are not touched. Never a DMC's identity: the CRM only has opaque refs.
"""

from __future__ import annotations

from typing import Any

from app.booking.contract import REPICK_REASON
from app.proposals import events
from app.tenancy import SystemContext

CODE = REPICK_REASON
CODE_SQL = "SELECT aa_result_code FROM crm.booking_line WHERE booking_line_id = $1"
SUB_SQL = "UPDATE crm.booking_line SET aa_sub_status = $2, aa_result_code = $3 WHERE booking_line_id = $1"
RESULT_SQL = "UPDATE crm.booking_line SET aa_result_code = $2 WHERE booking_line_id = $1"


async def flag(ctx: SystemContext, cur: dict[str, Any]) -> bool:
    """Mark the line (under the caller's line lock) and ring the bell once; True when it rang."""
    line_id = cur["booking_line_id"]
    before = await ctx.conn.fetchval(CODE_SQL, line_id)
    if cur["aa_sub_status"] == "pending":
        await ctx.conn.execute(SUB_SQL, line_id, "failed", CODE)  # a first quote: nothing priced yet
    else:
        await ctx.conn.execute(RESULT_SQL, line_id, CODE)
    ctx.audit("aa_sync", "allowed", "booking_line", str(line_id), reason="price_option_withdrawn")
    if before == CODE:
        return False
    await events.record(ctx, cur["trip_id"], events.AA_PRICE_OPTION_WITHDRAWN, bell=True,
                        detail={"booking_line_id": str(line_id)})  # fmt: skip
    return True
