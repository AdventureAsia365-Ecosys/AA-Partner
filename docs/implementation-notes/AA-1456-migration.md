# AA-1456 — the agency's price option on an AA line (migration-only PR)

Booking publishes `price_options` in `booking.b2b.v1` 1.24 (AA's several DMCs per tour). The agency picks one on the
trip's "Add AA item" form, and the pick is kept on the AA line it asks for. The code PR keeps its own note,
`AA-1456.md` (two files, so the migration PR and the code PR of one wave never add the same file).

## Decisions

- **The pick lives in `aa_pax.price_option_ref`, not in a new column.** `aa_pax` is the object of what Booking prices
  the line for (pax, nights, rooms); the Booking sync builds every quote and re-quote of the line from it, so a re-quote
  keeps the pick with no other change. A new column would have meant an ALTER of `crm.booking_line`, its
  `booking_line_aa_chk` and the crm-014 guard for a value only the definer path writes.
- **A 14-argument overload, the 13-argument function left as it is.** The running code calls the crm-017 function;
  the overload has no DEFAULT, so a 13-argument call is never ambiguous. The code PR calls the overload only when the
  agency picked an option.
- **Contract class, migration-only PR (MIG-4).** A new SECURITY DEFINER function with a grant to `crm_app`. The number
  is a real number (`109`, the next free one on main when the lane ended), not a `NEXT_crm` placeholder: the code PR
  must name the key in `REQUIRED_SCHEMA_VERSIONS`, and the wave ship tool moves only numeric keys into a waiting code
  PR (it hands it a `mig_number.py --map 109:<new>` when main took 109 first).
- **The guard names crm-017 (the function it overloads), not the previous number**, so a renumber at ship never
  leaves a stale "lands first" key.

## Changed

- `api/migrations/109_crm_aa_line_price_option.sql`: the overload, its grant, comment and registration.
- `api/tests/integration/test_aa1456_price_option_schema.py`: the pick is kept; NULL writes the same line as the
  crm-017 call; a ref off a trip plan or not a contract id is CRM33; the crm-017 refusals still apply; re-run no-op.
- `docs/context/migrations.md`: the row of this file.

## Tradeoffs

- The function body is a copy of crm-017's plus one check and one key: a later change to the member path must change
  both overloads until a contract file drops the 13-argument one (follow-up once the code PR is live).

## Should know

- No new table (no DM-7.1 retention row), no personal data (an opaque ref), no `crm.erase_subject` change.
- The ref is checked only for shape here; Booking checks it is one of this agency's options (422 `invalid` on the
  quote otherwise), and the API checks it against the product's options before it asks.
