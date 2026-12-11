"""AA-1273: the contract between visual.yml and visual-report.yml. Run from the repo root:

    python3 -B -m unittest discover -s .github/scripts -p 'test_visual_report_workflow.py'

visual-report.yml reads the completed Visual run's agency-host job and its coverage marker step BY NAME, and the issue
it keeps must not depend on a job that visual.yml's cancel-in-progress can cancel. Stdlib only (text checks).
"""

from __future__ import annotations

import re
import unittest
from pathlib import Path

WORKFLOWS = Path(__file__).resolve().parents[1] / "workflows"
JOB = "Visual (agency host, signed in)"
MARKER = "Every page captured"


def read(name: str) -> str:
    return (WORKFLOWS / name).read_text(encoding="utf-8")


def code(text: str) -> str:
    """The workflow without its comment lines."""
    return "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("#"))


class TestVisualReportContract(unittest.TestCase):
    def setUp(self):
        self.visual = code(read("visual.yml"))
        self.report = code(read("visual-report.yml"))

    def test_the_report_follows_the_visual_workflow_by_name(self):
        self.assertRegex(self.visual, r"(?m)^name: Visual$")
        self.assertIn('workflows: ["Visual"]', self.report)
        self.assertIn("types: [completed]", self.report)

    def test_the_job_and_the_marker_step_it_reads_exist_in_visual(self):
        self.assertIn(f"    name: {JOB}\n", self.visual)
        self.assertIn(f'select(.name == "{JOB}")', self.report)
        self.assertIn(f'select(.name == "{MARKER}")', self.report)
        marker = re.search(rf"(?m)^      - name: {MARKER}\n        if: (.+)$", self.visual)
        self.assertIsNotNone(marker)
        self.assertEqual(marker.group(1), "success() && steps.pages.outputs.slugs == 'all'")

    def test_the_marker_is_the_last_step_of_the_last_job(self):
        # Every step of the agency-host job must have passed before the marker can say "every page passed".
        tail = self.visual.split(f"      - name: {MARKER}\n", 1)[1]
        self.assertNotRegex(tail, r"(?m)^\s+- (name|uses):")
        self.assertNotRegex(tail, r"(?m)^  [\w-]+:\s*$")

    def test_only_a_full_green_closes_the_issue(self):
        self.assertIn('if [ "$covered" = "success" ]; then', self.report)
        self.assertIn("result=green-changed-pages-only", self.report)

    def test_no_report_inside_the_cancellable_workflow_and_no_concurrency_on_the_report(self):
        self.assertNotIn("red_main_issue.py", self.visual)
        self.assertIn("cancel-in-progress: true", self.visual)
        self.assertNotIn("concurrency:", self.report)
        self.assertIn("red_main_issue.py sync --apply", self.report)


if __name__ == "__main__":
    unittest.main()
