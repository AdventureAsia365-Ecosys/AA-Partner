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
  overlapped Exit 0 and print one line per run when a deploy run of main was in flight at any moment since --since
             (still queued / in progress, or updated at or after it); exit 1 when none was. Exit 2 when `gh` fails.

Needs GH_TOKEN (actions: read) and GH_REPO, as the gh CLI does. Stdlib only.
Run: python3 .github/scripts/dev_deploys.py wait|overlapped [--since 2026-12-02T10:46:44Z]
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
IN_FLIGHT = ("queued", "in_progress", "waiting", "requested", "pending")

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


def cmd_wait(attempts: int, interval: float, run: Runner = _gh, sleep=time.sleep, out=sys.stdout) -> int:
    for i in range(1, attempts + 1):
        n = sum(busy(list_runs(wf, run, limit=5)) for wf in WORKFLOWS)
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
    o = sub.add_parser("overlapped")
    o.add_argument("--since", required=True, help="UTC instant, e.g. 2026-12-02T10:46:44Z")
    a = p.parse_args(argv)
    if a.cmd == "wait":
        return cmd_wait(a.attempts, a.interval)
    return cmd_overlapped(a.since)


if __name__ == "__main__":
    sys.exit(main())
