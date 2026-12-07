# AA-1355 — the CRM side of the hold kept after a price change and of 409 final_quote_changed (S307)

CRM half of the lane b2b stage 2 slice (contract `booking.b2b.v1` 1.20, root ADR 0024 decisions 7c, 7d and 12). The
Booking side (bk-089, `app/terms/price_hold.py`, the 409) is in AA-Booking `docs/implementation-notes/AA-1355-hold-kept-409.md`.
No CRM migration.

## Decisions

- **Where the kept time lives**: `crm.booking_line.aa_final.hold_kept_until` (the crm-094 CHECK only needs an object
  under 1000 bytes with status applied; the stored object stays around 450 bytes) plus the hold's existing
  `hold_expires_at` (Booking moves `expires_at` to the kept time, so every hold answer already updates it). No column.
- **Not margin data**: the key has no `b2b` / `net` part, so the margin serializer keeps it for the assistant too (a
  time, no price).
- **The refresh path after the 409**: the sync re-reads the hold in the same run (`refusal_apply.reread_hold`), so
  the line holds the final hash and price before anyone looks; the line stays `held` (the confirm action needs
  `held`), so "Confirm with AA" is offered again. A plain refused confirm still reads `failed` (unchanged).
- **The owner task** (review round 1, was `aa_confirm_failed`): a task kind of its own, `aa_price_rose` ("AA's
  final price rose: tell the client, then confirm again"; VI "Giá cuối của AA đã tăng: báo khách rồi xác nhận lại"),
  so the owner is not told that a confirm failed when the line is ready to confirm again at the new price. No
  migration: `task_kind_chk` (crm-005) is a pattern, the kind is listed in `app/task_kinds.py` with its EN and VI
  labels (`web/lib/i18nTripCodes.ts`), both checked by the existing tests. Still urgent and opened once per trip.
- **An expired hold never meets this path** (review round 1, Booking fix): Booking now checks the hold's status before
  the unseen-rise check, so an expired or released hold is always 410 `hold_expired` (lines `expired`, task
  `aa_hold_expired`); the CRM no longer writes "confirm again" or queues refreshes for a dead hold.
- **An accepted builder version** (the confirm queued after the deposit, AA-952): it is queued once; after the 409 the
  agent confirms again from the line (the line shows the new price and the sentence). Not re-queued automatically: the
  client should hear of the new price first.
- **One "held until" time after an extension** (review round 2): an extension after a final quote can run the
  hold's `expires_at` past `hold_kept_until` (always when no DMC stated a hold, which is every Dev DMC today). The
  line and the builder row then showed "AA holds this price until X" next to "Held until Y" with Y later. Both now show
  the later of the two (`lib/aa.aaHeldUntil`; the builder's live read `GET /proposals/{id}/aa-final-quote` gains
  `hold_expires_at`, the hold's own end), so the agency always reads one time. Showing the later one rather than
  hiding the note: the hold does hold the price until its end, and "releasing it before then is free" stays true.
- **Times shown in the agency timezone** with the time of day ("Held until" used to show the date only; a 48 h window
  needs the hour).

## Changed

- API: `app/booking/contract_final.py` (`FinalQuote.hold_kept_until`), `final_quote.py` (`line_final`,
  `proposal_view`), `views.py` (`final.hold_kept_until`), `sync.py` (the 409 re-read; the refusal block moved out),
  new `refusal_apply.py` (the refusal block of `sync.apply`, split for the code-health ratchets, plus the 409 path).
- Web: `AaSupplierNote.tsx` (the kept line), `LinesPanel.tsx` (held until with the time), `BuilderAaFinal.tsx` +
  `BuilderClientRow.tsx` (kept time, agency timezone), `lib/aa.ts` (type, result code), `lib/i18n.ts` (EN + VI).
- Review round 1: `refusal_apply.PRICE_ROSE_TASK`, `app/task_kinds.py`, `web/lib/i18nTripCodes.ts` (EN + VI).
- Tests: unit `test_aa1355_hold_kept_409.py`, `test_aa1359_final_quote.py` (views carry the new key); integration
  `test_aa_lines_final_quote_api.py` (the kept time on the line, the 409 → re-read → confirm again flow) with the
  in-memory Booking (`tests/aa_fakes.py`: 1.20 kept time and the 409).
- `CONTEXT.md` (final price section).
- Review round 2: `lib/aa.aaHeldUntil`, `AaSupplierNote.tsx` (`AaKeptNote`), `BuilderAaFinal.keptText` +
  `FinalView.hold_expires_at`, `final_quote.proposal_view` (`hold_expires_at`); tests `aaHoldKept.test.ts` (an
  extension past the kept time), `test_aa1359_final_quote.py` / `test_aa1355_hold_kept_409.py` (the new key, and the
  module docstring now names the `aa_price_rose` task).

## Tradeoffs

- Re-reading at once vs only queuing a `refresh`: one more Booking call on a rare path, but the agent never sees the
  old price next to a "price went up" sentence.

## Should know

- Booking 1.20 (review round 1) also: a DMC price hold that lapsed before AA passed the price on makes the confirm
  `supplier_not_confirmed` with the line `waiting` and no due time (the existing refused-confirm path, unchanged
  here); once a final quote passed a price on, an extension never runs past the DMC price hold that final quote was
  kept on (existing 409 `extend_limit`); before that (review round 2) no DMC hold caps an extension.
- Ships in one wave with Booking's bk-089 code PR and the root contract 1.20 (ADR 0024 consequence). Before Booking
  ships, nothing changes here (no 409 arrives, `hold_kept_until` is absent and reads as unknown).
