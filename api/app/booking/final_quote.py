"""AA's final price of an AA hold (AA-1359; Jira PR-33 rule R3; contract booking.b2b.v1 1.18, Booking bk-083).

Every AA price is **provisional** until AA confirms: AA asks its suppliers first (AA-1357), and once every supplier
of a hold confirmed and one confirmed at a new net, Booking prices the hold again from the confirmed nets with the
same margin (the **final quote**). It applies at once, whether it is lower or higher (business owner meeting of
04/12/2026, decision D4b = option C: "apply it at once and report it to the agency, both when it rises and when it
falls"); there is no acceptance step. The CRM learns it from the feed event ``hold.final_quote``, reads the prices
from ``GET /holds/{id}`` and tells the agency: the AA line shows the final price next to the provisional one with the
change, and the trip owner's bell rings.

- **An AA line** (an agent's AA line, or the lines an accepted proposal wrote): the event marks the line's
  ``aa_final`` (status, final quote id), queues a ``refresh`` of the line (``crm_booking_sync`` reads the hold) and
  rings the trip owner's bell once per final quote (``booking.aa_final_price``). A hold answer (refresh, hold) is
  applied by :func:`apply_hold`: ``aa_final`` takes the final quote (status, quote id, hash, direction, the line's
  final and provisional price); the hold now holds the final quote, so the line takes its quote id, hash and AA cost
  (the AA price on the line follows AA's final price; the "Bookings with AA" mismatch flag then compares AA's invoice
  with the final price).
- **Legal guard** (Booking bk-083, tech lead meeting plan of 04/12/2026): a rise after the hold above Booking's
  policy value (Pricing > Policy, seeded 8 %) over the price the agency held at gives the agency a **right to cancel
  the AA booking at no charge** (``free_cancel``; Booking's cancel then charges no fee). ``aa_final`` keeps it with
  the rise (``b2b_increase_pct``) and the value; the line shows it, and the trip owner's bell rings once when the right
  first appears (``booking.aa_free_cancel``).
- **A proposal's hold set** (the client's choice, before the client accepts, AA-1358): the event sets
  ``crm.proposal.hold_final_status`` and moves ``hold_quote_id`` to the final quote (later supplier events name it),
  and rings the trip owner's bell once per final quote (``proposal.aa_final_quote``). The builder shows the amounts
  read live (:func:`proposal_view`); the options stay bookable (nothing to decide).
"""

from __future__ import annotations

import json
import uuid
from decimal import Decimal
from typing import Any

from app.booking import contract
from app.booking.client import BookingClient
from app.errors import NotFound
from app.proposals import events
from app.tenancy import AnyContext

APPLIED = "applied"

LINES_SQL = """
SELECT booking_line_id, trip_id, aa_final FROM crm.booking_line
 WHERE supplier_kind = 'aa' AND bk_hold_id = $1 AND status <> 'cancelled' AND deleted_at IS NULL
 ORDER BY booking_line_id
   FOR UPDATE
"""
MARK_LINE_SQL = """
UPDATE crm.booking_line
   SET aa_final = coalesce(aa_final, '{}'::jsonb) || jsonb_build_object('status', $2::text, 'quote_id', $3::text)
 WHERE booking_line_id = $1
"""
REFRESH_SQL = """
INSERT INTO crm.aa_request (trip_id, booking_line_id, kind) VALUES ($1, $2, 'refresh')
ON CONFLICT (tenant_id, booking_line_id, kind) WHERE status = 'pending' AND deleted_at IS NULL DO NOTHING
"""
PROPOSALS_SQL = """
SELECT proposal_id, trip_id, hold_quote_id FROM crm.proposal
 WHERE kind = 'builder' AND hold_id = $1 AND status IN ('published', 'sent')
 ORDER BY proposal_id
   FOR UPDATE
"""
# The version's hold now holds the final quote: later supplier events name it.
MARK_PROPOSAL_SQL = """
UPDATE crm.proposal SET hold_final_status = $2, hold_quote_id = coalesce($3, hold_quote_id)
 WHERE proposal_id = $1 AND hold_id = $4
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


def _json(value: Any) -> Any:
    return json.loads(value) if isinstance(value, str) else value


# ── The feed ─────────────────────────────────────────────────────────────────────────────────────


async def apply_event(ctx: AnyContext, ev: contract.Event) -> tuple[str, str]:
    """``hold.final_quote``: the AA lines of the hold are marked and refreshed, an open builder version holding it
    follows, and the trip owner's bell rings once per final quote. ``final_quote_incomplete`` without a hold or a
    known status; ``unknown_hold`` when the CRM holds neither."""
    if ev.hold_id is None or ev.final_status is None:
        return "ignored", "final_quote_incomplete"
    lines = await ctx.conn.fetch(LINES_SQL, ev.hold_id)
    rung: set[uuid.UUID] = set()
    for row in lines:
        previous = _json(row["aa_final"])
        new = not isinstance(previous, dict) or previous.get("quote_id") != ev.quote_id
        await ctx.conn.execute(MARK_LINE_SQL, row["booking_line_id"], ev.final_status, ev.quote_id)
        await ctx.conn.execute(REFRESH_SQL, row["trip_id"], row["booking_line_id"])
        ctx.audit("aa_sync", "allowed", "booking_line", str(row["booking_line_id"]), reason="final_price_reported")
        if new and row["trip_id"] not in rung:  # one bell line per trip and final quote (a repeated event rings none)
            rung.add(row["trip_id"])
            await events.record(ctx, row["trip_id"], events.AA_FINAL_PRICE, bell=True,
                                detail={"booking_line_id": str(row["booking_line_id"])})  # fmt: skip
    proposals = await ctx.conn.fetch(PROPOSALS_SQL, ev.hold_id)
    for row in proposals:
        await _proposal_status(ctx, row, ev.hold_id, ev.final_status, ev.quote_id)
    if not lines and not proposals:
        return "ignored", "unknown_hold"
    return "applied", "hold_final_quote"


async def _proposal_status(ctx: AnyContext, row: Any, hold_id: str, status: str, final_quote_id: str | None) -> None:
    """A builder version's hold was priced again: the version holds the final quote, the owner hears of it once."""
    new = final_quote_id is not None and row["hold_quote_id"] != final_quote_id
    await ctx.conn.execute(MARK_PROPOSAL_SQL, row["proposal_id"], status, final_quote_id, hold_id)
    if new:
        await events.record(ctx, row["trip_id"], events.AA_FINAL_QUOTE, proposal_id=row["proposal_id"], bell=True,
                            detail={"status": status})  # fmt: skip
    ctx.audit("aa_sync", "allowed", "proposal", str(row["proposal_id"]), reason="final_price_reported")


# ── A hold answer on an AA line ──────────────────────────────────────────────────────────────────


def change(final: Decimal | None, provisional: Decimal | None) -> Decimal | None:
    """The signed change of a price (final - provisional), or None when either is unknown."""
    if final is None or provisional is None:
        return None
    return final - provisional


def line_final(hold: contract.Hold, line_ref: str, previous: Any = None) -> dict[str, Any] | None:
    """The ``aa_final`` of one line from a hold answer (None when the hold was never priced again). The line's
    provisional price comes from the answer; an older answer without it keeps the one stored before."""
    final = hold.final
    if final is None:
        return None
    price = final.line_prices.get(line_ref)
    provisional = final.provisional_line_prices.get(line_ref)
    kept = previous.get("b2b_provisional_price") if isinstance(previous, dict) else None
    return {
        "status": final.status,
        "quote_id": final.quote_id,
        "price_hash": final.price_hash,
        "direction": final.direction,
        "b2b_price": _money(price),
        "b2b_provisional_price": _money(provisional) if provisional is not None else kept,
        "currency": final.currency,
        "b2b_total": _money(final.total),
        "b2b_provisional_total": _money(final.provisional_total),
        # The legal guard: the agency may cancel the AA booking at no charge (a rise after the hold above the policy).
        "free_cancel": final.free_cancel,
        "b2b_increase_pct": _money(final.increase_pct),
        "free_cancel_above_pct": _money(final.free_cancel_above_pct),
    }


async def apply_hold(ctx: AnyContext, line: dict[str, Any], hold: contract.Hold) -> bool:
    """Apply a hold answer to one AA line: its ``aa_final``, and its quote, hash and AA cost when the hold now holds
    another quote (AA's final price applied). Returns whether the price moved."""
    line_id = line["booking_line_id"]
    ref = str(line_id)
    previous = _json(line.get("aa_final"))
    final = line_final(hold, ref, previous)
    if final is not None:
        await ctx.conn.execute(LINE_FINAL_SQL, line_id, json.dumps(final, sort_keys=True))
        if final["free_cancel"] and not (isinstance(previous, dict) and previous.get("free_cancel") is True):
            await _free_cancel_news(ctx, line)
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


async def _free_cancel_news(ctx: AnyContext, line: dict[str, Any]) -> None:
    """The right to cancel at no charge first appears on the line: the trip owner hears of it once, audited."""
    ref = str(line["booking_line_id"])
    ctx.audit("aa_sync", "allowed", "booking_line", ref, reason="free_cancel_reported")
    if line.get("trip_id") is not None:
        await events.record(ctx, line["trip_id"], events.AA_FREE_CANCEL, bell=True, detail={"booking_line_id": ref})


# ── A proposal's hold set: what the builder shows ────────────────────────────────────────────────


async def proposal_row(ctx: AnyContext, proposal_id: uuid.UUID) -> Any:
    row = await ctx.conn.fetchrow(PROPOSAL_SQL, proposal_id)
    if row is None or row["kind"] != "builder":
        raise NotFound("proposal_not_found")
    return row


async def proposal_view(client: BookingClient, tenant_id: uuid.UUID, row: Any) -> dict[str, Any]:
    """AA's final price of the version's hold, read live (no transaction held): status, direction, both totals and
    the change (``b2b_*``: margin data), currency. ``status`` None when AA never priced the hold again."""
    empty = {"status": row["hold_final_status"], "direction": None, "b2b_total": None, "b2b_provisional_total": None,
             "b2b_change": None, "currency": None, "free_cancel": False, "b2b_increase_pct": None,
             "free_cancel_above_pct": None}  # fmt: skip
    if not row["hold_id"] or row["hold_final_status"] is None:
        return empty
    final = contract.hold(await client.get_hold(tenant_id, row["hold_id"])).final
    if final is None:
        return empty
    return {
        "status": final.status,
        "direction": final.direction,
        "b2b_total": _money(final.total),
        "b2b_provisional_total": _money(final.provisional_total),
        "b2b_change": _money(change(final.total, final.provisional_total)),
        "currency": final.currency,
        "free_cancel": final.free_cancel,
        "b2b_increase_pct": _money(final.increase_pct),
        "free_cancel_above_pct": _money(final.free_cancel_above_pct),
    }
