# AA-1383 (lane l12, S306) — withdrawing a proposal version releases its Booking hold

The B2B pipeline rehearsal of 06/12/2026 withdrew a sent builder version and marked the trip Lost: the version's
Booking hold stayed active, so Booking's supplier requests for it stayed open and the DMC would have kept getting
reminders. Booking now withdraws a hold's supplier requests when the hold is released or runs out (AA-Booking, same
lane); this change makes the withdraw actually release it.

## Decisions

- **Park, then release after the commit.** The withdraw update moves `hold_id` to `hold_release_id` (and clears the
  five hold columns together, as the crm-021 CHECK wants) in the same statement that sets `withdrawn`
  (`holds.WITHDRAW_SQL`). The route then calls `DELETE /holds/{id}` with no connection held (the AA-947 rule, like
  the client page's hold flow) and clears `hold_release_id` in a second short transaction once Booking no longer holds
  it. The answer of the route is unchanged (the hold id is an internal key the route pops).
- **Booking refusal = done** (gone, expired, confirmed: nothing to release), as `holds.place` already treats it.
- **No answer = leave it parked.** The Booking sync's proposal step releases it on its next run (fix round, below);
  no new job kind (the existing `crm_booking_sync` carries it).
- **Lost (and cancel) releases the sent version's hold too** (review fix round). The first cut left it to run out
  (48 h at Booking), but Booking's supplier reminders come at 12 h and 20 h and the overdue alert at 24 h, so the DMC
  would be chased for a dead hold after the agency's most common way of dropping a deal. A version hold is not an AA
  line (no `crm.booking_line`, so no `crm.aa_request` row: `booking_line_id` is NOT NULL) and Undo must keep it, so
  it is not queued at the move: the Booking sync's proposal step (`BookingSync.version_holds`) parks
  (`holds.PARK_CLOSED_SQL`) the hold of a sent version whose trip is Lost or cancelled for longer than
  `aa_lines.RELEASE_DELAY_S` (past the 10 s Undo window) or has a cancellation, then releases it with no connection
  held and clears it (`RELEASED_SQL`). An Undo inside the window reopens the trip, so nothing is parked: the Undo
  needs no cancel step of its own. `close_trip` queues one one-agency sync run after the window when the trip's sent
  version holds (key `crm_booking_sync:version-hold:<trip>:<stage time>`), and the proposal check's 300 s backstop
  (`crm.jobs.booking_proposal_check_every_s`) catches a nudge that never ran. Any path that closes a trip (a member's
  move, the stage job, a cancellation) is covered, since the sweep reads the trip, not the move.
- **The same step retries a withdraw's parked hold** whose release got no answer in the route, so "no answer" no
  longer means "runs out at Booking".

## Changed

- `api/app/proposals/holds.py` (`WITHDRAW_SQL`, `release_withdrawn`), `api/app/proposals/service.py` (`withdraw`
  parks the hold and hands its id to the route), `api/app/routers/proposals.py` (release after the commit),
  `CONTEXT.md` ("Withdraw releases the hold").
- Fix round: `api/app/proposals/holds.py` (`PARK_CLOSED_SQL`, `PARKED_DUE_SQL`, `parked_due`),
  `api/app/booking/sync.py` (`version_holds` at the end of `proposal_sets`), `api/app/booking/proposal_checks.py`
  (`version_hold_*` counters are work left), `api/app/booking/aa_lines.py` (`close_trip` nudges the sync after the
  window), `CONTEXT.md`.
- Tests: new `api/tests/unit/test_aa1383_withdraw_release.py` (service, Booking call outcomes, the route; fix round:
  the sync step's outcomes, the Lost nudge), new `api/tests/integration/test_aa1383_withdraw_release.py` (the update
  on PostgreSQL under RLS and the crm-021 CHECKs; fix round: park only past the Undo window, never an open trip's
  hold, a parked withdraw listed, RLS per agency); `api/tests/unit/test_proposal_confirm.py` stubs the new step where
  it counts the run's `fetch` calls.

## Tradeoffs

- A release in the request path adds one Booking call to the withdraw (only when the version holds something); a
  Booking outage never fails the withdraw.
- Lost releases through the sync, not at the move: up to ~16 s (the nudge) or 5 minutes (the backstop) later instead
  of at once, which is what keeps Undo free; still far ahead of Booking's first supplier reminder at 12 h.
- Two extra statements on each proposal check of an agency (an UPDATE that touches nothing and a SELECT), only when
  the check runs (nudges and the 300 s backstop), not every minute.

## Should know

- No migration, no new setting or threshold (the delay and the batch size reuse `aa_lines.RELEASE_DELAY_S` and
  `sync.MAX_REQUESTS`), no new job kind, no personal data (a hold id; the nudge payload is the tenant id).
- Booking must have the AA-1383 hold-end change deployed for the release to close the supplier requests; without it
  the release still frees the seats, as before.
