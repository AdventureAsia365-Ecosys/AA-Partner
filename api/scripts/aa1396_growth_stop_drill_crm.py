#!/usr/bin/env python3
"""AA-1396 — the Dev drill of the CRM retention growth stop (data standards DM-7.2). Free (no AI call), and it leaves
nothing behind: every step runs inside one ``lifecycle_tx`` of a synthetic Dev agency that is rolled back at the end.

What it proves, on the Dev database with the deployed code (``app.lifecycle.job.run_agency``, the real SQL of the
previous-run read, the uncapped candidate count and the stopped-run record):

1. **stop**: a recorded live run of 1 item, then :data:`DRILL_ITEMS` synthetic trashed tasks past their purge date,
   then a live agency run with the multiplier in force and the floor set to 0 for the drill: the run stops
   (``reason_code`` ``growth_stopped``), every synthetic task is still there (deleted = 0) and a
   ``crm_lifecycle_stopped`` DRY RUN row is written;
2. **pass**: the same with a recorded live run of the candidate count the run will find (every item due, uncapped:
   ``app.lifecycle.job.due``): the run deletes the synthetic tasks.

Both steps are rolled back (the drill raises :class:`_Rollback` inside the transaction), so the baseline row, the
tasks, the stopped row, the audit events and any deletion of step 2 never commit. ``keys`` and ``store`` are None:
no traveller and no document object can be touched even inside the rolled-back step (they count as kept). The floor
0 makes a few synthetic items enough; the default floor (a setting) is covered by the unit tests.

  python3 scripts/aa1396_growth_stop_drill_crm.py                       # synthetic agency harbour-lights
  python3 scripts/aa1396_growth_stop_drill_crm.py --agency sen-vang

Through tools/ecs/ecsx.sh on aa-crm-dev-api: ``DRILL_AGENCY=<seed key>``. A real or pilot agency is refused. Output:
one JSON line per step, then ``{"verdict": "pass" | "fail"}``. Exit 0 when both steps behave as above, 1 otherwise,
2 when refused before any step.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import uuid
from pathlib import Path
from typing import Any


def _app_root(script: Path) -> Path | None:
    """The API root to put on sys.path: the checkout this script sits in, else /app (the image; ecsx runs a /tmp
    copy)."""
    parents = script.resolve().parents
    if len(parents) > 1 and (parents[1] / "app").is_dir():
        return parents[1]
    image = Path("/app")
    return image if (image / "app").is_dir() else None


ROOT = _app_root(Path(__file__))
if ROOT is not None and str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

ISSUE = "AA-1396"
DEFAULT_AGENCY = "harbour-lights"  # a synthetic Dev agency of app.seed.catalogue
DRILL_ITEMS = 3  # synthetic trashed tasks; with a previous run of 1 and the default multiplier of 2, 3 > 2 stops
TASK_KIND = "growth_drill"
ACTOR = "job:crm_lifecycle"  # app.tenancy.LIFECYCLE_ACTORS
SEED_ACTOR = "seed:aa1396-drill"

TASKS_SQL = """
INSERT INTO crm.task (kind, status, priority, created_by, deleted_at, deleted_by, purge_after)
SELECT $1, 'open', 'normal', $2, now() - interval '2 days', $2, now() - interval '1 day'
  FROM generate_series(1, $3)
"""
COUNT_SQL = "SELECT count(*) FROM crm.task WHERE kind = $1"
STOPPED_SQL = "SELECT count(*) FROM crm.lifecycle_run WHERE kind = 'crm_lifecycle_stopped' AND created_at = now()"


class _Rollback(Exception):
    """Raised inside the drill's transaction so nothing it did commits."""

    def __init__(self, out: dict[str, Any]) -> None:
        super().__init__("drill rollback")
        self.out = out


async def step(pool: Any, tenant_id: uuid.UUID, *, previous: int | None, factor: int) -> dict[str, Any]:
    """One rolled-back step: a recorded live run of ``previous`` candidates (None: of the count the run will find, so
    it passes), the synthetic tasks, then a live agency run with floor 0. Returns what the run did."""
    from app.lifecycle import growth
    from app.lifecycle import job as lifecycle_job
    from app.tenancy import lifecycle_tx

    try:
        async with lifecycle_tx(pool, tenant_id, actor=ACTOR) as ctx:
            await ctx.conn.execute("SELECT set_config('app.actor', $1, true)", SEED_ACTOR)
            await ctx.conn.execute(TASKS_SQL, TASK_KIND, SEED_ACTOR, DRILL_ITEMS)
            await ctx.conn.execute("SELECT set_config('app.actor', $1, true)", ACTOR)
            if previous is None:  # the pass step: the baseline is what the run will find
                previous = growth.candidates(await lifecycle_job.due(ctx, pilot=False))
            baseline = {f"{growth.DUE_PREFIX}trash_task": previous}  # the candidates measure (AA-1396 review)
            await ctx.conn.execute(lifecycle_job.RUN_SQL, lifecycle_job.LIFECYCLE, False, json.dumps(baseline))
            counts = await lifecycle_job.run_agency(
                ctx, dry_run=False, keys=None, store=None, rule=growth.GrowthRule(factor, 0)
            )
            stop = counts.get("growth_stop")
            out = {
                "previous": previous,
                "stopped": stop is not None,
                "reason_code": (stop or {}).get("reason_code"),
                "candidates": (stop or {}).get("candidates_count"),
                "allowed": (stop or {}).get("allowed_count"),
                "drill_tasks_left": int(await ctx.conn.fetchval(COUNT_SQL, TASK_KIND)),
                "stopped_rows": int(await ctx.conn.fetchval(STOPPED_SQL)),
                "trash_task_purged": counts.get("trash_task_purged"),
            }
            raise _Rollback(out)
    except _Rollback as rollback:
        return rollback.out
    raise AssertionError("unreachable: the drill step always rolls back")  # pragma: no cover


def verdict(stop_step: dict[str, Any], pass_step: dict[str, Any]) -> bool:
    """Both steps as the issue's Done-when says: the stop deleted nothing, the pass deleted the synthetic tasks."""
    return (
        stop_step["stopped"] is True
        and stop_step["reason_code"] == "growth_stopped"
        and stop_step["drill_tasks_left"] == DRILL_ITEMS
        and stop_step["stopped_rows"] == 1
        and pass_step["stopped"] is False
        and pass_step["drill_tasks_left"] == 0
    )


async def drill(pool: Any, tenant_id: uuid.UUID, factor: int) -> bool:
    stop_step = await step(pool, tenant_id, previous=1, factor=factor)
    print(json.dumps({"step": "stop", **stop_step}), flush=True)
    pass_step = await step(pool, tenant_id, previous=None, factor=factor)
    print(json.dumps({"step": "pass", **pass_step}), flush=True)
    ok = verdict(stop_step, pass_step)
    print(json.dumps({"verdict": "pass" if ok else "fail", "factor": factor, "issue": ISSUE}), flush=True)
    return ok


def agency_tenant(key: str) -> uuid.UUID:
    """The tenant id of a synthetic seed agency (app.seed.catalogue); any other key raises."""
    from app.seed.catalogue import BY_KEY

    if key not in BY_KEY:
        raise ValueError(f"not a synthetic seed agency: {key!r}")
    return BY_KEY[key].tenant_id


async def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--agency", default=os.environ.get("DRILL_AGENCY", DEFAULT_AGENCY), help="synthetic seed key")
    args = ap.parse_args(argv)

    from app import platform_settings as ps
    from app.db import Database
    from app.lifecycle import growth
    from app.settings import load_settings
    from app.tenancy import synthetic_agency

    try:
        tenant_id = agency_tenant(args.agency)
    except ValueError as exc:
        print(json.dumps({"refused": str(exc)}))
        return 2
    pool = await Database(load_settings()).pool()
    ps.install(pool)
    await ps.READER.refresh(force=True)  # the multiplier in force, not the compiled default (lesson S285)
    if not await synthetic_agency(pool, tenant_id):
        print(json.dumps({"refused": f"{args.agency} is not an untrashed synthetic, non-pilot agency here"}))
        return 2
    return 0 if await drill(pool, tenant_id, growth.GrowthRule.lifecycle().factor) else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
