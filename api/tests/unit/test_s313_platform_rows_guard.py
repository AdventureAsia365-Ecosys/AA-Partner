"""The integration suite's leftover-row guard (``_platform_tables_left_clean`` in tests/integration/conftest.py).

One session DB serves every module of a shard; S285 (AA-Partner #362): a catalogue row one file inserted and never
deleted made another file's count wrong. The fixture compares the row counts around each module; these tests cover its
decision and its baseline, the modules that left rows on 15/12/2026, which may only shrink.
"""

from __future__ import annotations

from tests.integration import conftest as guard

BASELINE_MAX = 13
EMPTY = dict.fromkeys(guard.PLATFORM_TABLES, 0)


def test_refuses_a_module_that_leaves_a_catalogue_row() -> None:
    after = {**EMPTY, "crm.aa_catalog_tour": 1}
    assert guard.rows_left_behind(EMPTY, after) == {"crm.aa_catalog_tour": 1}


def test_passes_a_module_that_deletes_or_rolls_back_its_rows() -> None:
    seeded = {**EMPTY, "crm.aa_catalog_state": 1}  # the row migration crm-017 seeds
    assert guard.rows_left_behind(seeded, dict(seeded)) == {}
    assert guard.rows_left_behind({**EMPTY, "crm.aa_content": 3}, EMPTY) == {}  # cleaned an earlier module's rows


def test_the_baseline_names_existing_modules_and_only_shrinks() -> None:
    baseline = guard.platform_rows_baseline()
    here = guard.PLATFORM_ROWS_BASELINE.parent
    assert [name for name in sorted(baseline) if not (here / name).is_file()] == []
    assert len(baseline) <= BASELINE_MAX, "clean up the rows in the new module instead of adding it to the baseline"
