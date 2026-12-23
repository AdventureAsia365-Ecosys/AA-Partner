"""How the Booking sync applies a final refusal of an AA request to the lines (split out of :mod:`app.booking.sync`,
file size and complexity ratchets; AA-947, AA-952, AA-1355).

- **A refusal** (:func:`apply_refusal`): the line's sub-status follows :data:`REFUSED_SUB` (a first quote Booking
  refused, or any refused confirm, reads ``failed``); an expired hold marks the trip commitment expired; a refused
  confirm acts on the whole Booking hold (the other lines of its set follow) and opens the trip owner's urgent "AA
  could not confirm" task (AA-952).
- **AA's final price rose** (1.20, AA-1355, root ADR 0024 decision 7d): Booking refuses a confirm presenting the price
  from before its final price rose with ``final_quote_changed`` (409) and books nothing. The hold is still live, so
  the lines keep ``held`` (``confirm`` stays offered) and say why (``aa_result_code``). The refresh path:
  :func:`reread_hold` reads the hold at once, so the line takes the final quote's hash and price (the sync's hold
  branch), and the other lines of the set (or the line, when the re-read failed) get a ``refresh`` request. The owner
  gets an urgent task of its own, :data:`PRICE_ROSE_TASK` ("AA's final price rose: tell the client, then confirm
  again"), not "AA could not confirm": nothing failed, the client should hear of the new price before the next
  confirm. Booking answers 410 ``hold_expired`` (never this) for an expired or released hold, so this path only meets a
  live hold.
"""

from __future__ import annotations

import uuid
from typing import Any

from app.booking import contract, proposal_lines, repick
from app.booking.client import BookingClient, BookingRefusal, BookingUnavailable
from app.booking.incidents import TASK_SQL
from app.tenancy import SystemContext

PRICE_ROSE = "final_quote_changed"
PRICE_ROSE_TASK = "aa_price_rose"  # 1.20: tell the client of AA's higher final price, then confirm again

# A final refusal -> the line's sub-status (None = unchanged).
REFUSED_SUB = {
    "sold_out": "sold_out",
    "tour_not_served": "not_served",
    "not_offered": "not_served",  # AA-1189 D2 (1.13): outside the agency's assortment, like a tour AA stopped selling
    "hold_expired": "expired",
    "unknown_partner": "failed",
    "forbidden": "failed",
}

SUB_SQL = "UPDATE crm.booking_line SET aa_sub_status = $2, aa_result_code = $3 WHERE booking_line_id = $1"
RESULT_SQL = "UPDATE crm.booking_line SET aa_result_code = $2 WHERE booking_line_id = $1"
COMMIT_SQL = """
INSERT INTO crm.trip_commitment (trip_id, kind, line_status, source_ref, checked_at)
VALUES ($1, 'aa_line', $2, $3, now())
ON CONFLICT (tenant_id, kind, source_ref) DO UPDATE SET line_status = EXCLUDED.line_status, checked_at = now()
"""
REFRESH_SQL = """
INSERT INTO crm.aa_request (trip_id, booking_line_id, kind) VALUES ($1, $2, $3)
ON CONFLICT (tenant_id, booking_line_id, kind) WHERE status = 'pending' AND deleted_at IS NULL DO NOTHING
RETURNING aa_request_id
"""


async def reread_hold(client: BookingClient, tenant_id: uuid.UUID, hold_id: str, line_id: str) -> contract.Hold | None:
    """1.20: the hold after ``final_quote_changed`` (None when the re-read failed: a refresh request follows)."""
    try:
        return contract.hold(await client.get_hold(tenant_id, hold_id), line_id)
    except (BookingRefusal, BookingUnavailable, contract.ContractError):
        return None


async def apply_refusal(
    ctx: SystemContext, kind: str, cur: dict[str, Any], siblings: list[uuid.UUID], code: str | None, reread: bool
) -> None:
    """Write a final refusal on the line (and, for a confirm, on the other lines of its hold set). ``reread``: the
    sync re-read the hold after ``final_quote_changed`` (the line takes the final price from it)."""
    if code == PRICE_ROSE:
        await _price_rose(ctx, cur, siblings, reread)
        return
    if code == repick.CODE:  # 1.26 (AA-1466): a hold of a price option AA withdrew since the quote
        await repick.flag(ctx, cur)
        return
    line_id, trip_id = cur["booking_line_id"], cur["trip_id"]
    sub = REFUSED_SUB.get(code or "")
    if sub is None and (cur["aa_sub_status"] == "pending" or kind == "confirm"):
        sub = "failed"  # a first quote Booking refused ("Ask AA"), or a confirm it refused (AA-952)
    if sub is not None:
        await ctx.conn.execute(SUB_SQL, line_id, sub, code)
    else:
        await ctx.conn.execute(RESULT_SQL, line_id, code)
    if sub == "expired" and cur["bk_hold_id"]:
        await ctx.conn.execute(COMMIT_SQL, trip_id, "expired", cur["bk_hold_id"])
    if kind == "confirm":
        for other in siblings:
            await ctx.conn.execute(SUB_SQL, other, sub, code)
            ctx.audit("aa_sync", "allowed", "booking_line", str(other), reason=f"confirm_{code}"[:40])
        await ctx.conn.execute(TASK_SQL, trip_id, proposal_lines.CONFIRM_FAILED_TASK)


async def _price_rose(ctx: SystemContext, cur: dict[str, Any], siblings: list[uuid.UUID], reread: bool) -> None:
    trip_id = cur["trip_id"]
    for line_id in [cur["booking_line_id"], *siblings]:
        await ctx.conn.execute(RESULT_SQL, line_id, PRICE_ROSE)
        if line_id != cur["booking_line_id"] or not reread:
            await ctx.conn.fetchval(REFRESH_SQL, trip_id, line_id, "refresh")
        ctx.audit("aa_sync", "allowed", "booking_line", str(line_id), reason="confirm_final_quote_changed")
    await ctx.conn.execute(TASK_SQL, trip_id, PRICE_ROSE_TASK)
