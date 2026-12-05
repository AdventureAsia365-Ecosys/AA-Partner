# AA-1355 follow-up — no free cancel after AA's final price; B2B data filter in the CRM (S305)

CRM half. Supersedes the "legal guard" of AA-1359 (same day). Booking half: AA-Booking
`docs/implementation-notes/AA-1355-no-free-cancel.md`. Root: ADR 0023 amendment note S305, contract `booking.b2b.v1`
1.19, the "B2B data filter policy" section of the data standards.

## Decisions

- **Rule (tech lead decision S305, 05/12/2026):** when a DMC confirms at a new net, AA's price on the agency's AA line
  is updated at once (same AA margin, unchanged), the agency is told in the CRM (up or down, first quote and new
  price: "AA updated the price after the supplier confirmed: +X (first quote A, now B)", and on the builder row
  "... Review your client price."), and the agency decides. No free-cancel right, no threshold, no percentage
  wording. A cancellation afterwards follows AA's normal cancellation terms and fees.
- **Removed:** `FinalQuote.held_total` / `increase_pct` / `free_cancel_above_pct` / `free_cancel` in the reader (the
  CRM never needed the stage figures for the notice), the `aa_final` keys `free_cancel`, `b2b_increase_pct`,
  `free_cancel_above_pct`, the `proposal_view` keys of the same names, the bell event `booking.aa_free_cancel`, the
  audit reason `free_cancel_reported` (no longer written), the web `aaFreeCancel`, `freeCancelText`, the
  `aa-free-cancel` / `builder-aa-free-cancel` notes and the four EN / VI messages.
- **Older data:** a line stored before this change may still hold the removed keys in `aa_final`; the line view
  picks its keys, so they never show (tested). An unseen bell row of `booking.aa_free_cancel` reads as the AA price
  update (`web/lib/bell.ts` `RETIRED_EVENTS`). The access log catalogue (`web/lib/auditCodes.json`) is append-only by
  design (`audit_codes.py --write` merges), so `free_cancel_reported` keeps its words for older log lines.
- **Data filter, agency to AA:** the room set-up is stored as JSON on the line and was copied as is into the quote
  body; it now goes through `app.booking.data_filter.rooms_out` (only the contract `Room` keys), so an extra key in a
  stored room never reaches AA and its suppliers. The quote bodies already picked every other key one by one.
  `tests/unit/test_b2b_data_filter.py` feeds a traveller's name, e-mail, phone, passport and address next to the
  party in the stored line and the builder plan and asserts none reaches the body; on the way back, a hold answer
  carrying supplier data and the removed free-cancel fields leaves nothing of them in `aa_final` or the line view.

## Changed

- API: `app/booking/contract_final.py`, `final_quote.py`, `views.py`, `proposals/events.py`, new
  `app/booking/data_filter.py`, `booking/sync.py` and `proposals/aa_options.py` (rooms through the filter).
- Web: `lib/aa.ts`, `lib/bell.ts`, `components/ledger/AaSupplierNote.tsx`, `components/proposals/BuilderAaFinal.tsx`,
  `lib/i18n.ts` (EN / VI).
- Tests: `tests/aa_fakes.py` (`price_again` without `free_cancel`), `tests/unit/test_aa1359_final_quote.py`,
  `tests/integration/test_aa_lines_final_quote_api.py` (a +20 % rise is told like any other, no free-cancel bell),
  `tests/unit/test_booking_sync_cancel.py` (a zero-fee test renamed: it is about a zero fee, not the removed right),
  new `tests/unit/test_b2b_data_filter.py`, web `tests/aaFinalQuote.test.ts`.
- `CONTEXT.md`: the AA-1359 section (the agency decides; the data filter paragraph).

## Tradeoffs

- Keeping the bell row mapping vs deleting old `booking.aa_free_cancel` rows with a migration: a one-line mapping,
  no data change, no migration in this wave.
- Not adding "Review your client price." to the line notice (only the builder row has it): the e2e smoke reads the
  line wording; changing it is not needed for the rule.

## Should know

- No threshold, limit or setting added or kept in the CRM. No migration (`aa_final` is jsonb).
- No paid call, no personal data. Fixtures use invented names only.
