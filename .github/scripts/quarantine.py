#!/usr/bin/env python3
"""AA-1273: the time-boxed quarantine of the Playwright E2E Dev and Visual runs (e2e/quarantine.json).

A flaky test that turns every run red for a reason outside the change hides the real reds and costs a triage each
time. Quarantine takes it out of the run for a fixed time, never for good: each entry names the test, an expiry date
and the GitHub issue whose owner fixes the test, and the run lists every quarantined test in its summary.

    {
      "suite": "e2e",                              e2e (playwright.config.ts, e2e/tests/) or visual (Visual run)
      "spec": "tests/slice1.spec.ts",              the spec file, relative to e2e/ (must exist)
      "title": "the form refuses without consent", optional: the test's title or a part of it; empty = the whole spec
      "until": "2026-12-20",                       last day the test is skipped (UTC); from the day after it runs again
      "issue": "https://github.com/<org>/<repo>/issues/<n>",   or "#<n>": the issue that owns the fix
      "reason": "why it is flaky and what fixes it"
    }

`check` validates the file, writes the quarantined tests of one suite as a Markdown table to the run summary, and
writes two step outputs: `grep_invert`, the regular expression to pass to `npx playwright test --grep-invert` (empty
when nothing is quarantined: never pass an empty pattern), and `expired`, the number of entries of the suite whose
time box ended. An expired entry is NOT skipped any more (the test runs again) and the workflow's last step fails the
run while `expired` is not 0: renew the entry with a new date and reason in a pull request, or delete it once the
test is fixed. There is no automatic renewal.

The pattern Playwright matches is the test's title path (`<spec file> <describe> <title>`, the project name and the
tags), so an entry becomes `<escaped spec file name>.*<escaped title>`.

    python3 .github/scripts/quarantine.py check --suite e2e [--file e2e/quarantine.json] [--today YYYY-MM-DD]
        [--summary "$GITHUB_STEP_SUMMARY"] [--github-output "$GITHUB_OUTPUT"]

Exit 0 = checked (expired entries are reported through the `expired` output), 2 = the file cannot be read or an entry
is invalid (the step fails, so the run fails before any test). Stdlib only.
Tests: python3 -B -m unittest discover -s .github/scripts -p 'test_quarantine.py'
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from dataclasses import dataclass
from datetime import UTC, date, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_FILE = ROOT / "e2e" / "quarantine.json"
SUITES = ("e2e", "visual")
ISSUE = re.compile(r"^(#\d+|https://github\.com/[\w.-]+/[\w.-]+/issues/\d+)$")
FIELDS = ("suite", "spec", "title", "until", "issue", "reason")
JS_SPECIAL = re.compile(r"[.*+?^${}()|[\]\\/]")


def js_escape(text: str) -> str:
    """Escape for a JavaScript RegExp (Playwright builds `new RegExp(pattern)`); Python's re.escape also escapes
    spaces and other characters, which a JavaScript pattern in unicode mode refuses."""
    return JS_SPECIAL.sub(lambda m: "\\" + m.group(0), text)


class QuarantineError(ValueError):
    pass


@dataclass(frozen=True)
class Entry:
    suite: str
    spec: str
    title: str
    until: date
    issue: str
    reason: str

    def expired(self, today: date) -> bool:
        return today > self.until

    def pattern(self) -> str:
        name = js_escape(Path(self.spec).name)
        return f"{name}.*{js_escape(self.title)}" if self.title else name


def _spec(where: str, spec: str, e2e_dir: Path) -> str:
    if not spec.endswith(".spec.ts") or ".." in Path(spec).parts or Path(spec).is_absolute():
        raise QuarantineError(f"{where}: spec must be a .spec.ts path under e2e/, got {spec!r}")
    if not (e2e_dir / spec).is_file():
        raise QuarantineError(f"{where}: e2e/{spec} does not exist (renamed or deleted? update the entry)")
    return spec


def _until(where: str, value: object) -> date:
    try:
        return date.fromisoformat(str(value or ""))
    except ValueError:
        raise QuarantineError(f"{where}: until must be a date YYYY-MM-DD, got {value!r}") from None


def entry(where: str, raw: object, e2e_dir: Path) -> Entry:
    """One entry, validated; QuarantineError names the problem."""
    if not isinstance(raw, dict):
        raise QuarantineError(f"{where}: an object expected")
    unknown = sorted(set(raw) - set(FIELDS))
    if unknown:
        raise QuarantineError(f"{where}: unknown field(s) {', '.join(unknown)}")
    suite, issue, reason = (str(raw.get(k) or "") for k in ("suite", "issue", "reason"))
    if suite not in SUITES:
        raise QuarantineError(f"{where}: suite must be one of {', '.join(SUITES)}, got {suite!r}")
    spec = _spec(where, str(raw.get("spec") or ""), e2e_dir)
    until = _until(where, raw.get("until"))
    if not ISSUE.match(issue):
        raise QuarantineError(f"{where}: issue must be '#<n>' or a GitHub issue URL, got {issue!r}")
    if not reason.strip():
        raise QuarantineError(f"{where}: reason is empty (why it is flaky and what fixes it)")
    return Entry(suite, spec, str(raw.get("title") or "").strip(), until, issue, reason.strip())


def parse(data: object, e2e_dir: Path) -> list[Entry]:
    """Every entry of the file, validated; QuarantineError names the first problem."""
    if not isinstance(data, dict) or data.get("format") != 1 or not isinstance(data.get("entries"), list):
        raise QuarantineError('format 1 with an "entries" list expected')
    return [entry(f"entry {i}", raw, e2e_dir) for i, raw in enumerate(data["entries"], start=1)]


def load(path: Path) -> list[Entry]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return []
    except (OSError, ValueError) as exc:
        raise QuarantineError(f"{path}: {exc}") from None
    return parse(data, path.parent)


def grep_invert(entries: list[Entry], suite: str, today: date) -> str:
    """One pattern for every active entry of the suite (expired ones run again)."""
    return "|".join(f"({e.pattern()})" for e in entries if e.suite == suite and not e.expired(today))


def summary(entries: list[Entry], suite: str, today: date) -> str:
    mine = [e for e in entries if e.suite == suite]
    lines = [f"### Quarantine ({suite})", ""]
    if not mine:
        return "\n".join([*lines, "No quarantined test (e2e/quarantine.json).", ""])
    lines += [
        "| Spec | Test | Until | Status | Issue | Reason |",
        "|---|---|---|---|---|---|",
    ]
    for e in sorted(mine, key=lambda e: (e.until, e.spec, e.title)):
        status = f"**EXPIRED** ({(today - e.until).days} d ago): runs again" if e.expired(today) else "skipped"
        reason = e.reason.replace("|", "\\|")
        lines.append(f"| `{e.spec}` | {e.title or '(whole spec)'} | {e.until} | {status} | {e.issue} | {reason} |")
    expired = sum(1 for e in mine if e.expired(today))
    if expired:
        lines += [
            "",
            f"{expired} quarantine(s) expired: this run fails. Renew the entry with a new date and reason "
            "in a pull request, or delete it once the test is fixed.",
        ]
    return "\n".join([*lines, ""])


def cmd_check(path: Path, suite: str, today: date, summary_path: str, output_path: str) -> int:
    try:
        entries = load(path)
    except QuarantineError as exc:
        print(f"::error::quarantine file: {exc}")
        return 2
    text = summary(entries, suite, today)
    pattern = grep_invert(entries, suite, today)
    expired = sum(1 for e in entries if e.suite == suite and e.expired(today))
    print(text)
    for e in entries:
        if e.suite == suite and e.expired(today):
            print(f"::error::quarantine of e2e/{e.spec} {e.title!r} expired on {e.until} ({e.issue})")
    if summary_path:
        with open(summary_path, "a", encoding="utf-8") as fh:
            fh.write(text + "\n")
    if output_path:
        with open(output_path, "a", encoding="utf-8") as fh:
            fh.write(f"grep_invert={pattern}\nexpired={expired}\n")
    return 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("check")
    c.add_argument("--suite", required=True, choices=SUITES)
    c.add_argument("--file", type=Path, default=DEFAULT_FILE)
    c.add_argument("--today", help="YYYY-MM-DD (tests); default today in UTC")
    c.add_argument("--summary", default="", help="file to append the Markdown table to (the run summary)")
    c.add_argument("--github-output", default="", help="file to append the step outputs to ($GITHUB_OUTPUT)")
    a = p.parse_args(argv)
    today = date.fromisoformat(a.today) if a.today else datetime.now(UTC).date()
    return cmd_check(a.file, a.suite, today, a.summary, a.github_output)


if __name__ == "__main__":
    sys.exit(main())
