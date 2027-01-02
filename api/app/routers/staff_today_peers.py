"""``GET /crm/staff/v1/today/peers``: what waits for the signed-in AA staff member in CIS and Booking, for the staff
console's Today and its Apps menu (AA-1390, root ADR 0025 decision 6.2; :mod:`app.workqueue_peers`).

Any staff member of the class (``crm-ops`` or ``crm-support``), no parameters: the owning app decides what this person
may count, from the person's own token. Always 200 with one entry per peer and its state; a peer that does not answer is
a state, never an error of this route and never a 0. ``Cache-Control: no-store``. No database read but the settings
snapshot, no audit event.
"""

from __future__ import annotations

from fastapi import Request, Response

from app import workqueue_relay_settings
from app.auth.identity_config import STAFF
from app.auth.route_guard import class_router
from app.workqueue_peers import PeersOut

router = class_router(STAFF, tags=["staff-today"])


@router.get("/today/peers", summary="Open-item counts of the signed-in person in CIS and Booking (counts only)")
async def today_peers(request: Request, response: Response) -> PeersOut:
    response.headers["Cache-Control"] = "no-store"
    values = await workqueue_relay_settings.current(request.app.state.settings.environment)
    # Set by the class guard from the token it verified; absent (nothing is sent) whenever that did not happen.
    session = getattr(request.state, "workforce", None)
    return await request.app.state.workqueue_relay.fetch_peers(session, values)
