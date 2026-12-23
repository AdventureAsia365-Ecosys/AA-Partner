"""A price option AA withdrew before a hold (AA-1466, booking.b2b.v1 1.26): the AA line waits for the agency to pick.

When the agency picked one of a tour's AA price options (AA-1456) and AA later stops offering it, Booking prices
nothing for the line: its re-quote answers the line in ``Quote.lines_to_repick`` (:func:`app.booking.contract.
read`) and a hold of the older quote is refused 409 ``price_option_withdrawn``. Either way the line:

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

from dataclasses import dataclass
from typing import Any

from app.booking import contract
from app.proposals import events
from app.tenancy import SystemContext

CODE = "price_option_withdrawn"
CODE_SQL = "SELECT aa_result_code FROM crm.booking_line WHERE booking_line_id = $1"
SUB_SQL = "UPDATE crm.booking_line SET aa_sub_status = $2, aa_result_code = $3 WHERE booking_line_id = $1"
RESULT_SQL = "UPDATE crm.booking_line SET aa_result_code = $2 WHERE booking_line_id = $1"


@dataclass(frozen=True)
class RepickLine:
    """1.26 (AA-1466): a line Booking did not price because the price option it names is no longer offered to the
    agency; ``options`` = the prices the agency may pick now (opaque refs, the default first), never a DMC."""

    line_ref: str
    options: tuple[contract.PriceOption, ...]


def read(data: Any, line_ref: str) -> RepickLine | None:
    """The 1.26 ``Quote.lines_to_repick`` entry of ``line_ref``; None when the quote lists none for it (a 1.25 Booking,
    or the line was priced). Tolerant: an unknown reason is ignored (the line then reads as not answered), an option
    that does not read is dropped (the agency picks among the others), the price is not kept (the re-quote prices)."""
    quote = contract._obj(data, "quote")
    entries = quote.get("lines_to_repick")
    if not isinstance(entries, list):
        return None
    for entry in entries:
        if not isinstance(entry, dict) or entry.get("line_ref") != line_ref or entry.get("reason") != CODE:
            continue
        options: list[contract.PriceOption] = []
        for item in entry.get("price_options") or []:
            if isinstance(item, dict) and isinstance(item.get("default"), bool):
                ref = item.get("price_option_ref")
                if isinstance(ref, str) and contract._ID.match(ref):
                    options.append(contract.PriceOption(ref, item["default"]))
        return RepickLine(line_ref, tuple(options[: contract.PRICE_OPTIONS_MAX]))
    return None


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
