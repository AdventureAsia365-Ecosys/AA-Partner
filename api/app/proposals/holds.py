"""One Booking hold set per published version (card CRM-21b, AA-950; design v3 F6.4, §3.5, §5.2, Fix A3, C31, C-12;
migration crm-021). Called by :mod:`app.proposals.public` in steps, so no connection is held while Booking answers
(the AA-947 rule):

1. :func:`plan` (inside the client link's transaction): which AA options the client's choice holds (an agency item
   is never held); a choice that breaks one of the agency's rules is not held (``conflict``); whether the current hold
   still covers it (then nothing is asked); a hold request already in flight (``replay`` when it got as far as its
   quote, ``busy`` while another screen is still quoting). Otherwise a new request: for every hold after the
   version's first (a **re-check**: the hold expired or the client changed an AA pick) the daily limit, at most
   :data:`MAX_RECHECKS` a UTC day per version, counted before Booking is asked, so a 4th re-check is refused without
   a hold ("Ask your agent", card R). The re-check and the request's key (``<ref>:v<version>:a<attempt>``, one per
   new request) are reserved in this transaction (two devices cannot both pass).
2. :func:`place` (no transaction): one quote of every chosen AA line (``proposal_ref`` = ``crm-proposal:<id>``,
   ``proposal_version`` = the version, ``line_ref`` = the option, AA-1358: ``request_suppliers`` so AA asks its
   suppliers for the client's choice; a requote asking the same reuses their answers). A line the quote answers
   ``sold_out`` (or whose supplier declined) stops it
   there and the current hold is kept (card E: the caller marks the option sold out and the block falls back to its
   default, which the kept hold may well cover). Then the quote is written down as the request in flight
   (``remember``, a short transaction, only while the version is still ``sent``), the version's old hold released
   (Booking keeps one active set per (proposal_ref, version)), and ``POST /holds`` with the request's key. A
   ``replay`` sends the remembered key and quote again: Booking answers with the hold it made when the first answer
   was lost (a timeout after its commit), or makes it now. Booking's quote leaves the version's own live hold out of
   its seat count (AA-Booking ``app.b2b.quotes``), so the seats this client holds never read as sold out to them.
3. :func:`finish` (a new transaction): a hold goes on the version row (id, quote, expiry, the AA choice it covers),
   with the count, and each chosen AA option takes what the hold answer means (AA-1358, :func:`aa_answer`, both
   ways): ``instant`` when AA holds the space or every supplier of it confirmed (the client may book it),
   ``on_request`` while a supplier is open or was never asked (an option confirmed earlier goes back: a requote that
   superseded its request asks anew; ``app.booking.supplier_status`` moves it later); when the old
   hold was released and no new one came, the hold columns are cleared (the page then shows "check availability",
   never a hold Booking no longer has); when the release itself got no answer (a timeout
   or a 5xx: Booking may have released it), the hold leaves the hold columns too and waits in ``hold_release_id``:
   it is never shown or accepted again, and the next request releases it once more first (a no-op when Booking had
   released it), so Booking never refuses the next hold for a set it still keeps; a new hold stored on the row
   (also one a replay recovered) clears ``hold_release_id``, since Booking made it only once that set was gone
   (one active set per version); a replay that stores no hold (refused, gone, or unanswered) parks the row's hold the
   same way, since the lost request may have released it before it died. The request in flight is cleared
   once Booking answered, kept when the answer of ``POST /holds`` was lost (the next request replays it).

:func:`in_flight` tells accept that a hold request of the version is still running (or lost its answer): accept is
refused then, so it never seals a hold that request is about to release.

No personal data goes to Booking: counts by age band and the agent's rooms only.
"""

from __future__ import annotations

import datetime as dt
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

from app.booking import contract
from app.booking.client import BookingClient, BookingRefusal, BookingUnavailable
from app.proposals import builder, client_page, rules
from app.proposals.aa_options import proposal_ref
from app.tenancy import AnyContext

MAX_RECHECKS = client_page.MAX_RECHECKS
# A request in flight that has not reached its quote after this long died (the process stopped): a new one replaces it.
PENDING_STALE = dt.timedelta(minutes=2)

RESERVE_SQL = "UPDATE crm.proposal SET recheck_day = $2, recheck_count_day = $3 WHERE proposal_id = $1"
ATTEMPT_SQL = """
UPDATE crm.proposal SET hold_attempt = $2, hold_pending_key = $3, hold_pending_at = now(), hold_pending_quote_id = NULL,
       hold_pending_price_hash = NULL, hold_pending_selection_sha256 = NULL
 WHERE proposal_id = $1
"""
# Only while the version is still open: a request that lost a race with accept never releases the accepted hold.
REMEMBER_SQL = """
UPDATE crm.proposal SET hold_pending_quote_id = $3, hold_pending_price_hash = $4, hold_pending_selection_sha256 = $5
 WHERE proposal_id = $1 AND hold_pending_key = $2 AND status = 'sent'
RETURNING proposal_id
"""
FORGET_SQL = """
UPDATE crm.proposal SET hold_pending_key = NULL, hold_pending_at = NULL, hold_pending_quote_id = NULL,
       hold_pending_price_hash = NULL, hold_pending_selection_sha256 = NULL
 WHERE proposal_id = $1 AND hold_pending_key = $2
"""
# A new active hold of the version proves a hold waiting for its release is gone (Booking keeps one active or confirmed
# set per (proposal_ref, version) and refuses a second): it is forgotten here too. This matters for a replay, which has
# no release step: its request may have released that hold before its answer was lost (fix round 4).
STORE_SQL = """
UPDATE crm.proposal SET hold_set_ref = $2, hold_id = $3, hold_quote_id = $4, hold_expires_at = $5,
       hold_selection_sha256 = $6, hold_placed_at = now(), hold_count = hold_count + 1, hold_release_id = NULL
 WHERE proposal_id = $1
RETURNING hold_count
"""
CLEAR_HOLD_SQL = """
UPDATE crm.proposal SET hold_id = NULL, hold_quote_id = NULL, hold_expires_at = NULL, hold_selection_sha256 = NULL,
       hold_placed_at = NULL
 WHERE proposal_id = $1 AND hold_id = $2
"""
# The release got no answer: the hold leaves the row's hold columns and waits to be released again.
PARK_SQL = """
UPDATE crm.proposal SET hold_release_id = hold_id, hold_id = NULL, hold_quote_id = NULL, hold_expires_at = NULL,
       hold_selection_sha256 = NULL, hold_placed_at = NULL
 WHERE proposal_id = $1 AND hold_id = $2
"""
RELEASED_SQL = "UPDATE crm.proposal SET hold_release_id = NULL WHERE proposal_id = $1 AND hold_release_id = $2"
# AA-1383: a withdrawn version parks its hold (as PARK_SQL) for :func:`release_withdrawn` after the commit; returns it.
WITHDRAW_SQL = """
UPDATE crm.proposal SET status = 'withdrawn', hold_release_id = coalesce(hold_id, hold_release_id), hold_id = NULL,
       hold_quote_id = NULL, hold_expires_at = NULL, hold_selection_sha256 = NULL, hold_placed_at = NULL
 WHERE proposal_id = $1
RETURNING hold_release_id
"""
# AA-1383 (fix round): a trip that ended (Lost or cancelled more than $1 seconds ago, so past the stage Undo window,
# or with a cancellation) gives its sent version's hold back too, not only its AA lines' holds: the Booking sync parks
# it here (as PARK_SQL), then releases it (:func:`parked_due`, ``BookingSync.version_holds``). An Undo inside the
# window leaves the trip open, so nothing is parked. ``$2`` = at most this many a run. Only a sent version holds
# (REMEMBER_SQL).
# S307 (AA-1209, C4.3 W50 finding 3): the versions to park are picked once (``due``, MATERIALIZED) and the UPDATE
# joins them; the ``IN (subquery ... FOR UPDATE SKIP LOCKED)`` form could be planned as a semi-join that ran the locking
# subquery again for every proposal row of the agency (~68,600 buffers a call, 0 rows). Same rows, same locks.
PARK_CLOSED_SQL = """
WITH due AS MATERIALIZED (
    SELECT q.proposal_id FROM crm.proposal q JOIN crm.trip t ON t.trip_id = q.trip_id
     WHERE q.status = 'sent' AND q.hold_id IS NOT NULL AND q.deleted_at IS NULL
       AND ((t.stage IN ('lost', 'cancelled') AND t.stage_entered_at <= now() - make_interval(secs => $1))
            OR EXISTS (SELECT 1 FROM crm.trip_cancellation x WHERE x.trip_id = t.trip_id))
     ORDER BY q.proposal_id
     LIMIT $2
       FOR UPDATE OF q SKIP LOCKED
)
UPDATE crm.proposal p SET hold_release_id = p.hold_id, hold_id = NULL, hold_quote_id = NULL, hold_expires_at = NULL,
       hold_selection_sha256 = NULL, hold_placed_at = NULL
  FROM due
 WHERE p.proposal_id = due.proposal_id
RETURNING p.proposal_id
"""
# S307: an agency with no sent version holding (or parking) a hold and no withdrawn version parking one (most agencies)
# skips PARK_CLOSED_SQL and PARKED_DUE_SQL: neither can find a row then.
PARKED_GATE_SQL = """
SELECT EXISTS (SELECT 1 FROM crm.proposal p
                WHERE p.deleted_at IS NULL
                  AND ((p.status = 'sent' AND (p.hold_id IS NOT NULL OR p.hold_release_id IS NOT NULL))
                       OR (p.status = 'withdrawn' AND p.hold_release_id IS NOT NULL)))
"""
# The parked holds the sync releases: a withdrawn version's (its release got no answer) and a closed trip's version's
# (the same closed rule as above; a sent version of an open trip is left to its client page, which releases it first).
PARKED_DUE_SQL = """
SELECT p.proposal_id, p.hold_release_id
  FROM crm.proposal p JOIN crm.trip t ON t.trip_id = p.trip_id
 WHERE p.hold_release_id IS NOT NULL AND p.deleted_at IS NULL
   AND (p.status = 'withdrawn'
        OR (p.status = 'sent'
            AND ((t.stage IN ('lost', 'cancelled') AND t.stage_entered_at <= now() - make_interval(secs => $1))
                 OR EXISTS (SELECT 1 FROM crm.trip_cancellation x WHERE x.trip_id = t.trip_id))))
 ORDER BY p.proposal_id
 LIMIT $2
"""
SOLD_OUT_SQL = """
UPDATE crm.option SET availability = 'sold_out', availability_checked_at = now()
 WHERE option_id = ANY($1::uuid[]) AND availability <> 'sold_out'
"""
# AA-1358: AA confirmed an option (every supplier of it said yes, or AA holds the space): the client may book it.
CONFIRM_SQL = """
UPDATE crm.option SET availability = 'instant', availability_checked_at = now()
 WHERE option_id = ANY($1::uuid[]) AND source = 'aa' AND availability = 'on_request'
"""
# AA-1358 review fix: an option AA had confirmed that waits for a supplier again (a re-check asked anew after a requote
# superseded the earlier request, or the hold no longer had AA's space for it): not bookable until it is confirmed.
REOPEN_SQL = """
UPDATE crm.option SET availability = 'on_request', availability_checked_at = now()
 WHERE option_id = ANY($1::uuid[]) AND source = 'aa' AND availability = 'instant'
"""
SUPPLIER_CONFIRMED = frozenset({"confirmed", "price_changed"})
SUPPLIER_OPEN = frozenset({"waiting", "not_requested"})
DECLINED = "declined"
INSTANT, ON_REQUEST = "instant", "on_request"
HELD_AVAILABLE = "available"  # a hold line held from AA's own space (Booking confirms it at once)
DROP_PICKS_SQL = """
DELETE FROM crm.selection WHERE proposal_id = $1 AND option_id = ANY($2::uuid[]) RETURNING option_block_id
"""
PICK_SEQ_SQL = "UPDATE crm.proposal SET selection_seq = selection_seq + 1 WHERE proposal_id = $1"

# remember(key, quote_id, price_hash, selection_sha256) -> False when the request is no longer this version's own
Remember = Callable[[str, str, str, bytes], Awaitable[bool]]


@dataclass
class Plan:
    # none (nothing to hold) | reuse (the hold covers the choice) | refused (re-check limit) | conflict (a rule break)
    # | busy (another screen is quoting) | replay (the request in flight, again) | place (a new request)
    action: str
    proposal_id: uuid.UUID
    version: int
    aa_ids: list[str] = field(default_factory=list)
    body: dict[str, Any] | None = None
    release_hold_id: str | None = None
    idempotency_key: str | None = None
    selection_sha256: bytes | None = None  # the AA choice the request holds
    replay_body: dict[str, Any] | None = None
    rehold: bool = False
    rechecks_left: int = MAX_RECHECKS
    conflicts: list[dict[str, str]] = field(default_factory=list)


@dataclass
class Placed:
    outcome: str  # held | sold_out | refused | unavailable | busy | gone (a replay Booking has nothing for)
    hold: contract.Hold | None = None
    quote_id: str | None = None
    sold_out: list[str] = field(default_factory=list)
    # AA-1358: what the hold answer means for each chosen AA option (:func:`aa_answer`): ``instant`` (AA confirmed it:
    # bookable) or ``on_request`` (AA is still confirming); an option left out keeps its availability
    availability: dict[str, str] = field(default_factory=dict)
    code: str | None = None
    released: str | None = None  # the old hold Booking released on the way
    release_unknown: str | None = None  # the old hold whose release got no answer (Booking may have released it)
    answered: bool = True  # False: the answer of POST /holds was lost (the request stays in flight)


def utc_today(now: dt.datetime) -> dt.date:
    return now.astimezone(dt.UTC).date()


def in_flight(row: Any, now: dt.datetime) -> str | None:
    """Why accept must wait for the version's hold request: ``hold_in_progress`` while one runs (another screen is
    quoting, releasing or holding), ``hold_required`` when one lost its answer (the next "check availability"
    replays it); None when there is none. The row's hold may be released by that request at any moment."""
    if row["hold_pending_key"] is None:
        return None
    if row["hold_pending_at"] > now - PENDING_STALE:
        return "hold_in_progress"
    return "hold_required" if row["hold_pending_quote_id"] is not None else None


def _lines(row: Any, s: dict[str, Any], aa_ids: list[str]) -> list[dict[str, Any]]:
    days = {d["proposal_day_id"]: d for d in s["days"]}
    blocks = {b["option_block_id"]: b for b in s["blocks"]}
    options = builder._option_map(s)
    pax = rules.room_pax(builder._jsonb(row["room_config"]), int(row["party_adults"]), row["party_child_ages"] or [])
    out = []
    for oid in aa_ids:
        o = options[oid]
        date = builder._day_date(row["starts_on"], days[blocks[o["option_block_id"]]["proposal_day_id"]]["day_no"])
        item: dict[str, Any] = {
            "line_ref": oid,
            "component_id": o["aa_component_id"],
            "service_date": date.isoformat() if date else None,
            "pax": {"adult": int(pax["adult"]), "child": int(pax["child"]), "infant": int(pax["infant"])},
        }
        if o["aa_departure_id"]:
            item["departure_id"] = o["aa_departure_id"]
        if o["aa_nights"]:
            item["nights"] = int(o["aa_nights"])
        if pax.get("rooms"):
            item["rooms"] = pax["rooms"]
        out.append(item)
    return out


async def plan(ctx: AnyContext, row: Any, s: dict[str, Any], pick_rows: list[dict[str, Any]], now: dt.datetime) -> Plan:
    """Step 1 (the row is locked by the caller)."""
    state = client_page.effective(s, pick_rows)
    aa_ids = client_page.aa_chosen(state["choice"], builder._option_map(s))
    out = Plan(action="none", proposal_id=row["proposal_id"], version=int(row["version"]), aa_ids=aa_ids)
    if not aa_ids:
        return out
    out.conflicts = builder._conflicts(s, state["picks"])
    if out.conflicts:
        out.action = "conflict"  # e.g. a pick that needed an option which sold out: the client fixes the choice first
        return out
    sha = client_page.aa_hash(aa_ids)
    live = row["hold_id"] is not None and row["hold_expires_at"] > now
    # A request that lost its answer (accept answers hold_required for it) is replayed even when the row's hold covers
    # the choice: that request may have released the row's hold, and only a replay ever clears it (fix round 4).
    lost = in_flight(row, now) == "hold_required"
    if live and bytes(row["hold_selection_sha256"]) == sha and not lost:
        out.action = "reuse"
        return out
    ref = proposal_ref(row["proposal_id"])
    if row["hold_pending_key"] is not None:
        if row["hold_pending_quote_id"] is not None:
            # The last request got as far as POST /holds and its answer never came: send it again, same key and quote.
            out.action = "replay"
            out.idempotency_key = row["hold_pending_key"]
            out.selection_sha256 = bytes(row["hold_pending_selection_sha256"])
            out.replay_body = {"quote_id": row["hold_pending_quote_id"], "price_hash": row["hold_pending_price_hash"],
                               "proposal_ref": ref, "proposal_version": int(row["version"])}  # fmt: skip
            return out
        if row["hold_pending_at"] > now - PENDING_STALE:
            out.action = "busy"  # another screen is quoting this version right now
            return out
    today = utc_today(now)
    used = int(row["recheck_count_day"]) if row["recheck_day"] == today else 0
    out.rehold = int(row["hold_count"]) >= 1
    if out.rehold:
        if used >= MAX_RECHECKS:
            out.action = "refused"
            out.rechecks_left = 0
            return out
        await ctx.conn.execute(RESERVE_SQL, row["proposal_id"], today, used + 1)
        out.rechecks_left = MAX_RECHECKS - used - 1
    out.action = "place"
    if live:
        out.release_hold_id = row["hold_id"]  # stale: Booking holds one set per version
    elif row["hold_release_id"] is not None:
        out.release_hold_id = row["hold_release_id"]  # its release got no answer: release it again (a no-op if done)
    out.body = {
        "proposal_ref": ref,
        "proposal_version": int(row["version"]),
        "currency": row["currency"],
        "lines": _lines(row, s, aa_ids),
        # AA-1358 (contract 1.15): the client's choice asks AA's suppliers; a requote that asks the same reuses them.
        "request_suppliers": True,
    }
    out.selection_sha256 = sha
    attempt = int(row["hold_attempt"]) + 1  # a fresh key for every new request (Booking: one key, one quote)
    out.idempotency_key = f"{ref}:v{row['version']}:a{attempt}"
    await ctx.conn.execute(ATTEMPT_SQL, row["proposal_id"], attempt, out.idempotency_key)
    return out


def _refused(exc: BookingRefusal, released: str | None) -> Placed:
    if exc.code == "rehold_limit":
        return Placed(outcome="refused", code="recheck_limit", released=released)
    if exc.code == "sold_out":
        return Placed(outcome="refused", code="hold_sold_out", released=released)
    code = exc.code if exc.code in ("tour_not_served", "not_offered", "price_changed", "invalid") else "hold_refused"
    return Placed(outcome="refused", code=code, released=released)


async def _post(client: BookingClient, tenant_id: uuid.UUID, body: dict[str, Any], key: str,
                released: str | None, quote_id: str) -> Placed:  # fmt: skip
    try:
        hold = contract.hold(await client.hold(tenant_id, body, idempotency_key=key))
    except BookingRefusal as exc:
        return _refused(exc, released)
    except (BookingUnavailable, contract.ContractError):
        # Booking may have made the hold: the request stays in flight and the next one replays it.
        return Placed(outcome="unavailable", code="booking_unavailable", released=released, answered=False)
    if hold.status != "active":
        return Placed(outcome="refused", code="hold_refused", released=released)
    return Placed(outcome="held", hold=hold, quote_id=quote_id, released=released)


async def place(client: BookingClient, tenant_id: uuid.UUID, p: Plan, remember: Remember) -> Placed:
    """Step 2: Booking only (no connection held but ``remember``'s short transaction)."""
    if p.action == "replay":
        assert p.replay_body is not None and p.idempotency_key is not None  # noqa: S101 — plan() sets both
        placed = await _post(client, tenant_id, p.replay_body, p.idempotency_key, None, p.replay_body["quote_id"])
        if placed.outcome == "refused" and placed.code != "recheck_limit":
            # Nothing was held under that key and the quote cannot be held now (expired, ...): a new request follows.
            return Placed(outcome="gone", code=placed.code)
        return placed
    assert p.body is not None and p.idempotency_key is not None and p.selection_sha256 is not None  # noqa: S101
    try:
        data = await client.quote(tenant_id, p.body)
        lines = {oid: contract.quote_line(data, oid) for oid in p.aa_ids}
    except BookingRefusal as exc:
        return _refused(exc, None)
    except (BookingUnavailable, contract.ContractError):
        return Placed(outcome="unavailable", code="booking_unavailable")
    # AA-1358: a supplier that declined is a sold-out option for the client (the block falls back to its default).
    sold_out = [
        oid for oid, line in lines.items() if line.availability == "sold_out" or line.supplier_state == DECLINED
    ]
    if sold_out:
        return Placed(outcome="sold_out", sold_out=sold_out)  # the current hold is kept: nothing was released
    first = next(iter(lines.values()))
    if not await remember(p.idempotency_key, first.quote_id, first.price_hash, p.selection_sha256):
        return Placed(outcome="busy")  # another screen started a newer request for this version meanwhile
    released = None
    if p.release_hold_id is not None:
        try:
            await client.release(tenant_id, p.release_hold_id)
        except BookingRefusal:
            pass  # gone, expired or confirmed: nothing to release
        except BookingUnavailable:
            # A timeout or a 5xx may come after Booking released it: the hold is no longer the version's to show or
            # accept; the next request releases it again. No POST /holds was sent: nothing stays in flight.
            return Placed(outcome="unavailable", code="booking_unavailable", release_unknown=p.release_hold_id)
        released = p.release_hold_id
    body = {
        "quote_id": first.quote_id,
        "price_hash": first.price_hash,
        "proposal_ref": p.body["proposal_ref"],
        "proposal_version": p.body["proposal_version"],
    }
    placed = await _post(client, tenant_id, body, p.idempotency_key, released, first.quote_id)
    placed.availability = answers(lines, placed.hold)
    return placed


async def release_withdrawn(client: BookingClient | None, tenant_id: uuid.UUID, hold_id: str) -> bool:
    """AA-1383: release the Booking hold of a version the agency withdrew (after the withdraw committed, no connection
    held while Booking answers), so Booking withdraws the supplier requests only that hold needed and the DMC is not
    reminded for it. True when Booking no longer holds it (released now, or already gone, expired or confirmed): the
    caller then clears ``hold_release_id`` (:data:`RELEASED_SQL`). False without a Booking client or an answer: the
    hold stays parked and runs out at Booking (whose expiry ends the requests the same way)."""
    if client is None:
        return False
    try:
        await client.release(tenant_id, hold_id)
    except BookingRefusal:
        return True  # gone, expired or confirmed: nothing to release
    except BookingUnavailable:
        return False
    return True


async def parked_due(ctx: AnyContext, closed_after_s: int, limit: int) -> list[tuple[uuid.UUID, str]]:
    """AA-1383 (fix round): park the holds of the sent versions of the agency's closed trips (:data:`PARK_CLOSED_SQL`),
    then the parked holds the Booking sync releases now (:data:`PARKED_DUE_SQL`): ``(proposal_id, hold_id)``. The
    caller releases each with no connection held and clears it (:data:`RELEASED_SQL`) once Booking no longer holds it;
    one without an answer stays parked for the next run. S307: nothing at all when :data:`PARKED_GATE_SQL` finds no
    version that could take part."""
    if not await ctx.conn.fetchval(PARKED_GATE_SQL):
        return []
    await ctx.conn.fetch(PARK_CLOSED_SQL, closed_after_s, limit)
    rows = await ctx.conn.fetch(PARKED_DUE_SQL, closed_after_s, limit)
    return [(r["proposal_id"], r["hold_release_id"]) for r in rows]


def aa_answer(line: contract.QuoteLine, held_as: str | None) -> str | None:
    """AA-1358: what Booking's answer for a chosen AA option means for the client, the same rule as Booking's confirm
    gate. ``instant`` (bookable): the hold holds AA's own space (allotment, free sale, auto-confirm departure), or
    every supplier of it confirmed (``confirmed`` / ``price_changed``). ``on_request`` (AA is confirming): a supplier
    still open (``waiting``, ``not_requested``), or the hold holds it on request without a departure and no supplier
    was asked (a room the quote answered available whose allotment was used up before the hold). None: no change (an
    on-request line on an AA departure; a line the hold does not name)."""
    if held_as == HELD_AVAILABLE:
        return INSTANT
    if line.supplier_state in SUPPLIER_CONFIRMED:
        return INSTANT
    if line.supplier_state in SUPPLIER_OPEN:
        return ON_REQUEST
    if held_as == ON_REQUEST and line.departure_id is None:
        return ON_REQUEST
    return None


def answers(lines: dict[str, contract.QuoteLine], hold: contract.Hold | None) -> dict[str, str]:
    """:func:`aa_answer` of every chosen option that has one (none without a hold)."""
    if hold is None:
        return {}
    out = {oid: aa_answer(line, hold.line_statuses.get(oid)) for oid, line in lines.items()}
    return {oid: answer for oid, answer in out.items() if answer is not None}


async def remember(ctx: AnyContext, proposal_id: uuid.UUID, key: str, quote_id: str, price_hash: str,
                   sha: bytes) -> bool:  # fmt: skip
    """The quote of the request in flight, written before ``POST /holds`` (so a lost answer can be replayed)."""
    return await ctx.conn.fetchval(REMEMBER_SQL, proposal_id, key, quote_id, price_hash, sha) is not None


async def finish(ctx: AnyContext, row: Any, p: Plan, placed: Placed) -> int | None:
    """Step 3 (``row`` locked again by the caller): the version row after Booking's answer. Returns the version's hold
    count when a new hold went on the row, else None."""
    count = None
    if placed.released is not None:
        await ctx.conn.execute(RELEASED_SQL, p.proposal_id, placed.released)  # a hold waiting for its release
    if placed.outcome == "held":
        assert placed.hold is not None and p.selection_sha256 is not None  # noqa: S101
        if row["hold_id"] != placed.hold.hold_id:  # a replay another screen stored already adds nothing
            count = int(await ctx.conn.fetchval(STORE_SQL, p.proposal_id, proposal_ref(p.proposal_id),
                                                placed.hold.hold_id, placed.quote_id, placed.hold.expires_at,
                                                p.selection_sha256))  # fmt: skip
        await set_availability(ctx, placed.availability)
    elif placed.released is not None:
        # Booking let the old hold go and no new one came: the row must not show a hold Booking no longer has.
        await ctx.conn.execute(CLEAR_HOLD_SQL, p.proposal_id, placed.released)
    elif placed.release_unknown is not None:
        await ctx.conn.execute(PARK_SQL, p.proposal_id, placed.release_unknown)
    elif p.action == "replay" and row["hold_id"] is not None and row["hold_pending_key"] == p.idempotency_key:
        # A replay that stored no hold (refused, gone or unanswered): the lost request may have released the row's
        # hold before it died, so that hold is in doubt. It is parked (never shown or accepted again); the next request
        # releases it once more (a no-op if Booking already let it go) before it holds (fix round 5). Only while that
        # request is still the row's own: once another screen settled it, the row's hold is that screen's (newer).
        await ctx.conn.execute(PARK_SQL, p.proposal_id, row["hold_id"])
    if placed.answered and placed.outcome != "busy" and p.idempotency_key is not None:
        await ctx.conn.execute(FORGET_SQL, p.proposal_id, p.idempotency_key)
    return count


async def confirm_options(ctx: AnyContext, option_ids: list[str]) -> None:
    """AA-1358: options whose suppliers confirmed become ``instant`` ("confirmed when you pay"; crm-019 lets a sent
    version change availability only). Only an ``on_request`` option moves."""
    if option_ids:
        await ctx.conn.execute(CONFIRM_SQL, [uuid.UUID(o) for o in option_ids])


async def reopen_options(ctx: AnyContext, option_ids: list[str]) -> None:
    """AA-1358 review fix: options AA had confirmed that wait for a supplier again go back to ``on_request`` (not
    bookable). Only an ``instant`` option moves; a sold-out option stays sold out."""
    if option_ids:
        await ctx.conn.execute(REOPEN_SQL, [uuid.UUID(o) for o in option_ids])


async def set_availability(ctx: AnyContext, availability: dict[str, str]) -> None:
    """The options of a hold answer (:func:`answers`): each moves both ways, never out of ``sold_out``."""
    await confirm_options(ctx, [o for o, a in availability.items() if a == INSTANT])
    await reopen_options(ctx, [o for o, a in availability.items() if a == ON_REQUEST])


async def sell_out(ctx: AnyContext, proposal_id: uuid.UUID, option_ids: list[str]) -> list[str]:
    """Card E: the options Booking answered sold out are marked so (crm-019 lets a sent version change availability
    only) and the client's picks on them are dropped: those blocks fall back to their default."""
    ids = [uuid.UUID(o) for o in option_ids]
    await ctx.conn.execute(SOLD_OUT_SQL, ids)
    blocks = [str(r["option_block_id"]) for r in await ctx.conn.fetch(DROP_PICKS_SQL, proposal_id, ids)]
    if blocks:
        await ctx.conn.execute(PICK_SEQ_SQL, proposal_id)
    return blocks
