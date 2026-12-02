"""Tests for .github/scripts/dev_deploys.py (AA-1196 follow-up, S302). Run from the repo root:

    python3 -B -m unittest discover -s .github/scripts -p 'test_dev_deploys.py'

Stdlib only; a fake `gh` answers from in-memory runs (no network). The case of E2E Dev run 46862351182: a Deploy Web
Dev run created 31 s before the Run step and still rolling during it is an overlap; a deploy finished before the Run
step is not.
"""

from __future__ import annotations

import importlib.util
import io
import json
import subprocess
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("dev_deploys", HERE / "dev_deploys.py")
dd = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(dd)

SINCE = "2026-12-02T10:46:44Z"


def run_(rid, status, created, updated, wf="Deploy Web Dev"):
    return {
        "databaseId": rid,
        "status": status,
        "createdAt": created,
        "updatedAt": updated,
        "headSha": "f5cdcaec" + "0" * 32,
        "url": f"https://example.test/runs/{rid}",
        "workflowName": wf,
    }


class FakeGh:
    """Answers `gh run list --workflow <file> ...` from a dict of runs per workflow file; one list per call when a
    sequence is given (the wait loop sees the deploy finish)."""

    def __init__(self, by_workflow):
        self.by_workflow = by_workflow
        self.calls = []

    def __call__(self, args):
        self.calls.append(args)
        wf = args[args.index("--workflow") + 1]
        if args[args.index("--branch") + 1] != "main":
            raise AssertionError(f"not a main-branch listing: {args}")
        runs = self.by_workflow.get(wf, [])
        if runs and isinstance(runs[0], list):
            runs = runs.pop(0) if len(runs) > 1 else runs[0]
        return json.dumps(runs)


class OverlappingTest(unittest.TestCase):
    def test_deploy_rolling_through_the_run_is_an_overlap(self):
        rolling = run_(1, "in_progress", "2026-12-02T10:46:13Z", "2026-12-02T10:46:30Z")
        self.assertEqual(dd.overlapping([rolling], SINCE), [rolling])

    def test_deploy_completed_during_the_run_is_an_overlap(self):
        done = run_(2, "completed", "2026-12-02T10:46:13Z", "2026-12-02T10:51:25Z")
        self.assertEqual(dd.overlapping([done], SINCE), [done])

    def test_deploy_completed_before_the_run_is_not(self):
        before = run_(3, "completed", "2026-12-02T10:23:15Z", "2026-12-02T10:32:59Z", wf="Deploy Dev")
        self.assertEqual(dd.overlapping([before], SINCE), [])

    def test_queued_counts_whatever_its_times(self):
        queued = run_(4, "queued", "2026-12-02T09:00:00Z", "2026-12-02T09:00:00Z")
        self.assertEqual(dd.overlapping([queued], SINCE), [queued])

    def test_updated_exactly_at_since_is_in(self):
        edge = run_(5, "completed", "2026-12-02T10:40:00Z", SINCE)
        self.assertEqual(dd.overlapping([edge], SINCE), [edge])


class OverlappedCommandTest(unittest.TestCase):
    def test_exit_0_and_one_line_per_overlapping_run(self):
        gh = FakeGh(
            {
                "deploy-dev.yml": [run_(10, "completed", "2026-12-02T10:23:15Z", "2026-12-02T10:32:59Z", "Deploy Dev")],
                "deploy-web-dev.yml": [run_(11, "in_progress", "2026-12-02T10:46:13Z", "2026-12-02T10:50:50Z")],
            }
        )
        out = io.StringIO()
        self.assertEqual(dd.cmd_overlapped(SINCE, run=gh, out=out), 0)
        lines = out.getvalue().strip().splitlines()
        self.assertEqual(len(lines), 1)
        self.assertIn("Deploy Web Dev run 11 (f5cdcaec, in_progress", lines[0])
        self.assertEqual({c[c.index("--workflow") + 1] for c in gh.calls}, set(dd.WORKFLOWS))

    def test_exit_1_when_no_deploy_overlapped(self):
        gh = FakeGh(
            {
                "deploy-dev.yml": [],
                "deploy-web-dev.yml": [run_(12, "completed", "2026-12-02T09:00:00Z", "2026-12-02T09:10:00Z")],
            }
        )
        out = io.StringIO()
        self.assertEqual(dd.cmd_overlapped(SINCE, run=gh, out=out), 1)
        self.assertEqual(out.getvalue(), "")

    def test_exit_2_when_gh_fails(self):
        def broken(args):
            raise subprocess.CalledProcessError(1, ["gh", *args])

        self.assertEqual(dd.cmd_overlapped(SINCE, run=broken, out=io.StringIO()), 2)


class WaitCommandTest(unittest.TestCase):
    def test_waits_until_the_deploy_finishes(self):
        rolling = run_(20, "in_progress", "2026-12-02T10:46:13Z", "2026-12-02T10:48:00Z")
        done = run_(20, "completed", "2026-12-02T10:46:13Z", "2026-12-02T10:51:25Z")
        gh = FakeGh({"deploy-dev.yml": [], "deploy-web-dev.yml": [[rolling], [rolling], [done]]})
        sleeps = []
        out = io.StringIO()
        self.assertEqual(dd.cmd_wait(5, 30, run=gh, sleep=sleeps.append, out=out), 0)
        self.assertEqual(sleeps, [30, 30])
        self.assertTrue(out.getvalue().strip().endswith("no Dev deploy rolling"))

    def test_gives_up_with_a_warning_and_exit_0(self):
        rolling = run_(21, "queued", "2026-12-02T10:46:13Z", "2026-12-02T10:46:13Z")
        gh = FakeGh({"deploy-dev.yml": [rolling], "deploy-web-dev.yml": []})
        sleeps = []
        out = io.StringIO()
        self.assertEqual(dd.cmd_wait(3, 30, run=gh, sleep=sleeps.append, out=out), 0)
        self.assertEqual(len(sleeps), 3)
        self.assertIn("::warning::", out.getvalue())


class MainTest(unittest.TestCase):
    def test_overlapped_requires_since(self):
        with self.assertRaises(SystemExit):
            dd.main(["overlapped"])


if __name__ == "__main__":
    unittest.main()
