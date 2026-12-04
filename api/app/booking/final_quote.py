"""AA's final price of an AA hold (AA-1359; Jira PR-33 rule R3; contract booking.b2b.v1 1.18, Booking bk-083).

Every AA price is **provisional** until AA confirms: AA asks its suppliers first (AA-1357), and once every supplier
of a hold confirmed and one confirmed at a new net, Booking prices the hold again from the confirmed nets with the
same margin (the **final quote**). A lower price applies at once; a higher one waits until the agency accepts it, or
declines it (the hold goes at no charge). The CRM learns it from the feed event ``hold.final_quote`` and reads the
prices from ``GET /holds/{id}``.

- **An AA line** (an agent's AA line, or the lines an accepted proposal wrote): the event marks the line's
  ``aa_final`` status and queues a ``refresh`` of the line (``crm_booking_sync`` reads the hold). A hold answer
  (refresh, hold, accept) is applied by :func:`apply_hold`: ``aa_final`` takes the final quote (status, hash, the
  line's final and first price); when the hold now holds another quote (the final quote applied or was accepted) the
  line takes its quote id, hash and AA cost (the AA price on the line follows AA's final price; the "Bookings with
  AA" mismatch flag then compares AA's invoice with the final price). While the final price waits, the line offers
  ``accept_final`` / ``decline_final`` and no ``confirm``.
- **A proposal's hold set** (the client's choice, before the client accepts, AA-1358): the event sets
  ``crm.proposal.hold_final_status``; a final price waiting for the agency puts the version's AA options back on
  request (the client cannot accept meanwhile) and rings the trip owner's bell (``proposal.aa_final_quote``). The
  builder shows the amounts read live (:func:`proposal_view`) and the owner / agent decides
  (:func:`decide_proposal`): accept (the options are bookable again) or decline (Booking lets the hold go; the
  version's hold is cleared, so the next client check holds anew and AA asks its suppliers again).
"""

from __future__ import annotations

import json
import uuid
from decimal import Decimal
from typing import Any

from app.booking import contract
from app.booking.client import BookingClient
from app.errors import Conflict, NotFound
from app.proposals import events
from app.tenancy import AnyContext

AWAITING, ACCEPTED, DECLINED, APPLIED = "awaiting_acceptance", "accepted", "declined", "applied"

LINES_SQL = """
SELECT booking_line_id, trip_id FROM crm.booking_line
 WHERE supplier_kind = 'aa' AND bk_hold_id = $1 AND status <> 'cancelled' AND deleted_at IS NULL
 ORDER BY booking_line_id
   FOR UPDATE
"""
MARK_LINE_SQL = """
UPDATE crm.booking_line SET aa_final = coalesce(aa_final, '{}'::jsonb) || jsonb_build_object('status', $2::text)
 WHERE booking_line_id = $1
"""
REFRESH_SQL = """
INSERT INTO crm.aa_request (trip_id, booking_line_id, kind) VALUES ($1, $2, 'refresh')
ON CONFLICT (tenant_id, booking_line_id, kind) WHERE status = 'pending' AND deleted_at IS NULL DO NOTHING
"""
PROPOSALS_SQL = """
SELECT proposal_id, trip_id, hold_final_status FROM crm.proposal
 WHERE kind = 'builder' AND hold_id = $1 AND status IN ('published', 'sent')
 ORDER BY proposal_id
   FOR UPDATE
"""
MARK_PROPOSAL_SQL = "UPDATE crm.proposal SET hold_final_status = $2 WHERE proposal_id = $1"
# The version's hold now holds the final quote (applied or accepted): later supplier events name it.
HOLD_QUOTE_SQL = "UPDATE crm.proposal SET hold_quote_id = $2 WHERE proposal_id = $1 AND hold_id = $3"
OPEN_PROPOSAL_SQL = """
SELECT proposal_id, trip_id, hold_final_status FROM crm.proposal
 WHERE kind = 'builder' AND proposal_id = $1 AND status IN ('published', 'sent')
   FOR UPDATE
"""
AA_OPTIONS_SQL = """
SELECT option_id::text AS option_id FROM crm.option
 WHERE proposal_id = $1 AND source = 'aa' AND deleted_at IS NULL
"""
CLEAR_HOLD_SQL = """
UPDATE crm.proposal SET hold_id = NULL, hold_quote_id = NULL, hold_expires_at = NULL, hold_selection_sha256 = NULL,
       hold_placed_at = NULL
 WHERE proposal_id = $1 AND hold_id = $2
"""
LINE_FINAL_SQL = "UPDATE crm.booking_line SET aa_final = $2::jsonb WHERE booking_line_id = $1"
LINE_QUOTE_SQL = "UPDATE crm.booking_line SET bk_quote_id = $2, aa_price_hash = $3 WHERE booking_line_id = $1"
MONEY_SQL = "SELECT crm.booking_line_aa_money($1, $2, $3, $4, $5, $6)"
PROPOSAL_SQL = """
SELECT proposal_id, trip_id, kind, status, hold_id, hold_final_status FROM crm.proposal
 WHERE proposal_id = $1 AND deleted_at IS NULL
"""


def _money(amount: Decimal | None) -> str | None:
    return None if amount is None else format(amount, "f")


# ── The feed ─────────────────────────────────────────────────────────────────────────────────────


async def apply_event(ctx: AnyContext, ev: contract.Event) -> tuple[str, str]:
    """``hold.final_quote``: the AA lines of the hold are marked and refreshed; an open builder version holding it
    follows the status. ``final_quote_incomplete`` without a hold or a known status; ``unknown_hold`` when the CRM
    holds neither."""
    if ev.hold_id is None or ev.final_status is None:
        return "ignored", "final_quote_incomplete"
    lines = await ctx.conn.fetch(LINES_SQL, ev.hold_id)
    for row in lines:
        await ctx.conn.execute(MARK_LINE_SQL, row["booking_line_id"], ev.final_status)
        await ctx.conn.execute(REFRESH_SQL, row["trip_id"], row["booking_line_id"])
        ctx.audit("aa_sync", "allowed", "booking_line", str(row["booking_line_id"]), reason=f"final_{ev.final_status}")
    proposals = await ctx.conn.fetch(PROPOSALS_SQL, ev.hold_id)
    for row in proposals:
        await _proposal_status(ctx, row, ev.hold_id, ev.final_status, ev.quote_id)
    if not lines and not proposals:
        return "ignored", "unknown_hold"
    return "applied", "hold_final_quote"


async def _proposal_status(ctx: AnyContext, row: Any, hold_id: str, status: str, final_quote_id: str | None) -> None:
    """A builder version's hold was priced again (or decided): its AA options follow."""
    from app.proposals import holds  # noqa: PLC0415 — app.proposals.holds imports the booking contract modules

    await ctx.conn.execute(MARK_PROPOSAL_SQL, row["proposal_id"], status)
    options = [r["option_id"] for r in await ctx.conn.fetch(AA_OPTIONS_SQL, row["proposal_id"])]
    if status == AWAITING:
        await holds.reopen_options(ctx, options)  # not bookable until the agency accepts AA's final price
        if row["hold_final_status"] != AWAITING:
            await events.record(ctx, row["trip_id"], events.AA_FINAL_QUOTE, proposal_id=row["proposal_id"],
                                bell=True, detail={"status": status})  # fmt: skip
    elif status == ACCEPTED:
        await holds.confirm_options(ctx, options)
    if status in (APPLIED, ACCEPTED) and final_quote_id:
        await ctx.conn.execute(HOLD_QUOTE_SQL, row["proposal_id"], final_quote_id, hold_id)
    elif status == DECLINED:
        await ctx.conn.execute(CLEAR_HOLD_SQL, row["proposal_id"], hold_id)
        await holds.reopen_options(ctx, options)
    ctx.audit("aa_sync", "allowed", "proposal", str(row["proposal_id"]), reason=f"final_{status}")


# ── A hold answer on an AA line ──────────────────────────────────────────────────────────────────


def line_final(hold: contract.Hold, line_ref: str) -> dict[str, Any] | None:
    """The ``aa_final`` of one line from a hold answer (None when the hold was never priced again)."""
    final = hold.final
    if final is None:
        return None
    provisional = None
    if hold.quote is not None and final.status == AWAITING:
        provisional = hold.quote.line_prices.get(line_ref)
    return {
        "status": final.status,
        "price_hash": final.price_hash,
        "b2b_price": _money(final.line_prices.get(line_ref)),
        "b2b_provisional_price": _money(provisional),
        "currency": final.currency,
        "b2b_total": _money(final.total),
        "b2b_provisional_total": _money(final.provisional_total),
    }


async def apply_hold(ctx: AnyContext, line: dict[str, Any], hold: contract.Hold) -> bool:
    """Apply a hold answer to one AA line: its ``aa_final``, and its quote, hash and AA cost when the hold now holds
    another quote (AA's final price applied or was accepted). Returns whether the price moved."""
    line_id = line["booking_line_id"]
    ref = str(line_id)
    final = line_final(hold, ref)
    if final is not None:
        previous = line.get("aa_final")
        previous = json.loads(previous) if isinstance(previous, str) else previous
        first = previous.get("b2b_provisional_price") if isinstance(previous, dict) else None
        if first and final["b2b_provisional_price"] is None:
            final["b2b_provisional_price"] = first  # keep the first price for the view
        await ctx.conn.execute(LINE_FINAL_SQL, line_id, json.dumps(final, sort_keys=True))
    quote = hold.quote
    if quote is None or hold.status != "active" or quote.price_hash == line.get("aa_price_hash"):
        return False
    price = quote.line_prices.get(ref)
    if price is None:
        return False
    await ctx.conn.execute(LINE_QUOTE_SQL, line_id, quote.quote_id, quote.price_hash)
    await ctx.conn.fetchval(MONEY_SQL, line_id, "cost", price, quote.currency, quote.rate_per_usd, quote.rate_date)
    ctx.audit("aa_sync", "allowed", "booking_line", ref, reason="final_price_applied")
    return True


# ── A proposal's hold set: the agency decides ────────────────────────────────────────────────────


async def proposal_row(ctx: AnyContext, proposal_id: uuid.UUID) -> Any:
    row = await ctx.conn.fetchrow(PROPOSAL_SQL, proposal_id)
    if row is None or row["kind"] != "builder":
        raise NotFound("proposal_not_found")
    return row


async def proposal_view(client: BookingClient, tenant_id: uuid.UUID, row: Any) -> dict[str, Any]:
    """AA's final price of the version's hold, read live (no transaction held): status, both totals (``b2b_*``:
    margin data), currency. ``status`` None when AA never priced the hold again."""
    if not row["hold_id"] or row["hold_final_status"] is None:
        return {"status": row["hold_final_status"], "b2b_total": None, "b2b_provisional_total": None, "currency": None}
    hold = contract.hold(await client.get_hold(tenant_id, row["hold_id"]))
    final = hold.final
    return {
        "status": final.status if final else row["hold_final_status"],
        "b2b_total": _money(final.total) if final else None,
        "b2b_provisional_total": _money(final.provisional_total) if final else None,
        "currency": final.currency if final else None,
    }


async def decide_proposal(
    client: BookingClient, tenant_id: uuid.UUID, row: Any, decision: str
) -> tuple[contract.Hold, str]:
    """Send the agency's decision to Booking (no transaction held); returns the hold answer and the new status. 409
    ``final_quote_not_pending`` when the version's hold has no final price waiting."""
    if row["status"] not in ("published", "sent") or not row["hold_id"] or row["hold_final_status"] != AWAITING:
        raise Conflict("final_quote_not_pending", "AA has no final price waiting for this proposal")
    current = contract.hold(await client.get_hold(tenant_id, row["hold_id"]))
    if current.final is None or current.final.status != AWAITING:
        raise Conflict("final_quote_not_pending", "AA has no final price waiting for this proposal")
    if decision == "accept":
        return contract.hold(await client.accept_final(tenant_id, row["hold_id"], current.final.price_hash)), ACCEPTED
    return contract.hold(await client.decline_final(tenant_id, row["hold_id"])), DECLINED


async def record_decision(ctx: AnyContext, row: Any, hold: contract.Hold, status: str) -> None:
    """The decision Booking took, applied to the version (its own transaction): accepted → the AA options are
    bookable again and the version holds the final quote; declined → the version's hold is cleared."""
    fresh = await ctx.conn.fetchrow(OPEN_PROPOSAL_SQL, row["proposal_id"])
    if fresh is None:
        return
    await _proposal_status(ctx, fresh, row["hold_id"], status, hold.quote.quote_id if hold.quote else None)
