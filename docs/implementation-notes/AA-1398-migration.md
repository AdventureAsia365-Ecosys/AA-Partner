# AA-1398 (migration PR): crm-100 and crm-101, accounting records never leave through the trash, and the client erase keeps its deadline

The code PR keeps its notes in `AA-1398.md`; this file covers the migration-only PR (MIG-4).

## Decisions

- **One function for "is this an accounting record holder"**: `crm.accounting_delete_blockers(scope, subject)`,
  scopes trip, booking_line, agency_supplier, tenant. The trash pre-check (code PR), the purge pre-check (code PR), the
  offboarding export rule (code PR) and `crm.trip_delete_blockers` all ask it, so they cannot disagree.
- **Codes reuse the crm-010 vocabulary** (`has_money`, `has_commission`) plus one new code `has_supplier_bill`: the
  web already words the first two, existing tests that pinned exact codes for a paid invoice stay true.
- **What counts** (S310 retention review 6.2 / 7.2, Accounting Law Art. 3(3), 13(4), 41(5)): an invoice that has a
  number (`number IS NOT NULL`: issued from the gap-free sequence: open, claimed, paid, expired, or voided after
  issue; review fix: a draft voided before issue, as a trip cancellation voids its drafts, has no number and never
  blocks), any `crm.payment` row (a payment or a refund entry; the table is the append-only ledger of money received
  or refunded and has no failed or pending state, so a review note asking to drop "failed payments" does not apply), an executed refund request, a cancellation charge with an amount (charged, paid or
  invoiced), a partner commission that is not cancelled, a supplier commission claimed or received, a supplier bill
  (any status) and its lines. A draft invoice is not a voucher and never blocks.
- **SECURITY DEFINER** for the function: the margin-role RESTRICTIVE policies (crm-035, crm-051, crm-056) hide bills
  and commissions from an assistant and from job contexts; an invoker function would answer "deletable" to whoever
  cannot see the bill. Every read names `app.tenant_id` explicitly; no tenant context raises (never fail open).
- **Database backstop** `crm.guard_accounting_erase()` (BEFORE DELETE on the nine money tables): inside an erase
  (`app.erasing = 'on'`) an accounting row is refused (CRM58 `accounting_record`) unless the agency is `offboarding`.
  `crm.erase_subject` asks the delete block only for scope trip; the booking_line and agency_supplier scopes reach
  supplier bills through ON DELETE CASCADE, so the trigger is what stops a live purge there. Outside an erase it does
  nothing (crm_app has no DELETE on these tables but cancellation_charge; test clean-up as the owner still works).
- **crm-101, the client erase on closed trips (review fix, shipped in this batch)**: `crm.erase_subject` is the
  crm-038 text with the traveller scope's CRM12 check replaced by `crm.client_erase_blocking_trips(traveler)`: an
  open trip refuses, a closed trip whose delete block is empty refuses (delete it first: its trip content goes with
  it as before), a closed trip that keeps a record (accounting, signature, AA booking) does not. The client's own rows
  on that trip go with the existing steps; the result counts `trip_kept`. The function text was copied from crm-038
  by a script and diffed: the only changes are the CRM12 check, one variable and the `trip_kept` count (kept outside
  the `<table>_kept` pattern the portability test parses, since it is not a table). No bill-to snapshot: an invoice
  copies no name (crm-024) and reads the lead at view time; after the erase it shows no bill-to name (Accounting Law
  56/2024 dropped the buyer name requirement). The snapshot stays a follow-up for readability, not for the deadline.
- **Export freshness (review fix)**: `crm.accounting_changed_since(since)` (SECURITY DEFINER, same reason as the
  blockers) and `crm.erasure_request.export_built_at`: the offboarding erase refuses when an accounting record was
  written after the export it relies on was built. Invoices count by their accounting events (issued, claimed, paid,
  voided, expired), not `updated_at`, so a payment reminder does not make the export stale.
- **The period is a setting (review fix)**: `crm.retention.accounting_years` (default 10, floor 10 = the longest class
  of Art. 41(5), max 30, platform, maker-checker, impact high), seeded in crm-100 with its compiled default and guide
  (EN + VI) in this PR, so the code PR's readers find it on main. It words every retention sentence; it never makes
  the CRM delete a record earlier.

## Changed

- `api/migrations/100_crm_accounting_delete_block.sql` (crm-100, contract).
- `api/migrations/101_crm_client_erase_closed_trips.sql` (crm-101, contract).
- `api/app/platform_settings/compiled_defaults.json` (regenerated), `api/app/platform_settings/guides.json` (the
  guide of `crm.retention.accounting_years`).
- `api/tests/integration/test_crm100_accounting_delete_block.py` (new; the voided draft, the freshness function, the
  column and the setting), `api/tests/integration/test_crm101_client_erase_closed_trips.py` (new).
- Tests that pinned the old behaviour (a trip erase took numbered invoices, payments, a charge, a bill line):
  `test_crm016_schema.py`, `test_crm024_schema.py`, `test_crm049_schema.py`, `test_crm051_schema.py` now assert the
  refusal (CRM11) and let the agency erase at offboarding take the rows.
- `CONTEXT.md`: migration row crm-100.

## Tradeoffs

- A booking line or supplier already in the trash with a supplier bill stays in the trash for good after crm-100 (a
  live purge refuses it every day). The code PR counts it as `trash_kept_accounting_record`; the owner can restore it.
- A trip that blocks can no longer be trashed. Its client is still erased once the trip is closed (crm-101); while
  the trip is open (inquiry .. travelling) the client erase waits, as before: the owner finishes or cancels the trip
  first. A closed trip kept this way stays with no lead traveller; the screens that need a lead already answer
  `no_lead_traveller`.
- Trip content that is not the client's own row (trip notes, documents filed on the trip, the trip's proposals) stays
  with a kept trip; before crm-101 such a client could not be erased at all.

## Should know

- SQLSTATE CRM58 is new (CRM57 was the last, crm-089); CRM59 is next.
- On Dev the S310 pre-purge count found 0 accounting records among the due trash items, so applying crm-100 changes no
  pending purge outcome.
