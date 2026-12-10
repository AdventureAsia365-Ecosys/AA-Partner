# AA-1398 (migration PR): crm-100, accounting records never leave through the trash

The code PR keeps its notes in `AA-1398.md`; this file covers the migration-only PR (MIG-4).

## Decisions

- **One function for "is this an accounting record holder"**: `crm.accounting_delete_blockers(scope, subject)`,
  scopes trip, booking_line, agency_supplier, tenant. The trash pre-check (code PR), the purge pre-check (code PR), the
  offboarding export rule (code PR) and `crm.trip_delete_blockers` all ask it, so they cannot disagree.
- **Codes reuse the crm-010 vocabulary** (`has_money`, `has_commission`) plus one new code `has_supplier_bill`: the
  web already words the first two, existing tests that pinned exact codes for a paid invoice stay true.
- **What counts** (S310 retention review 6.2 / 7.2, Accounting Law Art. 3(3), 13(4), 41(5)): an invoice that is not a
  draft (it carries a number from the gap-free sequence: open, claimed, paid, void, expired), any `crm.payment` row (a
  payment or a refund entry), an executed refund request, a cancellation charge with an amount (charged, paid or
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
- **No `crm.erase_subject` change**: redefining the 336-line function for the CRM12 relaxation (erase a client on a
  closed trip that keeps its invoices) belongs with the bill-to snapshot (see `AA-1398.md`, follow-up).

## Changed

- `api/migrations/100_crm_accounting_delete_block.sql` (crm-100, contract).
- `api/tests/integration/test_crm100_accounting_delete_block.py` (new).
- Tests that pinned the old behaviour (a trip erase took numbered invoices, payments, a charge, a bill line):
  `test_crm016_schema.py`, `test_crm024_schema.py`, `test_crm049_schema.py`, `test_crm051_schema.py` now assert the
  refusal (CRM11) and let the agency erase at offboarding take the rows.
- `CONTEXT.md`: migration row crm-100.

## Tradeoffs

- A booking line or supplier already in the trash with a supplier bill stays in the trash for good after crm-100 (a
  live purge refuses it every day). The code PR counts it as `trash_kept_accounting_record`; the owner can restore it.
- A trip that blocks can no longer be trashed, so a client on it cannot be erased (CRM12: a client on a trip that is not
  deleted). That was already true for a paid trip; it now covers open / void invoices too. The follow-up lets the
  client erase run on a closed trip (see `AA-1398.md`).

## Should know

- SQLSTATE CRM58 is new (CRM57 was the last, crm-089); CRM59 is next.
- On Dev the S310 pre-purge count found 0 accounting records among the due trash items, so applying crm-100 changes no
  pending purge outcome.
