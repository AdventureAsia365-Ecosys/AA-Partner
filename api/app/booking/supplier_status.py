"""The supplier state of an AA line (AA-1357, Jira PR-33 pipeline steps 1 to 3; contract booking.b2b.v1 1.15).

Before an agency quotes an AA line, Booking asks AA's suppliers (hotel, transport, guide) to confirm. The quote answer
carries the line's ``supplier_request`` (:func:`app.booking.contract.supplier_request`), stored by the quote sync on
``crm.booking_line.aa_supplier_state`` / ``aa_supplier_due_at`` (crm-093); every later change comes as a
``line.supplier_status`` event, applied here:

- ``waiting`` + due time: the agency line reads "Waiting for supplier, due <time>";
- ``confirmed`` / ``price_changed`` (the supplier confirmed at a new net; AA updates the price, the agency is not
  asked to requote: a requote would reuse the same request) / ``declined`` / ``not_requested`` (every request
  withdrawn).

The event changes only these two columns of the AA line it names (``line_ref`` = the CRM line id), never its status,
price or hold, and only while the line still holds the quote the event names (``quote_id``): an answer to a request
a requote has since superseded (the line now waits on a new request) is ``supplier_status_stale``.

**A client's choice** (AA-1358, PR-33 step 3 to 4): the hold set of a sent builder version asks AA's suppliers too
(:mod:`app.proposals.holds`); its ``line_ref`` is an option id. An event that names no AA line but an AA option of a
version whose hold is that quote (``crm.proposal.hold_quote_id``) moves the option: ``confirmed`` / ``price_changed``
→ ``instant`` (the client may now book it), ``declined`` → ``sold_out`` (the client's pick on it is dropped and the
block falls back to its default, as when Booking answers sold out; the trip owner gets a bell item), ``waiting`` /
``not_requested`` → back to ``on_request`` when it was ``instant`` (a supplier must confirm it again: not bookable).
Outcome ``option_supplier_status``.
"""

from __future__ import annotations

import uuid

from app.booking import contract
from app.proposals import events, holds
from app.tenancy import SystemContext

STATE_SQL = """
UPDATE crm.booking_line
   SET aa_supplier_state = $2, aa_supplier_due_at = $3
 WHERE booking_line_id = $1 AND supplier_kind = 'aa' AND bk_quote_id = $4
RETURNING booking_line_id, trip_id
"""
HELD_SQL = "SELECT EXISTS (SELECT 1 FROM crm.booking_line WHERE booking_line_id = $1 AND supplier_kind = 'aa')"
# AA-1358: the AA option of an open version whose hold set is the event's quote.
OPTION_SQL = """
SELECT o.option_id, o.proposal_id, o.trip_id, o.title, o.availability
  FROM crm.option o JOIN crm.proposal p ON p.proposal_id = o.proposal_id
 WHERE o.option_id = $1 AND o.source = 'aa' AND o.deleted_at IS NULL AND p.hold_quote_id = $2
   AND p.status IN ('published', 'sent')
"""


def _line_id(ev: contract.Event) -> uuid.UUID | None:
    try:
        return uuid.UUID(ev.line_ref) if ev.line_ref else None
    except ValueError:
        return None


async def apply_event(ctx: SystemContext, ev: contract.Event) -> tuple[str, str]:
    """``line.supplier_status``: store the line's supplier state and due time. Without a readable line, a known
    state or the quote the event is ``supplier_status_incomplete``; a line the CRM does not hold is ``unknown_line``;
    a line that holds another quote now is ``supplier_status_stale`` (its quote answer already set the state)."""
    line_id = _line_id(ev)
    if line_id is None or ev.supplier_state is None or ev.quote_id is None:
        return "ignored", "supplier_status_incomplete"
    row = await ctx.conn.fetchrow(STATE_SQL, line_id, ev.supplier_state, ev.supplier_due_at, ev.quote_id)
    if row is None:
        if await ctx.conn.fetchval(HELD_SQL, line_id):
            return "ignored", "supplier_status_stale"
        return await _apply_option(ctx, line_id, ev)
    ctx.audit("aa_sync", "allowed", "booking_line", str(line_id), reason=f"supplier_{ev.supplier_state}")
    return "applied", "line_supplier_status"


async def _apply_option(ctx: SystemContext, option_id: uuid.UUID, ev: contract.Event) -> tuple[str, str]:
    """AA-1358: the event names an AA option of a client's choice (the hold set's quote)."""
    option = await ctx.conn.fetchrow(OPTION_SQL, option_id, ev.quote_id)
    if option is None:
        return "ignored", "unknown_line"
    if ev.supplier_state in holds.SUPPLIER_CONFIRMED:
        await holds.confirm_options(ctx, [str(option_id)])
    elif ev.supplier_state in holds.SUPPLIER_OPEN:
        await holds.reopen_options(ctx, [str(option_id)])
    elif ev.supplier_state == holds.DECLINED and option["availability"] != "sold_out":
        await holds.sell_out(ctx, option["proposal_id"], [str(option_id)])
        detail = {"options": [option["title"]], "source": "supplier_declined"}
        await events.record(ctx, option["trip_id"], events.OPTION_SOLD_OUT, proposal_id=option["proposal_id"],
                            bell=True, detail=detail)  # fmt: skip
    ctx.audit("aa_sync", "allowed", "option", str(option_id), reason=f"supplier_{ev.supplier_state}")
    return "applied", "option_supplier_status"
