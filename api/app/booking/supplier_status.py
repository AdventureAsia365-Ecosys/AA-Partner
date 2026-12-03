"""The supplier state of an AA line (AA-1357, Jira PR-33 pipeline steps 1 to 3; contract booking.b2b.v1 1.15).

Before an agency quotes an AA line, Booking asks AA's suppliers (hotel, transport, guide) to confirm. The quote answer
carries the line's ``supplier_request`` (:func:`app.booking.contract.supplier_request`), stored by the quote sync on
``crm.booking_line.aa_supplier_state`` / ``aa_supplier_due_at`` (crm-093); every later change comes as a
``line.supplier_status`` event, applied here:

- ``waiting`` + due time: the agency line reads "Waiting for supplier, due <time>";
- ``confirmed`` / ``price_changed`` (the supplier confirmed at a new net: Booking requotes, the agency sees the new
  price on its next quote) / ``declined`` / ``not_requested`` (every request withdrawn).

The event changes only these two columns of the AA line it names (``line_ref`` = the CRM line id), never its status,
price or hold.
"""

from __future__ import annotations

import uuid

from app.booking import contract
from app.tenancy import SystemContext

STATE_SQL = """
UPDATE crm.booking_line
   SET aa_supplier_state = $2, aa_supplier_due_at = $3
 WHERE booking_line_id = $1 AND supplier_kind = 'aa'
RETURNING booking_line_id, trip_id
"""


def _line_id(ev: contract.Event) -> uuid.UUID | None:
    try:
        return uuid.UUID(ev.line_ref) if ev.line_ref else None
    except ValueError:
        return None


async def apply_event(ctx: SystemContext, ev: contract.Event) -> tuple[str, str]:
    """``line.supplier_status``: store the line's supplier state and due time. Without a readable line or a known
    state the event is ``supplier_status_incomplete``; a line the CRM does not hold is ``unknown_line``."""
    line_id = _line_id(ev)
    if line_id is None or ev.supplier_state is None:
        return "ignored", "supplier_status_incomplete"
    row = await ctx.conn.fetchrow(STATE_SQL, line_id, ev.supplier_state, ev.supplier_due_at)
    if row is None:
        return "ignored", "unknown_line"
    ctx.audit("aa_sync", "allowed", "booking_line", str(line_id), reason=f"supplier_{ev.supplier_state}")
    return "applied", "line_supplier_status"
