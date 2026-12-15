"""The PR title workflow judges the PR as it is when the job runs, not the event payload (lesson S288, guard S313).

A re-run of a workflow keeps the payload of its first run. The body rules used to read
``github.event.pull_request.body``, so a body fixed by an App-token edit (which starts no new run) stayed red on
every re-run until an empty commit was pushed (Booking #303). Now a step reads the PR with ``gh api`` and the rule
step reads that file. This test runs the rule step's script on a fake PR file: a body fixed to have ids only on the
Refs line passes, a stray id or a closing keyword fails. The same file in AA-Booking, AA-Partner and
AA-TripPlanner-Web. Run: python3 -m unittest discover -s .github/scripts -p 'test_pr_title_live.py' (needs PyYAML).
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import yaml

WORKFLOW = Path(__file__).resolve().parents[1] / "workflows" / "pr-title.yml"
RULE_STEP = "Linear ids only on the Refs line, no closing keywords"


def _steps() -> list[dict]:
    return yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))["jobs"]["title"]["steps"]


def _rule(pr: dict) -> subprocess.CompletedProcess:
    script = next(s for s in _steps() if s.get("name") == RULE_STEP)["run"]
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "pr.json"
        path.write_text(json.dumps(pr), encoding="utf-8")
        env = {**os.environ, "PR_JSON": str(path)}
        return subprocess.run([sys.executable, "-c", script], env=env, capture_output=True, text=True, check=False)


def _pr(body: str, title: str = "fix: keep the quote total", login: str = "someone", ref: str = "fix/x") -> dict:
    return {"title": title, "body": body, "user": {"login": login}, "head": {"ref": ref}}


class LivePrTests(unittest.TestCase):
    def test_no_step_reads_the_title_or_body_from_the_event_payload(self):
        text = WORKFLOW.read_text(encoding="utf-8")
        self.assertNotIn("github.event.pull_request.body", text)
        self.assertNotIn("github.event.pull_request.title", text)

    def test_the_live_pr_is_read_before_the_rule_step(self):
        names = [s.get("name") for s in _steps()]
        read = next(i for i, s in enumerate(_steps()) if "gh api" in (s.get("run") or ""))
        self.assertIn("pulls/$PR_NUMBER", _steps()[read]["run"])
        self.assertLess(read, names.index(RULE_STEP))
        self.assertEqual(_steps()[read]["if"], "github.event_name == 'pull_request'")

    def test_a_body_fixed_to_ids_on_the_refs_line_passes(self):
        done = _rule(_pr("Summary of the change.\n\nRefs AA-101, AA-102\n\nAA-101 keeps its totals."))
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)

    def test_a_stray_id_or_a_closing_keyword_fails(self):
        for body in ("Refs AA-101\n\nAlso touches AA-777.", "Fixes AA-101", "Closes: AA-5"):
            with self.subTest(body):
                self.assertEqual(_rule(_pr(body)).returncode, 1)

    def test_an_id_in_the_live_title_fails(self):
        self.assertEqual(_rule(_pr("Refs AA-101", title="fix: AA-101 totals")).returncode, 1)

    def test_bot_prs_skip_only_the_stray_id_rule(self):
        self.assertEqual(_rule(_pr("Cites AA-9 for context.", login="dependabot[bot]")).returncode, 0)
        self.assertEqual(_rule(_pr("Fixes AA-9", login="dependabot[bot]")).returncode, 1)
        self.assertEqual(_rule(_pr("Cites AA-9.", ref="release-please--branches--main")).returncode, 0)

    def test_an_empty_body_passes(self):
        pr = _pr("")
        pr["body"] = None
        self.assertEqual(_rule(pr).returncode, 0)


if __name__ == "__main__":
    unittest.main()
