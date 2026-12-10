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
- **Database backstop, fail closed (second review fix)** `crm.guard_accounting_erase()` (BEFORE DELETE on the nine
  money tables): an accounting row is refused (CRM58 `accounting_record`) in every context except the agency erase of
  an offboarding agency: `crm.erase_subject` scope tenant, which (crm-101) names itself in `app.erase_scope` with
  `app.erasing`. The first version acted only inside an erase; but `crm_app` has DELETE on `crm.trip`, `crm.sales_partner`
  and `crm.booking_line`, and cancellation charges, commissions and partner commissions go with them by ON DELETE
  CASCADE, so a plain trip delete took a charged cancellation without any check (reproduced by the reviewer). The
  exemption now depends on the erase scope, not only on the agency's status (another scope of an offboarding agency is
  refused). An erase that names no scope is the crm-038 function text, which crm-101 replaces in the same Migration
  Apply run (and which old-migration tests re-apply in CI shards): it counts as the agency erase; its other scopes never
  run for an offboarding agency. A BEFORE TRUNCATE statement trigger refuses TRUNCATE on the eight tables that had none.
- **crm-101, the client erase on closed trips**: `crm.erase_subject` is the crm-038 text with the traveller scope's
  CRM12 check replaced by `crm.client_erase_blocking_trips(traveler)`: an open trip refuses, a closed trip whose delete
  block is empty refuses (delete it first: its trip content goes with it as before), a closed trip that keeps a record
  (accounting, signature, AA booking) does not. The client's trips are locked FOR UPDATE before the check (a lost trip
  reopened, an undo out of completed). `client_erase_blocking_trips` raises without `app.tenant_id` (it answered
  "nothing blocks").
- **The kept trip keeps the records, not the client (second review fix, blocker)**: the first crm-101 kept every row
  keyed by the trip only (trip notes, PDFs filed with no traveller, supplier threads, the ops release manifest, voucher
  PNRs, proposal bodies, the title) and the receipt said "erased and verified". Now, per kept trip
  (`crm.client_erase_kept_trips`): when the client was its only traveller, the trip-scope steps run minus the
  accounting records, the vouchers and the signed evidence (list in the file header, item 5c); rows that name another
  client stay (theirs). When other travellers remain, only what is rendered from the party list goes (proposal,
  confirmation and voucher PDFs, the ops release, AI drafts, the voucher details); trip-level notes, messages and
  proposal bodies stay with the other travellers and the receipt names them. Refusing instead was rejected: a closed
  kept trip cannot be deleted and a companion cannot be removed from a closed trip, so the owner would have no way to
  meet the erasure deadline. The proposal row stays (invoices, schedule rows and charges name it); its body becomes
  NULL (`body_enc` nullable) and the app shows an empty body. The title becomes `Trip` and 8 characters of the id (the
  intake's generated title is built in Python from destination labels; the id code needs no label table).
- **Accounting vouchers among the documents**: `crm.document_is_accounting_voucher` (an invoice PDF on a trip with a
  numbered invoice, a supplier confirmation on a billed line; SECURITY DEFINER for the bill lines) is kept by the
  client erase (counted `kept_vouchers`, its traveller link cleared when it named the client) and refused by the trash
  (code PR). `crm.client_erase_document_ids` is the one list of documents the erase deletes; the erase module collects
  the S3 keys with the same function.
- **Bill-to snapshot** `crm.invoice.bill_to_name_enc` (pii:name, set once, numbered invoices only): the invoice is
  rendered from it before the live lead, so a kept invoice keeps its buyer after the client erase. The CRM holds no
  buyer address or country in plain form (nationality is a different, sensitive field), so the snapshot is the name
  only. It is kept under the accounting exception (GDPR Art. 17(3)(b), the legal-obligation exception). The first
  crm-101 header relied on the Accounting Law's buyer-name item being repealed (Law 56/2024, S310 review); invoice
  content rules sit in Decree 123/2020 (as amended), which counsel has not confirmed, so the header no longer claims
  the name may go: keeping the name as issued holds either way.
- **Free text kept with money rows**: invoice memo and line descriptions, refund request reason and decision note,
  cancellation charge reason, commission note stay unchanged and are named on the receipt (code PR): an issued
  invoice is sealed (CRM31) and these fields explain the money movement the voucher records.
- **Export freshness by digest (second review fix)**: `crm.accounting_digest()` (MD5 over every accounting record's
  identity and state; invoices by their accounting state, not `updated_at`, so a reminder does not change it) and
  `crm.erasure_request.export_accounting_digest`. The export job takes the digest BEFORE it reads the tables; the
  confirmation and the erase compare. The first version compared timestamps (`accounting_changed_since(built_at)`):
  a row written by a transaction that started before the export and committed after the export read the table was
  missing from the export and also older than `built_at`. A digest has no clock: a record committed between the digest
  and the table read is in the export but not in the digest, a false "stale" (safe side). `export_built_at` stays for
  the receipt.
- **The period is a setting (review fix)**: `crm.retention.accounting_years` (default 10, floor 10 = the longest class
  of Art. 41(5), max 30, platform, maker-checker, impact high). It words every retention sentence; it never makes
  the CRM delete a record earlier. Ship-shape pass (S310 l13c): the seed left crm-100 for crm-103, which ships in the
  code PR with its reader (`app/lifecycle/window.py`), its compiled default and its guide, like crm-097 and crm-099
  (a settings seed is a contract file the readers do not wait for: they serve the compiled default). In this PR the
  settings lint failed: a seeded setting with no reader in code, and the key constants did not match the compiled
  defaults.
- **The traveller step list stays the crm-038 list (ship-shape pass)**: `app/portability/tables.py` exports, for the
  client, the rows each traveller step erases with the same WHERE clause, and the unit test
  `test_the_client_export_covers_every_row_the_traveller_erase_deletes` reads the latest `crm.erase_subject` to hold
  that. The first crm-101 widened two steps (every proposal on the client's link; the document step from the
  crm-101 list), so the current export missed rows and the test failed in this PR. Kept the steps and moved the
  extras out of the list instead of a pre-PR to the export: (1) the client's link on a proposal of a kept trip goes
  with the link row (crm-016 `proposal_link_fk ON DELETE SET NULL`; `link_id` is outside the proposal seals), so an
  explicit unlink was redundant; (2) the trip-level documents of the kept trips (traveller NULL, the rest of
  `crm.client_erase_document_ids`) go in one `crm.erase_rows` call before the list, while the client's trip rows
  still name the kept trips, and the `document` count adds them (a dry run subtracts the kept vouchers it cannot
  unlink). An export pre-PR could not name `crm.client_erase_document_ids` before crm-101 exists; the code PR may
  widen the export to those documents once crm-101 is applied.

- **Ship gap guard (fix pass, review finding)**: between the crm-101 apply and the AA-1398 code deploy, the code on
  main would have erased a client of a kept trip the old way: its document key list (`traveler_id = $1`) includes a
  kept voucher, so the voucher row would stay with its S3 object gone; it does not seal the invoice bill-to first; and
  the trip-level documents crm-101 deletes would leave their S3 objects behind as orphans holding personal data.
  crm-101 therefore erases a kept trip only when the caller sets `app.erase_kept_trips = 'on'` (transaction-local);
  only `app/lifecycle/erase.py` of the code PR sets it, inside the eraser savepoint. Any other caller keeps the
  crm-038 refusal (CRM12 on any trip not deleted), dry run included, so the apply changes nothing for the running
  code. Chosen over holding the purge and erasure jobs by hand: it needs no operator step and cannot be forgotten.
  The guard can stay; dropping it later is a contract file of its own, never needed for correctness.

## Changed

- `api/migrations/100_crm_accounting_delete_block.sql` (crm-100, contract; second review: fail-closed guard, truncate
  guards, digest).
- `api/migrations/101_crm_client_erase_closed_trips.sql` (crm-101, contract; second review: kept-trip content erase,
  voucher and document functions, trip lock, tenant check, bill-to snapshot column, nullable proposal body).
- `api/tests/integration/test_crm100_accounting_delete_block.py` (new; the voided draft, the freshness function and the
  columns), `api/tests/integration/test_crm101_client_erase_closed_trips.py` (new).
- Tests that pinned the old behaviour (a trip erase took numbered invoices, payments, a charge, a bill line):
  `test_crm016_schema.py`, `test_crm024_schema.py`, `test_crm049_schema.py`, `test_crm051_schema.py` now assert the
  refusal (CRM11) and let the agency erase at offboarding take the rows.
- Second review: `test_crm024_schema.py`, `test_crm049_schema.py` (the delete of a numbered invoice's line or a charge
  now meets CRM58 first), `test_crm056_schema.py` (a trip with an approved / paid partner commission is no longer
  deletable outside the agency erase; the clean-up runs as the agency erase).
- `CONTEXT.md`: migration rows crm-100 and crm-101.
- Fix pass: crm-101's CRM12 check carries the ship gap guard (`app.erase_kept_trips`); the crm-101 test sets it in
  its erase helper and checks that a caller without it is refused on a kept trip (dry run and live).
- Ship-shape pass: the setting seed, its compiled default and its guide left this PR (crm-103, code PR); crm-101's
  traveller steps are the crm-038 list again (see Decisions). crm-102 (the session revocation table of the other issue
  of this PR) stays here as a contract file: its note is `AA-1399-crm102.md`.

## Tradeoffs

- A booking line or supplier already in the trash with a supplier bill stays in the trash for good after crm-100 (a
  live purge refuses it every day). The code PR counts it as `trash_kept_accounting_record`; the owner can restore it.
- A trip that blocks can no longer be trashed. Its client is still erased once the trip is closed (crm-101); while
  the trip is open (inquiry .. travelling) the client erase waits, as before: the owner finishes or cancels the trip
  first. A closed trip kept this way stays with no lead traveller; the screens that need a lead already answer
  `no_lead_traveller`.
- On a kept trip shared with other travellers, every trip-level item but the party documents, the manifest, AI drafts
  and voucher details stays (the title, notes, tasks, messages, other documents such as tickets or visa letters,
  proposal bodies and day notes, the trip's forms, call slots, dispatch rows and workflow runs: the other travellers'
  record too); the receipt lists each kind (`shared_content_kept`, code PR) so the owner can review them. Third
  review: the header comment names them all and the shared-trip test keeps a trip-level ticket. Generated party documents, the
  manifest and voucher details go.
- A kept sole trip loses its notes, threads and proposal text for good: the trip page of a closed trip shows its
  money and a code title, nothing else written about the client.

## Should know

- Ship order (fix pass): root PR with the DM-7.1 row of `crm.session_revocation` (crm-102) first (the Infra copy
  guard reads root master), then this PR and its apply (crm 100-102, contract, in number order), then the AA-1398
  code PR and its crm-103, then the AA-1399 code PR. Both code branches carry this branch as a merge (stacked), so
  their pull request CI passes before this PR merges; after the apply the wave tool merges main into them.

- SQLSTATE CRM58 is new (CRM57 was the last, crm-089); CRM59 is next.
- Tests that re-apply an old migration put its `crm.erase_subject` text back for the rest of the CI shard; the crm-100
  test of the offboarding exemption re-applies crm-101 first.
- On Dev the S310 pre-purge count found 0 accounting records among the due trash items, so applying crm-100 changes no
  pending purge outcome.
