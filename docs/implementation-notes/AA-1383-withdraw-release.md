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
- **No answer = leave it parked.** The hold runs out at Booking (48 h by default), and Booking's expiry job ends the
  supplier requests the same way. No retry job: a new job kind for a best-effort release is not worth its registry,
  gate and retention entries; noted as a follow-up if Dev shows parked holds piling up.
- **Lost is unchanged**: `close_trip` releases the AA lines' holds after the Undo window; a sent version's hold is
  not an AA line (it is only on `crm.proposal`), and releasing it at once would defeat the stage Undo. Withdraw the
  version first (the rehearsal's cleanup does), or the hold runs out.

## Changed

- `api/app/proposals/holds.py` (`WITHDRAW_SQL`, `release_withdrawn`), `api/app/proposals/service.py` (`withdraw`
  parks the hold and hands its id to the route), `api/app/routers/proposals.py` (release after the commit),
  `CONTEXT.md` ("Withdraw releases the hold").
- Tests: new `api/tests/unit/test_aa1383_withdraw_release.py` (service, Booking call outcomes, the route),
  new `api/tests/integration/test_aa1383_withdraw_release.py` (the update on PostgreSQL under RLS and the crm-021
  CHECKs).

## Tradeoffs

- A release in the request path adds one Booking call to the withdraw (only when the version holds something); a
  Booking outage never fails the withdraw.

## Should know

- No migration, no setting, no new job kind, no personal data (a hold id).
- Booking must have the AA-1383 hold-end change deployed for the release to close the supplier requests; without it
  the release still frees the seats, as before.
