# AA-1334 — the API behind the Money worklists (API PR)

The web PR keeps its own note, `AA-1334.md`.

## Decisions

- **The aging buckets are a new platform setting**, `crm.payments.aging_bucket_days` (default `[30, 60, 90]`, crm-110).
  No existing setting fits: the reminder settings say how often the trip owner is nudged, not how a list is cut. It holds
  the last day of each overdue bucket; "not due" and "and more" are always there, so a value cannot leave a gap.
- **Migration and reader ship together**, as crm-106 and crm-108 did: the settings lint refuses a seeded setting without
  a reader, and the reader serves the compiled default until crm-110 applies. The web is the separate PR.
- **Counts and totals come from the database, over every invoice**, never from the 200 rows of the list. Totals are per
  currency and are what is still owed (total minus payments, never below zero), the figure each row shows.
- **An invoice without a due date is "not due"**, as `overdue` already read it.
- **The ledger by trip is a new route**, so `GET /bookings` answers exactly as before. A page is a number of trips, so a
  trip is never split over two pages. Trips still to run come first; the old list opened on the oldest trip.
- **A refund request names the trip lead**: the confirm step must name the client. The same name every role reads on the
  pipeline board, audited as a list view. Without the vault keys the name is null and the page names the trip.

## Changed

- `app/invoices/aging.py` (new), `app/invoices/service.py`, `app/routers/invoices.py`: `aging`, `counts`, `truncated`,
  `?bucket=`.
- `app/ledger/by_trip.py` (new), `app/routers/ledger.py`: `GET /bookings/by-trip`; `app/ledger/lines.py` shares its line
  and totals code with it.
- `app/payments/service.py`: `client_name`; `app/partners/service.py`: `trip_title` on the agency's own list.
- `app/thresholds.py`, `app/platform_settings/`, `api/migrations/110_crm_receivables_aging_setting.sql`: the setting.

## Tradeoffs

- The setting is platform-wide, not per agency: one rhythm is enough until an agency asks for its own.
- The search is ILIKE without an index; one agency's lines are few (row level security narrows them first).

## Should know

- No amount, status, permission or money rule changed. The partner's statement CSV still never names the trip (test).
- A bucket key names its first day (`d31`). After the setting changes, an old link answers 422 `invalid_bucket`.
