"""Tests for .github/scripts/quarantine.py (AA-1273). Run from the repo root:

    python3 -B -m unittest discover -s .github/scripts -p 'test_quarantine.py'

Stdlib only. Each test writes its own quarantine file and invented spec files in a temporary e2e/ folder; the last
class reads the repo's real e2e/quarantine.json (it must always be valid and unexpired on main).
"""

from __future__ import annotations

import importlib.util
import io
import json
import re
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from datetime import date
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("quarantine", HERE / "quarantine.py")
q = importlib.util.module_from_spec(_spec)
sys.modules["quarantine"] = q
_spec.loader.exec_module(q)

TODAY = date(2026, 12, 11)


def entry(**over) -> dict:
    e = {
        "suite": "e2e",
        "spec": "tests/lantern.spec.ts",
        "title": "the lantern board shows (two) cards",
        "until": "2026-12-20",
        "issue": "https://github.com/example-org/example-app/issues/42",
        "reason": "the invented board loads late on the shared host; fix the wait in the spec",
    }
    e.update(over)
    return e


class Folder(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.e2e = Path(self.tmp.name) / "e2e"
        (self.e2e / "tests").mkdir(parents=True)
        (self.e2e / "visual").mkdir()
        (self.e2e / "tests" / "lantern.spec.ts").write_text("// invented\n")
        (self.e2e / "tests" / "harbour.spec.ts").write_text("// invented\n")
        (self.e2e / "visual" / "visual.spec.ts").write_text("// invented\n")
        self.file = self.e2e / "quarantine.json"

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, *entries: dict) -> None:
        self.file.write_text(json.dumps({"format": 1, "entries": list(entries)}))

    def check(self, suite: str = "e2e", today: date = TODAY) -> tuple[int, dict, str, str]:
        summary, output = self.e2e / "summary.md", self.e2e / "output.txt"
        summary.unlink(missing_ok=True)  # each check reads only what it wrote
        output.unlink(missing_ok=True)
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = q.cmd_check(self.file, suite, today, str(summary), str(output))
        outputs = {}
        if output.exists():
            for line in output.read_text().splitlines():
                k, _, v = line.partition("=")
                outputs[k] = v
        return code, outputs, summary.read_text() if summary.exists() else "", buf.getvalue()


class TestExpiry(Folder):
    def test_active_entry_is_skipped_and_listed(self):
        self.write(entry())
        code, out, summary, _ = self.check()
        self.assertEqual(code, 0)
        self.assertEqual(out["expired"], "0")
        self.assertEqual(
            out["grep_invert"],
            r"((?:^|[\s/])lantern\.spec\.ts\s(?:.*\s)?the\s+lantern\s+board\s+shows\s+\(two\)\s+cards(?:\s|$))",
        )
        self.assertIn(
            "| `tests/lantern.spec.ts` | the lantern board shows (two) cards | 2026-12-20 | skipped |", summary
        )

    def test_the_until_day_is_still_quarantined(self):
        self.write(entry(until="2026-12-11"))
        _, out, _, _ = self.check()
        self.assertEqual(out["expired"], "0")
        self.assertNotEqual(out["grep_invert"], "")

    def test_the_day_after_until_the_entry_expires_runs_again_and_fails_the_run(self):
        self.write(entry(until="2026-12-10"))
        code, out, summary, stdout = self.check()
        self.assertEqual(code, 0)  # reported through the output; the workflow's last step fails the run
        self.assertEqual(out["expired"], "1")
        self.assertEqual(out["grep_invert"], "")  # an expired test is not skipped any more
        self.assertIn("**EXPIRED** (1 d ago): runs again", summary)
        self.assertIn("this run fails", summary)
        self.assertIn("::error::quarantine of e2e/tests/lantern.spec.ts", stdout)

    def test_only_the_suite_asked_for(self):
        self.write(
            entry(), entry(suite="visual", spec="visual/visual.spec.ts", title="lantern-board dark", until="2026-12-01")
        )
        _, out, summary, _ = self.check("e2e")
        self.assertEqual(out["expired"], "0")
        self.assertNotIn("visual.spec.ts", summary)
        _, out, summary, _ = self.check("visual")
        self.assertEqual(out["expired"], "1")
        self.assertIn("lantern-board dark", summary)

    def test_whole_spec_and_several_entries(self):
        self.write(entry(title=""), entry(spec="tests/harbour.spec.ts", title="a quay"))
        _, out, summary, _ = self.check()
        self.assertEqual(
            out["grep_invert"],
            r"((?:^|[\s/])lantern\.spec\.ts(?:\s|$))|((?:^|[\s/])harbour\.spec\.ts\s(?:.*\s)?a\s+quay(?:\s|$))",
        )
        self.assertIn("(whole spec)", summary)

    def test_empty_or_missing_file_quarantines_nothing(self):
        _, out, summary, _ = self.check()
        self.assertEqual(out, {"grep_invert": "", "expired": "0"})
        self.assertIn("No quarantined test", summary)
        self.write()
        self.assertEqual(self.check()[1], {"grep_invert": "", "expired": "0"})


class TestValidation(Folder):
    def assertRefused(self, raw: dict, words: str):
        self.write(raw)
        code, out, _, stdout = self.check()
        self.assertEqual(code, 2)
        self.assertEqual(out, {})
        self.assertIn(words, stdout)

    def test_every_field_is_required(self):
        self.assertRefused(entry(until=""), "until must be a date")
        self.assertRefused(entry(until="20/12/2026"), "until must be a date")
        self.assertRefused(entry(issue=""), "issue must be")
        self.assertRefused(entry(issue="AA-1"), "issue must be")
        self.assertRefused(entry(reason="  "), "reason is empty")
        self.assertRefused(entry(suite="unit"), "suite must be one of")

    def test_the_spec_must_exist_under_e2e(self):
        self.assertRefused(entry(spec="tests/gone.spec.ts"), "does not exist")
        self.assertRefused(entry(spec="../api/x.spec.ts"), "must be a .spec.ts path under e2e/")
        self.assertRefused(entry(spec="tests/lantern.ts"), "must be a .spec.ts path")

    def test_unknown_fields_are_refused(self):
        self.assertRefused(entry(owner="someone"), "unknown field(s) owner")

    def test_bad_json_is_refused(self):
        self.file.write_text("{ not json")
        self.assertEqual(self.check()[0], 2)
        self.file.write_text(json.dumps({"format": 2, "entries": []}))
        self.assertEqual(self.check()[0], 2)

    def test_until_at_most_the_cap_after_today(self):
        last = date.fromordinal(TODAY.toordinal() + q.MAX_QUARANTINE_DAYS)
        self.write(entry(until=last.isoformat()))
        self.assertEqual(self.check()[0], 0)  # the boundary day is allowed
        past = date.fromordinal(last.toordinal() + 1)
        self.assertRefused(entry(until=past.isoformat()), f"at most {q.MAX_QUARANTINE_DAYS} days")
        self.assertRefused(entry(until="2099-12-31"), "renew it later in a new pull request")

    def test_the_cap_is_counted_from_the_run_day_so_time_only_shrinks(self):
        # Accepted on the day it was added, the same entry stays accepted later (its remaining time shrinks).
        last = date.fromordinal(TODAY.toordinal() + q.MAX_QUARANTINE_DAYS)
        self.write(entry(until=last.isoformat()))
        self.assertEqual(self.check(today=date.fromordinal(TODAY.toordinal() + 5))[0], 0)
        # Checked earlier than the cap allows (an entry dated far ahead), it is refused.
        self.assertEqual(self.check(today=date.fromordinal(TODAY.toordinal() - 1))[0], 2)

    def test_short_issue_reference(self):
        self.write(entry(issue="#7"))
        self.assertEqual(self.check()[0], 0)


class TestPattern(unittest.TestCase):
    def test_javascript_safe_escape(self):
        self.assertEqual(
            q.js_escape("a.b (c) [d] x/y $ ^ | + ? * {e}"), r"a\.b \(c\) \[d\] x\/y \$ \^ \| \+ \? \* \{e\}"
        )
        self.assertEqual(q.js_escape(r"back\slash"), r"back\\slash")
        # the same pattern means the same thing in Python's re (a stand-in for JavaScript here); Playwright greps the
        # title path joined by spaces: " <project> <file> <describe> <title> <tags>", case-insensitive
        pat = q.Entry("e2e", "tests/lantern.spec.ts", "shows (two) cards", TODAY, "#1", "r").pattern()
        self.assertTrue(re.search(pat, " chromium tests/lantern.spec.ts CRM lantern shows (two) cards @tag", re.I))
        self.assertFalse(re.search(pat, " chromium tests/lantern.spec.ts CRM lantern shows two cards", re.I))

    def test_a_title_matches_whole_words_only(self):
        pat = re.compile(q.Entry("visual", "visual/visual.spec.ts", "harbour", TODAY, "#1", "r").pattern(), re.I)
        hit = [" visual-1440 visual/visual.spec.ts harbour light", " visual-390 visual/visual.spec.ts harbour dark"]
        miss = [
            " visual-1440 visual/visual.spec.ts harbour-quay light",
            " visual-1440 visual/visual.spec.ts old-harbour dark",
            " visual-1440 visual/visual.spec.ts harbours light",
            " visual-1440 visual/other-visual.spec.ts harbour light",
        ]
        self.assertEqual([bool(pat.search(t)) for t in hit + miss], [True, True, False, False, False, False])

    def test_a_whole_spec_entry_matches_that_file_only(self):
        pat = re.compile(q.Entry("e2e", "tests/lantern.spec.ts", "", TODAY, "#1", "r").pattern(), re.I)
        self.assertTrue(pat.search(" chromium tests/lantern.spec.ts a lamp is lit"))
        self.assertTrue(pat.search(" chromium lantern.spec.ts a lamp is lit"))
        self.assertFalse(pat.search(" chromium tests/old-lantern.spec.ts a lamp is lit"))
        self.assertFalse(pat.search(" chromium tests/lantern.spec.tsx a lamp is lit"))


LIST_OUTPUT = """Listing tests:
  [visual-1440] › visual/visual.spec.ts:112:9 › harbour light
  [visual-390] › visual/visual.spec.ts:112:9 › harbour dark
  [chromium] › tests/lantern.spec.ts:20:5 › CRM lantern › the lantern board shows (two) cards
Total: 3 tests in 2 files
"""


class TestListed(Folder):
    def test_the_list_output_becomes_title_paths(self):
        self.assertEqual(
            q.listed_tests(LIST_OUTPUT),
            [
                " visual-1440 visual/visual.spec.ts harbour light",
                " visual-390 visual/visual.spec.ts harbour dark",
                " chromium tests/lantern.spec.ts CRM lantern the lantern board shows (two) cards",
            ],
        )

    def test_each_skipped_test_is_listed_under_its_entry_and_an_unmatched_entry_warns(self):
        self.write(
            entry(suite="visual", spec="visual/visual.spec.ts", title="harbour", issue="#5"),
            entry(suite="visual", spec="visual/visual.spec.ts", title="lighthouse", issue="#6"),
            entry(suite="visual", spec="visual/visual.spec.ts", title="old pier", until="2026-12-01"),  # expired
        )
        listing = self.e2e / "listed.txt"
        listing.write_text(LIST_OUTPUT)
        summary = self.e2e / "summary.md"
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = q.cmd_listed(self.file, "visual", TODAY, listing, "public pages", str(summary))
        self.assertEqual(code, 0)
        text = summary.read_text()
        self.assertIn("(visual, public pages): 3 test(s)", text)
        self.assertIn("| visual-1440 visual/visual.spec.ts harbour light | `visual/visual.spec.ts` harbour | #5 |", text)
        self.assertIn("| visual-390 visual/visual.spec.ts harbour dark | `visual/visual.spec.ts` harbour | #5 |", text)
        self.assertIn("CRM lantern the lantern board shows (two) cards | ? | ? |", text)  # another suite's test
        self.assertIn("::warning::the quarantine of e2e/visual/visual.spec.ts 'lighthouse' matches no test", buf.getvalue())
        self.assertNotIn("old pier", buf.getvalue())  # expired entries are not skipped, so not expected to match

    def test_no_listing_file_is_an_empty_section(self):
        self.write()
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = q.cmd_listed(self.file, "e2e", TODAY, self.e2e / "absent.txt", "", "")
        self.assertEqual(code, 0)
        self.assertIn("(e2e): 0 test(s)", buf.getvalue())


# AA-1470: the end of an invented red run, as the list reporter prints it (colours included on one line).
RED_OUTPUT = """
  ✘   3 tests/lantern.spec.ts:40:7 › Lantern board › the lantern board shows (two) cards (31.2s)
  ✓   4 tests/harbour.spec.ts:12:7 › Harbour › the quay opens (10.1s)

  1) tests/lantern.spec.ts:40:7 › Lantern board › the lantern board shows (two) cards

    Error: expect(locator).toBeVisible() failed

  \x1b[31m2) tests/harbour.spec.ts:30:7 › Harbour › the ferry leaves on time \x1b[39m

  3) [mobile] › ux/tide.spec.ts:8:7 › Tide walk › low tide → high tide

  2 failed
    tests/lantern.spec.ts:40:7 › Lantern board › the lantern board shows (two) cards
    tests/harbour.spec.ts:30:7 › Harbour › the ferry leaves on time
"""

PRS = [
    {"number": 701, "title": "fix: the ferry spec waits", "files": [{"path": "e2e/tests/harbour.spec.ts"}]},
    {"number": 702, "title": "feat: an unrelated page", "files": [{"path": "web/app/page.tsx"}]},
    {"number": "x", "files": [{"path": "e2e/tests/lantern.spec.ts"}]},
]


class TestRed(Folder):
    """AA-1470: a red run names, for each failed test, its quarantine row or its open fix pull request."""

    def setUp(self):
        super().setUp()
        (self.e2e / "ux").mkdir()
        (self.e2e / "ux" / "tide.spec.ts").write_text("// invented\n")

    def test_failed_tests_are_read_once_each_with_colours_removed(self):
        got = q.failed_tests(RED_OUTPUT)
        self.assertEqual(
            [(t.spec, t.title) for t in got],
            [
                ("tests/lantern.spec.ts", "Lantern board › the lantern board shows (two) cards"),
                ("tests/harbour.spec.ts", "Harbour › the ferry leaves on time"),
                ("ux/tide.spec.ts", "Tide walk › low tide → high tide"),
            ],
        )
        self.assertEqual(got[2].path, " mobile ux/tide.spec.ts Tide walk low tide → high tide")

    def test_open_prs_are_mapped_by_spec_file(self):
        self.assertEqual(q.open_prs_by_spec(PRS), {"tests/harbour.spec.ts": ["#701 fix: the ferry spec waits"]})
        self.assertEqual(q.open_prs_by_spec({"not": "a list"}), {})

    def test_each_red_test_names_its_row_its_pr_or_none(self):
        expired = entry(until="2026-12-10")  # the lantern row ended yesterday: the test ran again and failed
        failed = q.failed_tests(RED_OUTPUT)
        entries = [q.entry("entry 1", expired, self.e2e, TODAY)]
        text, warnings = q.red(entries, "e2e", TODAY, failed, q.open_prs_by_spec(PRS), "https://example.test/q.json")
        lantern, harbour, tide = (line for line in text.splitlines() if line.startswith("| `"))
        self.assertIn("[e2e/quarantine.json](https://example.test/q.json)", lantern)
        self.assertIn("until 2026-12-10 (**expired**: runs again)", lantern)
        self.assertIn("issues/42", lantern)
        self.assertIn("#701 fix: the ferry spec waits", harbour)
        self.assertIn("**none**", tide)
        self.assertEqual(len(warnings), 1)
        self.assertIn("e2e/ux/tide.spec.ts", warnings[0])

    def test_a_row_of_another_suite_does_not_own_the_test(self):
        row = q.entry("entry 1", entry(suite="visual"), self.e2e, TODAY)
        failed = q.failed_tests(RED_OUTPUT)[:1]
        text, warnings = q.red([row], "e2e", TODAY, failed, {}, "")
        self.assertIn("**none**", text)
        self.assertEqual(len(warnings), 1)

    def test_no_failed_line_says_so(self):
        text, warnings = q.red([], "e2e", TODAY, [], {}, "")
        self.assertIn("No failed test found", text)
        self.assertEqual(warnings, [])

    def test_cmd_red_writes_the_summary_and_never_fails(self):
        self.write(entry(spec="ux/tide.spec.ts", suite="ux", title="low tide"))
        out, prs, summary = self.e2e / "pw.txt", self.e2e / "prs.json", self.e2e / "summary.md"
        out.write_text(RED_OUTPUT, encoding="utf-8")
        prs.write_text(json.dumps(PRS))
        with redirect_stdout(io.StringIO()):
            code = q.cmd_red(self.file, "ux", TODAY, out, prs, "", str(summary))
        self.assertEqual(code, 0)
        self.assertIn("### Red tests and their owner (ux): 3 failed", summary.read_text())
        self.assertIn("`ux/tide.spec.ts` low tide, until 2026-12-20", summary.read_text())
        with redirect_stdout(io.StringIO()):
            self.assertEqual(q.cmd_red(self.file, "e2e", TODAY, self.e2e / "absent.txt", None, "", ""), 0)
        self.file.write_text("{broken")
        prs.write_text("{broken")
        with redirect_stdout(io.StringIO()):
            self.assertEqual(q.cmd_red(self.file, "e2e", TODAY, out, prs, "", ""), 0)

    def test_main_red_runs_from_the_command_line(self):
        self.write()
        out = self.e2e / "pw.txt"
        out.write_text(RED_OUTPUT, encoding="utf-8")
        argv = ["red", "--suite", "e2e", "--file", str(self.file), "--today", "2026-12-11", "--output", str(out)]
        with redirect_stdout(io.StringIO()):
            self.assertEqual(q.main(argv), 0)

    def test_ux_is_a_suite(self):
        self.assertIn("ux", q.SUITES)
        self.assertEqual(q.entry("entry 1", entry(suite="ux", spec="ux/tide.spec.ts"), self.e2e, TODAY).suite, "ux")


class TestRepoFile(unittest.TestCase):
    """The committed e2e/quarantine.json parses (a broken file would fail every E2E and Visual run)."""

    def test_repo_file_is_valid(self):
        entries = q.load(q.DEFAULT_FILE, date.today())
        for e in entries:
            self.assertIn(e.suite, q.SUITES)


if __name__ == "__main__":
    unittest.main()
