# AA-1209 (S307) — the Booking sync's proposal reads and the timezone check (C4.3 W50 findings 3 and 7)

Source: root `docs/audits/2026-12-07-S307-session/c43-w50/README.md` (findings 3 and 7) and its probe output; the S291
note `S291-crm-perf.md` (the event-driven proposal check this builds on).

## Decisions

- **Root cause, as far as the probe and a local reproduction show: plan shape, not volume.** Dev runs PostgreSQL 15,
  which has no right anti-join, and the RLS tenant value is unknown at plan time, so the planner estimates every agency
  at `1 / n_distinct(tenant_id)` of the rows. For the few busy agencies that is far too low, and nested-loop plans
  re-run an inner side once per candidate row:
  - `DUE_SQL`: the correlated `NOT EXISTS (booking_line JOIN option WHERE o.proposal_id = p.proposal_id)` was probed
    per accepted builder version (13,600 to 15,500 buffers a call, up from 1,150 in W49, growing with every accepted
    version, option and line).
  - `PARK_CLOSED_SQL`: `UPDATE ... WHERE proposal_id IN (SELECT ... LIMIT $2 FOR UPDATE SKIP LOCKED)` re-ran the
    locking subquery per proposal row of the agency (68,600 buffers a call, 0 rows). The new integration test shows
    the re-execution directly: with `LIMIT 1` and two closed versions the old statement parked **both** (each re-run
    skipped the row the UPDATE had just changed), the new one parks one.
- **Rewrite: compute each set once.** `DUE_SQL` reads the agency's lined versions once (`WITH lined AS MATERIALIZED`:
  every line whose id is one of an option's ids, exactly the old anti-join's condition, no `supplier_kind` filter
  added) and anti-joins the candidates against it. `PARK_CLOSED_SQL` picks the versions to park once (`WITH due AS
  MATERIALIZED (... ORDER BY ... LIMIT $2 FOR UPDATE OF q SKIP LOCKED)`) and the UPDATE joins them. A MATERIALIZED CTE
  is evaluated at most once whatever the planner picks, so the cost is one pass over the agency's lines (or its sent
  versions), not candidates x lines.
- **Skip agencies with nothing to find (the agency gate).** `proposal_lines.due_sets` first asks `SETS_GATE_SQL` (any
  accepted builder version with an accepted hold; its predicate is the partial index `proposal_one_accepted_uq`'s, so
  the read can stop at the first match: the measurement script's "GATE PLANS" section shows the scan it gets on Dev) and `holds.parked_due` asks `PARKED_GATE_SQL` (any sent version with a hold or a parked hold, or a withdrawn
  version with a parked hold). When the answer is no, neither heavy statement runs. Each gate is exactly the
  statement's own proposal predicate with the trip and line conditions left out, so it can only say "maybe" where the
  statement could find a row: no row is ever missed. The gates sit in the two functions (same transactions as before),
  so `app/booking/sync.py` (at its size baseline) is unchanged and the unit tests that stub `due_sets` /
  `parked_due` still hold.
- **No migration (crm-097 not used).** The gates are served by existing indexes (`proposal_one_accepted_uq`,
  `proposal_one_sent_uq`, `proposal_tenant_id_uq`); the rewritten statements need no new index. If W51 still shows
  `DUE_SQL` above ~1,000 buffers a call, a partial index on lined option ids is the next step.
- **`LOCK_SQL` unchanged.** It starts from one proposal by primary key and runs only when a set is due (46 rows in the
  W50 week); its anti-join is one probe.
- **Timezone list, once per process** (`app/intake/settings.py` `known_zone`): `SELECT name FROM pg_timezone_names`
  into a frozenset on first use, then a Python membership test (exact match, as `WHERE name = $1`). No TTL and no
  admin setting: the list changes only with the server's tz database (a PostgreSQL upgrade); the process restarts on
  every deploy. An empty answer is never kept.

## Changed

- `api/app/booking/proposal_lines.py`: `DUE_SQL` rewritten, `SETS_GATE_SQL` added, `due_sets` gated.
- `api/app/proposals/holds.py`: `PARK_CLOSED_SQL` rewritten, `PARKED_GATE_SQL` added, `parked_due` gated.
- `api/app/intake/settings.py`: `ZONE_SQL` replaced by `ZONES_SQL` + `known_zone` (process cache).
- Tests: `tests/unit/test_s307_sync_reads.py` (gates, kept predicates, zone cache), `tests/integration/
  test_s307_sync_reads.py` (old vs new rows on PostgreSQL, the gates), `tests/unit/test_aa1383_withdraw_release.py`
  (the park/list order now starts with the gate).
- Fix round 1 (S307 review): the integration test also checks `DUE_SQL` on one agency with a lined version and two
  unlined ones (copies of its row on two more trips, rolled back) under `LIMIT 1` and `LIMIT 10`, so the `lined` set
  is exercised as a set, not only empty or full; the gate comment no longer asserts its plan (the Dev measurement
  shows it).

## Tradeoffs

- `lined` reads all of the agency's lines on each due check of a gated-in agency (one pass, a few hundred rows today)
  instead of probing per candidate. Cheaper on Dev's shape and bounded; it still grows with the agency's lines,
  linearly.
- The gate adds one cheap query per check of an agency that has (or had) work; it saves the heavy statements, the
  UPDATE's row locks and two round trips for every agency without.
- The timezone cache can be stale until the next restart after a PostgreSQL upgrade (a new zone refused with the
  usual 422; a dropped one accepted, as the database checks only the shape).

## Should know

- Local PostgreSQL is 16 (it has right anti-joins and plans `DUE_SQL` well), so the local bench cannot reproduce Dev's
  15,500 buffers; the measurement script (`.tmp-session/S307/perf-cis-crm-bk-2/measure_crm_sync_reads.py` in the
  workspace, run on `aa-crm-dev-api`) EXPLAINs the old and new statements on Dev per agency. With hash and merge joins
  turned off locally (the worst nested-loop plan) the old `DUE_SQL` read 1,136 buffers and the new one 1,138 on 61
  candidates and 488 lines: the new one is bounded by the lines, the old one by candidates x options.
- The measurement script is read-only by default. `--with-update` really takes `FOR UPDATE` row locks on live proposal
  rows until its rollback (at most the 30 s `statement_timeout`), so a `crm_booking_sync` run at that moment skips
  those versions for one cycle: run it outside the sync's schedule.
- `PARK_CLOSED_SQL`'s result was already ignored by the caller; the visible difference is that it now never parks
  more than `$2` versions in one run.
