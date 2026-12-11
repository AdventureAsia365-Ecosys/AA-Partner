"""Tests for .github/scripts/red_main_issue.py (AA-1273). Run from the repo root:

    python3 -B -m unittest discover -s .github/scripts -p 'test_red_main_issue.py'

Stdlib only; a fake `gh` answers from in-memory issues and comments and records every write (no network).
"""

from __future__ import annotations

import importlib.util
import io
import json
import subprocess
import sys
import unittest
from datetime import date
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("red_main_issue", HERE / "red_main_issue.py")
rm = importlib.util.module_from_spec(_spec)
sys.modules["red_main_issue"] = rm
_spec.loader.exec_module(rm)

TITLE = "Visual (agency host) is red on main"
LABEL = "visual-red"
TODAY = date(2026, 12, 11)
URL1 = "https://github.com/example-org/example-app/actions/runs/101"
URL2 = "https://github.com/example-org/example-app/actions/runs/102"
BOT = "github-actions[bot]"


class FakeGh:
    def __init__(self, issues=(), comments=None, fail_on=None, run_view=None):
        self.issues = list(issues)
        self.comments = comments or {}
        self.fail_on = fail_on
        self.run_view = run_view or {}
        self.writes: list[list[str]] = []

    def __call__(self, args):
        if self.fail_on and args[:2] == self.fail_on:
            raise subprocess.CalledProcessError(1, ["gh", *args], stderr="HTTP 403")
        if args[:2] == ["issue", "list"]:
            return json.dumps(self.issues)
        if args[:2] == ["run", "view"]:
            return json.dumps(self.run_view)
        if args[0] == "api" and "--paginate" in args:
            number = int(args[2].split("/")[-2])
            return "\n".join(json.dumps(c) for c in self.comments.get(number, []))  # gh prints each @json line
        self.writes.append(args)
        return ""


def sync(fake, *extra, result="failure", url=URL1, apply=True, today="2026-12-11"):
    argv = [
        "sync",
        "--title",
        TITLE,
        "--label",
        LABEL,
        "--result",
        result,
        "--run-url",
        url,
        "--sha",
        "abcdef1234567890",
        "--repo",
        "example-org/example-app",
        "--today",
        today,
    ]
    if apply:
        argv.append("--apply")
    ns = rm.parser().parse_args([*argv, *extra])
    buf = io.StringIO()
    code = rm.cmd_sync(ns, run=fake, out=buf)
    return code, buf.getvalue()


def issue(n, state="OPEN", title=TITLE, closed=None):
    return {"number": n, "title": title, "state": state, "closedAt": closed, "createdAt": "2026-12-01T00:00:00Z"}


class TestRed(unittest.TestCase):
    def test_first_red_opens_one_issue_with_the_run_link(self):
        fake = FakeGh()
        code, text = sync(fake)
        self.assertEqual(code, 0)
        self.assertEqual([w[:2] for w in fake.writes], [["label", "create"], ["issue", "create"]])
        body = fake.writes[1][fake.writes[1].index("--body") + 1]
        self.assertIn(URL1, body)
        self.assertIn("<!-- red-main-day:2026-12-11 -->", body)
        self.assertIn("**create**", text)

    def test_red_again_comments_once_a_day_then_edits_that_comment(self):
        fake = FakeGh([issue(5)])
        sync(fake)
        self.assertEqual(fake.writes[0][:3], ["issue", "comment", "5"])
        body = "<!-- red-main-day:2026-12-11 -->\nRed on 2026-12-11:\n- one " + URL1
        today_comment = {"id": 77, "body": body, "login": BOT}
        fake = FakeGh([issue(5)], {5: [{"id": 70, "body": "older", "login": BOT}, today_comment]})
        sync(fake, url=URL2)
        self.assertEqual(fake.writes[0][:4], ["api", "-X", "PATCH", "repos/example-org/example-app/issues/comments/77"])
        self.assertIn(URL1, fake.writes[0][-1])
        self.assertIn(URL2, fake.writes[0][-1])

    def test_the_same_run_twice_writes_nothing(self):
        today_comment = {"id": 77, "body": "<!-- red-main-day:2026-12-11 -->\n- " + URL1, "login": BOT}
        fake = FakeGh([issue(5)], {5: [today_comment]})
        sync(fake)
        self.assertEqual(fake.writes, [])

    def test_an_outsider_comment_with_the_day_mark_is_ignored(self):
        # Public repo: anyone can post the mark first. The bot neither edits that comment nor trusts its run links.
        planted = {"id": 66, "body": "<!-- red-main-day:2026-12-11 -->\n- " + URL1, "login": "someone-else"}
        fake = FakeGh([issue(5)], {5: [planted]})
        sync(fake)
        self.assertEqual(len(fake.writes), 1)
        self.assertEqual(fake.writes[0][:3], ["issue", "comment", "5"])
        mine = {"id": 77, "body": "<!-- red-main-day:2026-12-11 -->\n- " + URL1, "login": BOT}
        fake = FakeGh([issue(5)], {5: [planted, mine]})
        sync(fake, url=URL2)
        self.assertEqual(fake.writes[0][:4], ["api", "-X", "PATCH", "repos/example-org/example-app/issues/comments/77"])

    def test_a_new_day_gets_a_new_comment(self):
        yesterday = {"id": 77, "body": "<!-- red-main-day:2026-12-10 -->\n- " + URL1, "login": BOT}
        fake = FakeGh([issue(5)], {5: [yesterday]})
        sync(fake, url=URL2)
        self.assertEqual(fake.writes[0][:3], ["issue", "comment", "5"])

    def test_closed_earlier_today_is_reopened_not_duplicated(self):
        fake = FakeGh(
            [issue(4, "CLOSED", closed="2026-12-03T10:00:00Z"), issue(5, "CLOSED", closed="2026-12-11T01:00:00Z")]
        )
        sync(fake)
        self.assertEqual(fake.writes[0][:3], ["issue", "reopen", "5"])
        fake = FakeGh([issue(4, "CLOSED", closed="2026-12-03T10:00:00Z")])
        sync(fake)
        self.assertEqual(fake.writes[1][:2], ["issue", "create"])

    def test_another_title_with_the_label_is_not_mine(self):
        fake = FakeGh([issue(9, title="E2E Dev (CRM) is red")])
        sync(fake)
        self.assertEqual(fake.writes[1][:2], ["issue", "create"])

    def test_two_open_issues_keep_the_oldest(self):
        fake = FakeGh([issue(8), issue(6)])
        sync(fake)
        self.assertEqual(fake.writes[0][:3], ["issue", "close", "8"])
        self.assertIn("not planned", fake.writes[0])
        self.assertEqual(fake.writes[1][:3], ["issue", "comment", "6"])


class TestGreenAndOther(unittest.TestCase):
    def test_green_closes_the_open_issue(self):
        fake = FakeGh([issue(5)])
        sync(fake, result="success", url=URL2)
        self.assertEqual(fake.writes[0][:3], ["issue", "close", "5"])
        self.assertIn(URL2, fake.writes[0][fake.writes[0].index("--comment") + 1])

    def test_green_without_an_issue_and_cancelled_write_nothing(self):
        for result in ("success", "cancelled", "skipped", ""):
            fake = FakeGh([issue(5)] if result != "success" else [])
            code, _ = sync(fake, result=result)
            self.assertEqual((code, fake.writes), (0, []), result)


class TestModes(unittest.TestCase):
    def test_dry_run_writes_nothing_and_prints_the_plan(self):
        fake = FakeGh()
        code, text = sync(fake, apply=False)
        self.assertEqual((code, fake.writes), (0, []))
        self.assertIn("dry run (nothing written)", text)

    def test_from_run_reads_a_past_run_and_refuses_apply(self):
        fake = FakeGh(
            [issue(5)],
            run_view={
                "conclusion": "failure",
                "headSha": "1234567890abcdef",
                "url": URL1,
                "event": "workflow_run",
                "headBranch": "main",
                "workflowName": "Visual",
            },
        )
        code, text = sync(fake, "--from-run", "101", apply=False, result="", url="")
        self.assertEqual((code, fake.writes), (0, []))
        self.assertIn("**comment** #5", text)
        self.assertIn(URL1, text)
        code, _ = sync(fake, "--from-run", "101", result="", url="")
        self.assertEqual(code, 2)

    def test_a_failed_write_is_exit_1_and_a_failed_read_exit_2(self):
        self.assertEqual(sync(FakeGh([issue(5)], fail_on=["issue", "comment"]))[0], 1)
        self.assertEqual(sync(FakeGh(fail_on=["issue", "list"]))[0], 2)

    def test_red_without_a_link_is_refused(self):
        self.assertEqual(sync(FakeGh(), url="")[0], 2)


if __name__ == "__main__":
    unittest.main()
