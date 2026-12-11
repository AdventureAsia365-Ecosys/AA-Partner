# AA-1268 — relationship pairs in the CRM trash purge (first live run finding)

S311 lane `l2-aa1268-trash30` (Claude Code). The other half of the lane (crm-104, the 30-day trash window) is in
`AA-1268.md`; this PR does not depend on it.

## Finding

The first live `crm_lifecycle` run (10/12/2026 19:00 UTC, `dry_run` false): 64 agencies, 0 failed, 1 skipped; purged
140 trips, 140 travellers, 3 documents, 1 booking line, 76 agency suppliers; relations: 48 due, 24 purged and
`trash_kept_subject_not_found_count` 24.

Cause: a relationship is two rows. crm-006 `crm.traveler_relation_mirror` inserts the inverse row, mirrors
`deleted_at` / `deleted_by` / `purge_after` onto it, and on DELETE deletes the inverse in the same statement
(`inverse_id` is `ON DELETE SET NULL`, the trigger then deletes the row). So 24 trashed relationships are 48 due rows
with the same `purge_after`. The run listed all 48 at the start of the relation step; each erase of one row took its
inverse with it, and the erase of the inverse then raised CRM13 (`crm.erase_subject`: the subject no longer exists),
which `app/lifecycle/erase.py` maps to `subject_not_found` and the run counted as kept. Nothing was kept: all 48 rows are
gone. The DRY RUN before it said 48 purged (each row counted alone), so the two runs disagreed too.

No row stays behind: the purge order is right (relationships first, before the travellers they name; a traveller erase
also deletes every relationship from or to the traveller), and the integration test checks that no relationship row of
the agency is left with an empty or dangling `inverse_id`.

## Decisions

- **Count, do not change the purge order.** The order was right; only the counting was wrong.
- **Pair aware in the run, not in SQL.** The relation due list also reads `inverse_id` (`AS pair`; `NULL` for the other
  kinds). Once one row of a pair is purged (live) or would be (DRY RUN), its inverse is counted
  `trash_relation_already_gone` without a second erase. A DRY RUN and the live run now give the same counts (24 purged,
  24 already gone for the run above). A kept row (hold, delete block) does not mark its pair: the inverse gets its own
  turn and is kept for the same reason.
- **CRM13 in the trash purge is `trash_<kind>_already_gone`, never `trash_kept_subject_not_found`.** The item was in the
  due list in the same transaction a moment earlier, so only an earlier erase of the same run can have removed it.
- **The growth stop measure does not change.** The candidates stay the rows due (`due_trash_relation` 48 for that run);
  `already_gone` is not a `_purged` key, so `growth.deletions` does not count the inverse twice.

## Changed

- `api/app/lifecycle/job.py`: `PAIR_COLUMN`, the due lists read `pair`, the per-kind `gone` set in `_steps`, CRM13 ->
  `trash_<kind>_already_gone` in `_purge_one`, module docstring step 3.
- Tests: `tests/unit/test_aa1268_trash_relation_pairs.py` (pairs, a kept pair, CRM13 on a relation and a note, the
  growth measure); `tests/integration/test_aa1268_trash_relation_pairs.py` (two trashed pairs and a live one on
  PostgreSQL: DRY RUN and live both 2 purged / 2 already gone / nothing kept, 2 rows left = the live pair, no orphan).

## Tradeoffs

- The job result gains `trash_relation_already_gone_count` (and in theory other `trash_<kind>_already_gone_count`
  keys); `trash_kept_subject_not_found_count` goes to 0. No code in AA-Partner, AA-CIS-App or the root tools reads a
  `trash_kept_*` key by name (checked with git grep on main).
- `trash_relation_purged` counts relationships (pairs), the rows deleted are twice that; the `due_*` counts stay rows.

## Should know

- After deploy, the next live run reads `trash_kept_subject_not_found_count` 0; relationship pairs show as
  `trash_relation_purged_count` = `trash_relation_already_gone_count`.
- No note needed for docs pages: CONTEXT.md does not list the count keys.
