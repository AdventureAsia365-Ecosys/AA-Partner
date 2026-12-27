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
import re
import subprocess
import tempfile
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


def job(name, conclusion):
    return {"name": name, "status": "completed" if conclusion else "queued", "conclusion": conclusion}


VERIFIED = [job("Deploy web to ECS Dev", "success"), job("Post-deploy verify / Post-deploy verify", "success")]


class UntilVerifiedTest(unittest.TestCase):
    """AA-1470: the UX walk holds the group a deploy's studio smoke waits for, so it must not wait for that smoke."""

    def wait(self, web_runs, jobs, attempts=3):
        """The number of sleeps; `jobs`: the jobs of each run id."""
        lists = FakeGh({"deploy-dev.yml": [], "deploy-web-dev.yml": web_runs})

        def gh(args):
            return json.dumps({"jobs": jobs[int(args[2])]}) if args[:2] == ["run", "view"] else lists(args)

        sleeps = []
        dd.cmd_wait(attempts, 30, run=gh, sleep=sleeps.append, out=io.StringIO(), until_verified=True)
        return len(sleeps)

    def rolling(self, rid, status="in_progress"):
        return run_(rid, status, "2026-12-27T12:52:13Z", "2026-12-27T12:57:50Z")

    def test_a_verified_deploy_whose_smoke_waits_is_not_waited_for(self):
        for status in ("in_progress", "pending", "queued"):
            with self.subTest(status=status):
                self.assertEqual(self.wait([self.rolling(1, status)], {1: [*VERIFIED, job("Studio UI smoke", "")]}), 0)

    def test_nor_is_the_deploy_queued_behind_it(self):
        # Run 2 cannot start before run 1 ends, and run 1's smoke waits for the caller.
        self.assertEqual(self.wait([self.rolling(2, "pending"), self.rolling(1)], {1: VERIFIED, 2: []}), 0)

    def test_a_deploy_not_verified_yet_is_waited_for(self):
        jobs = {1: [job("Deploy web to ECS Dev", "success"), job("Post-deploy verify / Post-deploy verify", "")]}
        self.assertEqual(self.wait([self.rolling(1)], jobs), 3)

    def test_a_deploy_that_may_be_rolling_back_is_waited_for(self):
        jobs = {1: [*VERIFIED, job("Studio UI smoke / UI smoke portal (Playwright)", "failure")]}
        self.assertEqual(self.wait([self.rolling(1)], jobs), 3)

    def test_unreadable_jobs_count_as_rolling(self):
        def broken(args):
            raise subprocess.CalledProcessError(1, ["gh", *args])

        self.assertFalse(dd.serving(1, broken))

    def test_without_the_option_a_verified_deploy_still_counts(self):
        gh = FakeGh({"deploy-web-dev.yml": [self.rolling(1)]})
        sleeps = []
        dd.cmd_wait(2, 30, run=gh, sleep=sleeps.append, out=io.StringIO())
        self.assertEqual(len(sleeps), 2)


class SupersededTest(unittest.TestCase):
    def ask(self, run):
        with tempfile.TemporaryDirectory() as d:
            output, summary = Path(d) / "output", Path(d) / "summary"
            summary.touch()
            self.assertEqual(dd.cmd_superseded(20, str(output), str(summary), run=run, out=io.StringIO()), 0)
            return output.read_text().strip(), summary.read_text()

    def runs(self, *pairs):
        return FakeGh({"e2e-dev.yml": [run_(i, s, SINCE, SINCE, wf="E2E Dev") for i, s in pairs]})

    def test_a_newer_waiting_deploy_run_takes_over(self):
        gh = self.runs((22, "pending"), (21, "pending"), (20, "in_progress"))
        output, summary = self.ask(gh)
        self.assertEqual(output, "superseded=true")
        self.assertIn("runs/22", summary)
        # Only the runs of deploys are asked for: a waiting scheduled run never makes a deploy's run give way.
        self.assertEqual(gh.calls[0][gh.calls[0].index("--event") + 1], "workflow_run")

    def test_older_or_finished_runs_do_not(self):
        output, summary = self.ask(self.runs((21, "completed"), (20, "in_progress"), (19, "pending")))
        self.assertEqual((output, summary), ("superseded=false", ""))

    def test_the_suite_runs_when_gh_fails(self):
        def broken(args):
            raise subprocess.CalledProcessError(1, ["gh", *args])

        self.assertEqual(self.ask(broken)[0], "superseded=false")


class WorkflowQueueTest(unittest.TestCase):
    """AA-1470: the concurrency groups the workflows share (the header of e2e-dev.yml). actionlint does not check
    `queue` yet (.github/actionlint.yaml), so its values are checked here."""

    STUDIO = r"concurrency:\n\s+group: e2e-studio-user\n\s+cancel-in-progress: false\n\s+queue: max\n"

    def code(self, name):
        text = (HERE.parent / "workflows" / name).read_text(encoding="utf-8")
        return "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("#")) + "\n"

    def job(self, name, key):
        m = re.search(rf"(?ms)^  {key}:\n(.*?)(?=^  \w[\w-]*:\n|\Z)", self.code(name))
        self.assertIsNotNone(m, f"{name}: no job {key}")
        return m.group(1)

    def test_a_waiting_e2e_run_is_never_dropped(self):
        head = self.code("e2e-dev.yml").split("\njobs:\n")[0]
        self.assertRegex(head, r"(?s)group: e2e-dev\$\{\{.*\n  cancel-in-progress: false\n  queue: max\n?$")
        self.assertIn("github.event_name == 'workflow_run' && github.event.workflow_run.conclusion != 'success'", head)

    def test_only_a_deploys_run_gives_way_and_a_failed_question_never_stops_the_suite(self):
        self.assertIn("    if: github.event_name == 'workflow_run' &&", self.job("e2e-dev.yml", "turn"))
        self.assertIn("!cancelled() && needs.turn.outputs.superseded != 'true' &&", self.job("e2e-dev.yml", "slice1"))

    def test_every_user_of_the_studio_sign_in_takes_turns(self):
        users = {p.name for p in (HERE.parent / "workflows").glob("*.yml") if "secrets.E2EPORTALTOTP" in p.read_text()}
        # deploy-web-dev.yml only hands the secrets to the smoke it calls.
        self.assertEqual(users, {"e2e-dev.yml", "ui-smoke-portal.yml", "visual.yml", "deploy-web-dev.yml"})
        self.assertRegex(self.job("e2e-dev.yml", "ux-measure"), self.STUDIO)
        self.assertRegex(self.job("visual.yml", "deployed"), self.STUDIO)
        self.assertRegex(self.code("ui-smoke-portal.yml").split("\njobs:\n")[0] + "\n", self.STUDIO)

    def test_no_holder_of_the_studio_group_waits_for_a_smoke(self):
        waits = re.findall(r"dev_deploys\.py wait.*", self.job("e2e-dev.yml", "ux-measure"))
        self.assertEqual(len(waits), 1)
        self.assertIn("--until-verified", waits[0])
        self.assertNotIn("dev_deploys.py", self.job("visual.yml", "deployed"))
        for name in ("deploy-dev.yml", "deploy-web-dev.yml"):
            self.assertIn(f"    name: {dd.VERIFY_JOB}\n", self.job(name, "verify"))

    def test_the_smoke_stops_a_visual_run_and_no_visual_run_stops_the_smoke(self):
        smoke = self.job("deploy-web-dev.yml", "smoke")
        self.assertRegex(smoke, r"concurrency:\n\s+group: visual-agency-host\n\s+cancel-in-progress: true\n")
        head = self.code("visual.yml").split("\njobs:\n")[0]
        self.assertIn("(github.event_name == 'workflow_run' || inputs.base_url) && 'agency-host'", head)
        self.assertIn("cancel-in-progress: ${{ github.event_name != 'workflow_run' && !inputs.base_url }}", head)


class MainTest(unittest.TestCase):
    def test_overlapped_requires_since(self):
        with self.assertRaises(SystemExit):
            dd.main(["overlapped"])


if __name__ == "__main__":
    unittest.main()
