#!/usr/bin/env python3
"""Dev deploys seen from the E2E Dev workflow (AA-1196 follow-up, S302): wait for them, and tell whether one overlapped
a test run.

A Dev deploy that rolls the ECS service while the Playwright suite runs puts two builds behind the load balancer
(deployment skew, lesson S262): a page served by one build loads its chunks or its `router.refresh()` payload from the
other, so the browser does a hard reload (a "shown once" link or a transient "saved" mark disappears) or never hydrates
(a click does nothing). E2E Dev run 46862351182 (02/12/2026) went red that way: Deploy Web Dev of f5cdcaec started
13 minutes into the run and the two specs that ran during the ECS rollout failed, while every spec after it, including
lifecycle-thin on the same "copy link" box, passed on the new build.

The workflow already waits before the tests (`wait`). A merge during the run is not prevented by that, so after a red
run the workflow asks `overlapped --since <start of the Run step>`: when a Deploy Dev / Deploy Web Dev run of main was
in flight at any moment since then, it waits for the deploys to finish and runs the failed tests once more
(`npx playwright test --last-failed`); that second result is the run's result. A red run without an overlapping deploy
stays red, with no second try (no blind retries: a red that is not explained by a deploy is a real red).

  wait       Wait (up to --attempts x --interval seconds) until no Deploy Dev / Deploy Web Dev run of main is queued
             or in progress. Exit 0 either way (a warning when the wait ran out), as the inline loop it replaces did.
             --until-verified (AA-1470): stop earlier, once the running deploy's post-deploy verify is green. The UX
             walk holds the concurrency group the deploy's studio smoke waits for: waiting for the whole deploy run
             there would be a deadlock.
  overlapped Exit 0 and print one line per run when a deploy run of main was in flight at any moment since --since
             (still queued / in progress, or updated at or after it); exit 1 when none was. Exit 2 when `gh` fails.
  superseded (AA-1470) Write superseded=true to --github-output when the E2E Dev run of a newer deploy is waiting
             behind run --run-id (that one tests the build that is live), false otherwise. Exit 0; false when `gh`
             fails (the suite then runs).

Needs GH_TOKEN (actions: read) and GH_REPO, as the gh CLI does. Stdlib only.
Run: python3 .github/scripts/dev_deploys.py wait|overlapped|superseded [--since 2026-12-02T10:46:44Z]
Tests: python3 -B -m unittest discover -s .github/scripts -p 'test_dev_deploys.py'
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from collections.abc import Callable
from datetime import datetime

WORKFLOWS = ("deploy-dev.yml", "deploy-web-dev.yml")
FIELDS = "databaseId,status,createdAt,updatedAt,headSha,url,workflowName"
WAITING = ("queued", "waiting", "requested", "pending")
IN_FLIGHT = ("in_progress", *WAITING)
E2E_WORKFLOW = "e2e-dev.yml"
VERIFY_JOB = "Post-deploy verify"  # the verify job of both deploy workflows (a called workflow: "name / name")

Runner = Callable[[list[str]], str]


def _gh(args: list[str]) -> str:
    return subprocess.run(["gh", *args], check=True, capture_output=True, text=True).stdout


def list_runs(workflow: str, run: Runner = _gh, limit: int = 10) -> list[dict]:
    """The latest runs of one deploy workflow on main (newest first)."""
    out = run(["run", "list", "--workflow", workflow, "--branch", "main", "--limit", str(limit), "--json", FIELDS])
    return json.loads(out or "[]")


def _instant(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def overlapping(runs: list[dict], since: str) -> list[dict]:
    """The runs in flight at any moment at or after `since`: still running, or last updated at or after it.

    A run's `updatedAt` is when it last changed state, so a run that completed before `since` is the only one left
    out; a run that completed during the test window, or is still rolling, is in.
    """
    start = _instant(since)
    hits = []
    for r in runs:
        if r.get("status") in IN_FLIGHT:
            hits.append(r)
        elif r.get("updatedAt") and _instant(r["updatedAt"]) >= start:
            hits.append(r)
    return hits


def busy(runs: list[dict]) -> int:
    return sum(1 for r in runs if r.get("status") in IN_FLIGHT)


def serving(run_id: int, run: Runner = _gh) -> bool:
    """True when this deploy run has rolled its build out and verified it, and nothing in it failed.

    What is left of such a run is the studio smoke and the reports, which change nothing on Dev. After a failed job the
    run may be rolling back, so it counts as rolling until it ends (its smoke is over or never starts by then).
    """
    try:
        jobs = json.loads(run(["run", "view", str(run_id), "--json", "jobs"]) or "{}").get("jobs", [])
    except (subprocess.CalledProcessError, ValueError):
        return False
    if any(j.get("conclusion") in ("failure", "cancelled", "timed_out") for j in jobs):
        return False
    return any(VERIFY_JOB in j.get("name", "") and j.get("conclusion") == "success" for j in jobs)


def rolling(runs: list[dict], run: Runner = _gh) -> int:
    """How many of one workflow's in-flight runs still change Dev: none while its running deploy is `serving`.

    A deploy workflow runs one at a time, so the runs behind a verified one cannot start before it ends; counting them
    would wait for a run that waits for the caller. Any in-flight status is asked, not only in_progress: a run whose one
    job left waits for a concurrency group may be listed as waiting itself.
    """
    if any(r.get("status") in IN_FLIGHT and serving(r["databaseId"], run) for r in runs):
        return 0
    return busy(runs)


def cmd_superseded(run_id: int, github_output: str, summary: str | None, run: Runner = _gh, out=sys.stdout) -> int:
    newer: list[dict] = []
    try:
        listed = run(
            ["run", "list", "--workflow", E2E_WORKFLOW, "--branch", "main", "--event", "workflow_run"]
            + ["--limit", "50", "--json", FIELDS]
        )
        newer = [r for r in json.loads(listed or "[]") if r["databaseId"] > run_id and r.get("status") in WAITING]
    except (subprocess.CalledProcessError, ValueError) as exc:
        print(f"::warning::could not list the E2E Dev runs ({exc}); the suite runs", file=out)
    with open(github_output, "a", encoding="utf-8") as fh:
        fh.write(f"superseded={'true' if newer else 'false'}\n")
    if newer:
        last = max(newer, key=lambda r: r["databaseId"])
        line = f"Not tested here: a newer deploy's run is waiting and tests the live build ({last.get('url', '')})."
        print(line, file=out)
        if summary:
            with open(summary, "a", encoding="utf-8") as fh:
                fh.write(line + "\n")
    else:
        print("no newer deploy's run is waiting: the suite runs", file=out)
    return 0


def cmd_overlapped(since: str, run: Runner = _gh, out=sys.stdout) -> int:
    try:
        hits = [h for wf in WORKFLOWS for h in overlapping(list_runs(wf, run), since)]
    except (subprocess.CalledProcessError, ValueError) as exc:
        print(f"could not list the Dev deploy runs: {exc}", file=sys.stderr)
        return 2
    for h in hits:
        print(
            f"{h.get('workflowName', '?')} run {h.get('databaseId')} ({str(h.get('headSha', ''))[:8]}, "
            f"{h.get('status')}, created {h.get('createdAt')}, updated {h.get('updatedAt')}): {h.get('url', '')}",
            file=out,
        )
    return 0 if hits else 1


def cmd_wait(
    attempts: int, interval: float, run: Runner = _gh, sleep=time.sleep, out=sys.stdout, until_verified: bool = False
) -> int:
    for i in range(1, attempts + 1):
        found = [list_runs(wf, run, limit=5) for wf in WORKFLOWS]
        n = sum(rolling(runs, run) if until_verified else busy(runs) for runs in found)
        if n == 0:
            print("no Dev deploy rolling", file=out)
            return 0
        print(f"a Dev deploy is still rolling ({n} run(s)); waiting {interval:g} s ({i}/{attempts})", file=out)
        sleep(interval)
    print(f"::warning::a Dev deploy was still rolling after {attempts} checks; testing anyway", file=out)
    return 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    w = sub.add_parser("wait")
    w.add_argument("--attempts", type=int, default=40)
    w.add_argument("--interval", type=float, default=30)
    w.add_argument("--until-verified", action="store_true", help="a deploy whose verify is green no longer counts")
    o = sub.add_parser("overlapped")
    o.add_argument("--since", required=True, help="UTC instant, e.g. 2026-12-02T10:46:44Z")
    s = sub.add_parser("superseded")
    s.add_argument("--run-id", type=int, required=True)
    s.add_argument("--github-output", required=True)
    s.add_argument("--summary")
    a = p.parse_args(argv)
    if a.cmd == "wait":
        return cmd_wait(a.attempts, a.interval, until_verified=a.until_verified)
    if a.cmd == "superseded":
        return cmd_superseded(a.run_id, a.github_output, a.summary)
    return cmd_overlapped(a.since)


if __name__ == "__main__":
    sys.exit(main())
