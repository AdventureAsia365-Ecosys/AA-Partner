"""AA-1340: ``crm.staff_today_counts`` counts what the staff lists show. SQL in a migration cannot import the lists'
``WHERE``, so this compares the texts: a list that changes without a new version of the function fails here. The numbers
on real rows: tests/integration/test_aa1340_counts_fn_db.py."""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from app.booking import extra_nights
from app.ops_release import staff as ops_staff
from app.support import sessions

MIGRATIONS = Path(__file__).resolve().parents[2] / "migrations"
CREATE = "CREATE OR REPLACE FUNCTION crm.staff_today_counts("


def _flat(sql: str) -> str:
    return re.sub(r"\s+", " ", sql).strip()


def _body() -> str:
    """The function text of the newest migration that writes it."""
    texts = [p.read_text(encoding="utf-8") for p in sorted(MIGRATIONS.glob("*.sql"))]
    newest = [t for t in texts if CREATE in t][-1]
    return _flat(newest.split(CREATE, 1)[1].split("$$;", 1)[0])


GRANT_WHERE = sessions.GRANT_SUMMARY_SQL.rsplit("WHERE", 1)[1]
[GRANT_STARTED] = re.findall(r"EXISTS \([^)]*\)", sessions.GRANT_SUMMARY_SQL)


@pytest.mark.parametrize(
    "fragment",
    [
        ops_staff.MISSING_WHERE.replace("$1::date", "local_day").replace("$2::date", "v_until"),
        ops_staff.WITHDRAWN_WHERE.replace("$1::date", "v_since"),
        extra_nights.OPEN_WHERE,
        GRANT_WHERE,
        f"NOT {GRANT_STARTED}",
        sessions._LIVE,
    ],
    ids=["missing", "withdrawn", "extra_nights", "grant", "grant_not_started", "live_session"],
)
def test_the_function_has_the_where_of_the_list(fragment: str) -> None:
    assert "$" not in fragment and _flat(fragment) in _body()


def test_the_function_runs_as_its_caller_and_names_the_agency_in_every_read() -> None:
    body = _body()
    assert "SECURITY INVOKER" in body and "SECURITY DEFINER" not in body
    # Each read carries its own tenant filter next to the RLS policy, but one: the NOT EXISTS hangs on a grant that has
    # it already.
    reads = re.findall(r"FROM crm\.\w+ \w+", body)
    assert len(reads) == 8 and body.count("tenant_id = v_agency") == 7
