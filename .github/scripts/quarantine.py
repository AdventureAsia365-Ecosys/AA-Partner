#!/usr/bin/env python3
"""AA-1273: the time-boxed quarantine of the Playwright E2E Dev, UX measurement and Visual runs (e2e/quarantine.json).

A flaky test that turns every run red for a reason outside the change hides the real reds and costs a triage each
time. Quarantine takes it out of the run for a fixed time, never for good: each entry names the test, an expiry date
and the GitHub issue whose owner fixes the test, and the run lists every quarantined test in its summary.

    {
      "suite": "e2e",                              e2e (playwright.config.ts, e2e/tests/), ux (the UX measurement
                                                   job of e2e-dev.yml, e2e/ux/, AA-1470) or visual (Visual run)
      "spec": "tests/slice1.spec.ts",              the spec file, relative to e2e/ (must exist)
      "title": "the form refuses without consent", optional: the test's title, a describe title, or whole words of
                                                   them; empty = the whole spec
      "until": "2026-12-20",                       last day the test is skipped (UTC); from the day after it runs again;
                                                   at most MAX_QUARANTINE_DAYS (30) days after the day it is checked
      "issue": "https://github.com/<org>/<repo>/issues/<n>",   or "#<n>": the issue that owns the fix
      "reason": "why it is flaky and what fixes it"
    }

`check` validates the file, writes the quarantined tests of one suite as a Markdown table to the run summary, and
writes two step outputs: `grep_invert`, the regular expression to pass to `npx playwright test --grep-invert` (empty
when nothing is quarantined: never pass an empty pattern), and `expired`, the number of entries of the suite whose
time box ended. An expired entry is NOT skipped any more (the test runs again) and the workflow's last step fails the
run while `expired` is not 0: renew the entry with a new date and reason in a pull request, or delete it once the
test is fixed. There is no automatic renewal.

The pattern Playwright matches (case-insensitive) is the test's title path joined by spaces (` <project> <spec file>
<describe> <title> <tags>`), so an entry becomes the escaped spec file name, then the escaped title, each anchored at
whitespace on both sides: a title is matched as whole words only, so the visual entry `settings` skips `settings light`
and `settings dark` but never `settings-calendar light` or `crm-settings dark`.

`red` (AA-1470) reads the output of a red Playwright call and writes, for each failed test, who owns it: the
quarantine row that matches it (an expired one runs again), else every open pull request that changes its spec file,
else "no owner yet" with a warning, so a red scheduled run names its quarantine row or its fix pull request in the run
summary instead of only "red".

`listed` reads `npx playwright test --list --grep "$GREP_INVERT"` (the tests the pattern really leaves out, by
Playwright's own matcher) and writes them to the run summary under the entry that matched each one; an active entry that
matches no test of the run is named with a warning (a typo, a renamed test, or a page this run does not capture).

    python3 .github/scripts/quarantine.py check --suite e2e [--file e2e/quarantine.json] [--today YYYY-MM-DD]
        [--summary "$GITHUB_STEP_SUMMARY"] [--github-output "$GITHUB_OUTPUT"]
    python3 .github/scripts/quarantine.py listed --suite e2e --list quarantined.txt [--label "public pages"]
        [--summary "$GITHUB_STEP_SUMMARY"]
    python3 .github/scripts/quarantine.py red --suite e2e --output playwright.txt [--prs open-prs.json]
        [--file-url "$SERVER/$REPO/blob/$SHA/e2e/quarantine.json"] [--summary "$GITHUB_STEP_SUMMARY"]

Exit 0 = checked (expired entries are reported through the `expired` output), 2 = the file cannot be read or an entry
is invalid, its `until` included (the step fails, so the run fails before any test). `listed` and `red` always exit 0.
Stdlib only.
Tests: python3 -B -m unittest discover -s .github/scripts -p 'test_quarantine.py'
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_FILE = ROOT / "e2e" / "quarantine.json"
SUITES = ("e2e", "ux", "visual")
ISSUE = re.compile(r"^(#\d+|https://github\.com/[\w.-]+/[\w.-]+/issues/\d+)$")
FIELDS = ("suite", "spec", "title", "until", "issue", "reason")
JS_SPECIAL = re.compile(r"[.*+?^${}()|[\]\\/]")
# The CI guard-rail bound of a time box (S279 thresholds audit section 4 item 9: the bound of a value is a guard rail,
# widened only by a reviewed pull request). CI has no settings registry to read it from; the follow-up to move it into
# one is in docs/implementation-notes/AA-1273.md. Checked against the day of the run, so an entry's remaining time only
# shrinks: a longer quarantine is a renewal in a new pull request.
MAX_QUARANTINE_DAYS = 30  # technical-constant: CI guard-rail bound, no settings registry in CI (AA-1273 follow-up)
# AA-1470: a failed test as the list reporter numbers it at the end of a run ("  1) [project] › tests/a.spec.ts:12:7 ›
# describe › title"; no project part when the config names none).
FAILED_LINE = re.compile(
    r"^\s*\d+\)\s+(?:\[(?P<project>[^\]]*)\]\s+›\s+)?(?P<file>\S+?\.spec\.ts):\d+:\d+\s+›\s+(?P<rest>.+?)\s*$"
)
ANSI = re.compile(r"\x1b\[[0-9;]*m")
LIST_LINE = re.compile(r"^\s*\[(?P<project>[^\]]*)\]\s+›\s+(?P<file>\S+?):\d+:\d+\s+›\s+(?P<rest>.+?)\s*$")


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
        """The spec file name (after whitespace or a folder slash) and the title, each followed by whitespace or the
        end: whole words only, never a longer slug or title that merely contains the text."""
        name = rf"(?:^|[\s/]){js_escape(Path(self.spec).name)}"
        if not self.title:
            return rf"{name}(?:\s|$)"
        words = r"\s+".join(js_escape(w) for w in self.title.split())
        return rf"{name}\s(?:.*\s)?{words}(?:\s|$)"


def _spec(where: str, spec: str, e2e_dir: Path) -> str:
    if not spec.endswith(".spec.ts") or ".." in Path(spec).parts or Path(spec).is_absolute():
        raise QuarantineError(f"{where}: spec must be a .spec.ts path under e2e/, got {spec!r}")
    if not (e2e_dir / spec).is_file():
        raise QuarantineError(f"{where}: e2e/{spec} does not exist (renamed or deleted? update the entry)")
    return spec


def _until(where: str, value: object, today: date) -> date:
    try:
        until = date.fromisoformat(str(value or ""))
    except ValueError:
        raise QuarantineError(f"{where}: until must be a date YYYY-MM-DD, got {value!r}") from None
    latest = today + timedelta(days=MAX_QUARANTINE_DAYS)
    if until > latest:
        raise QuarantineError(
            f"{where}: until {until} is past {latest}: a quarantine lasts at most {MAX_QUARANTINE_DAYS} days from the "
            "day the run checks it (renew it later in a new pull request, with a new reason)"
        )
    return until


def entry(where: str, raw: object, e2e_dir: Path, today: date) -> Entry:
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
    until = _until(where, raw.get("until"), today)
    if not ISSUE.match(issue):
        raise QuarantineError(f"{where}: issue must be '#<n>' or a GitHub issue URL, got {issue!r}")
    if not reason.strip():
        raise QuarantineError(f"{where}: reason is empty (why it is flaky and what fixes it)")
    return Entry(suite, spec, str(raw.get("title") or "").strip(), until, issue, reason.strip())


def parse(data: object, e2e_dir: Path, today: date) -> list[Entry]:
    """Every entry of the file, validated; QuarantineError names the first problem."""
    if not isinstance(data, dict) or data.get("format") != 1 or not isinstance(data.get("entries"), list):
        raise QuarantineError('format 1 with an "entries" list expected')
    return [entry(f"entry {i}", raw, e2e_dir, today) for i, raw in enumerate(data["entries"], start=1)]


def load(path: Path, today: date) -> list[Entry]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return []
    except (OSError, ValueError) as exc:
        raise QuarantineError(f"{path}: {exc}") from None
    return parse(data, path.parent, today)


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
        entries = load(path, today)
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


def listed_tests(text: str) -> list[str]:
    """The tests of a `playwright test --list` output, each as the title path Playwright greps (` <project> <file>
    <describe> <title>`); other lines (the header, the total) are left out."""
    out = []
    for line in text.splitlines():
        m = LIST_LINE.match(line)
        if m:
            rest = " ".join(part.strip() for part in m["rest"].split(" › "))
            out.append(f" {m['project']} {m['file']} {rest}")
    return out


def listed(entries: list[Entry], suite: str, today: date, tests: list[str], label: str) -> tuple[str, list[str]]:
    """The summary section of the tests the quarantine leaves out of this run, and a warning per active entry that
    matches none (Python's re stands in for Playwright's JavaScript RegExp: the escaped patterns mean the same)."""
    active = [e for e in entries if e.suite == suite and not e.expired(today)]
    rx = [(e, re.compile(e.pattern(), re.IGNORECASE)) for e in active]
    head = f"#### Left out of this run by the quarantine ({suite}{', ' + label if label else ''}): {len(tests)} test(s)"
    lines = [head, ""]
    hits = {id(e): 0 for e in active}
    if tests:
        lines += ["| Test | Entry | Issue |", "|---|---|---|"]
    for t in tests:
        owners = [e for e, r in rx if r.search(t)]
        for e in owners:
            hits[id(e)] += 1
        entry_text = "; ".join(f"`{e.spec}` {e.title or '(whole spec)'}" for e in owners) or "?"
        issues = ", ".join(e.issue for e in owners) or "?"
        lines.append(f"| {t.strip().replace('|', chr(92) + '|')} | {entry_text} | {issues} |")
    warnings = [
        f"the quarantine of e2e/{e.spec} {e.title!r} matches no test of this run (a typo, a renamed test, or a page "
        "this run does not capture)"
        for e in active
        if hits[id(e)] == 0
    ]
    if warnings:
        lines += ["", *[f"- {w}" for w in warnings]]
    return "\n".join([*lines, ""]), warnings


def cmd_listed(path: Path, suite: str, today: date, list_path: Path, label: str, summary_path: str) -> int:
    try:
        entries = load(path, today)
        tests = listed_tests(list_path.read_text(encoding="utf-8")) if list_path.is_file() else []
    except (QuarantineError, OSError) as exc:
        print(f"::warning::quarantine listing: {exc}")
        return 0
    text, warnings = listed(entries, suite, today, tests, label)
    print(text)
    for w in warnings:
        print(f"::warning::{w}")
    if summary_path:
        with open(summary_path, "a", encoding="utf-8") as fh:
            fh.write(text + "\n")
    return 0


@dataclass(frozen=True)
class Failed:
    spec: str  # as Playwright prints it, relative to e2e/ (tests/a.spec.ts, ux/b.spec.ts)
    title: str  # describe › title
    path: str  # the title path an entry's pattern is matched against (as `listed_tests`)


def failed_tests(text: str) -> list[Failed]:
    """The failed tests of a Playwright list-reporter output, once each, in order (ANSI colours removed)."""
    out: list[Failed] = []
    seen: set[tuple[str, str]] = set()
    for raw in text.splitlines():
        m = FAILED_LINE.match(ANSI.sub("", raw))
        if not m:
            continue
        parts = [part.strip() for part in m["rest"].split(" › ")]
        key = (m["file"], " › ".join(parts))
        if key in seen:
            continue
        seen.add(key)
        project = f" {m['project']}" if m["project"] else ""
        out.append(Failed(m["file"], key[1], f"{project} {m['file']} {' '.join(parts)}"))
    return out


def open_prs_by_spec(prs: object) -> dict[str, list[str]]:
    """`<spec>` (relative to e2e/) -> the open pull requests (as "#n title") that change it, from `gh pr list --json
    number,title,files`; anything malformed is skipped."""
    out: dict[str, list[str]] = {}
    for pr in prs if isinstance(prs, list) else []:
        if not isinstance(pr, dict) or not isinstance(pr.get("number"), int):
            continue
        label = f"#{pr['number']} {str(pr.get('title') or '').strip()}".strip()
        for f in pr.get("files") or []:
            path = f.get("path") if isinstance(f, dict) else None
            if isinstance(path, str) and path.startswith("e2e/") and path.endswith(".spec.ts"):
                out.setdefault(path[len("e2e/") :], []).append(label)
    return out


def _row_text(rows: list[Entry], today: date, where: str) -> str:
    return "; ".join(
        f"{where} `{e.spec}` {e.title or '(whole spec)'}, until {e.until}"
        f"{' (**expired**: runs again)' if e.expired(today) else ''}, {e.issue}"
        for e in rows
    )


def red(
    entries: list[Entry], suite: str, today: date, failed: list[Failed], prs: dict[str, list[str]], file_url: str
) -> tuple[str, list[str]]:
    """The run summary section of a red call: each failed test with its quarantine row, else its fix pull requests,
    else "no owner yet"; and one warning per failed test that has neither."""
    mine = [(e, re.compile(e.pattern(), re.IGNORECASE)) for e in entries if e.suite == suite]
    lines = [f"### Red tests and their owner ({suite}): {len(failed)} failed", ""]
    if not failed:
        lines.append("No failed test found in the Playwright output (a setup step or the type check?).")
        return "\n".join([*lines, ""]), []
    lines += ["| Test | Quarantine row | Fix pull request |", "|---|---|---|"]
    where = f"[e2e/quarantine.json]({file_url})" if file_url else "e2e/quarantine.json"
    warnings = []
    for t in failed:
        row_text = _row_text([e for e, rx in mine if rx.search(t.path)], today, where)
        fixes = ", ".join(prs.get(t.spec, []))
        if not row_text and not fixes:
            row_text = "**none**"
            fixes = "**none**: open a fix pull request that changes the spec, or add a dated row (quarantine.py rules)"
            warnings.append(f"e2e/{t.spec} {t.title!r} is red with no quarantine row and no open fix pull request")
        test_text = f"`{t.spec}` › {t.title}".replace("|", "\\|")
        lines.append(f"| {test_text} | {row_text or '-'} | {fixes or '-'} |")
    return "\n".join([*lines, ""]), warnings


def _read_failed(output: Path) -> list[Failed]:
    try:
        return failed_tests(output.read_text(encoding="utf-8", errors="replace")) if output.is_file() else []
    except OSError as exc:
        print(f"::warning::Playwright output: {exc}")
        return []


def _read_prs(prs_path: Path | None) -> dict[str, list[str]]:
    if not prs_path or not prs_path.is_file():
        return {}
    try:
        return open_prs_by_spec(json.loads(prs_path.read_text(encoding="utf-8")))
    except (OSError, ValueError) as exc:
        print(f"::warning::open pull requests: {exc}")
        return {}


def cmd_red(
    path: Path, suite: str, today: date, output: Path, prs_path: Path | None, file_url: str, summary_path: str
) -> int:
    try:
        entries = load(path, today)
    except QuarantineError as exc:
        print(f"::warning::quarantine file: {exc}")
        entries = []
    text, warnings = red(entries, suite, today, _read_failed(output), _read_prs(prs_path), file_url)
    print(text)
    for w in warnings:
        print(f"::warning::{w}")
    if summary_path:
        with open(summary_path, "a", encoding="utf-8") as fh:
            fh.write(text + "\n")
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
    s = sub.add_parser("listed")
    s.add_argument("--suite", required=True, choices=SUITES)
    s.add_argument("--file", type=Path, default=DEFAULT_FILE)
    s.add_argument("--today", help="YYYY-MM-DD (tests); default today in UTC")
    s.add_argument("--list", type=Path, required=True, help="the output of playwright test --list --grep PATTERN")
    s.add_argument("--label", default="", help="which Playwright call (e.g. public pages)")
    s.add_argument("--summary", default="", help="file to append the Markdown table to (the run summary)")
    r = sub.add_parser("red")
    r.add_argument("--suite", required=True, choices=SUITES)
    r.add_argument("--file", type=Path, default=DEFAULT_FILE)
    r.add_argument("--today", help="YYYY-MM-DD (tests); default today in UTC")
    r.add_argument("--output", type=Path, required=True, help="the output of the red npx playwright test call")
    r.add_argument("--prs", type=Path, help="gh pr list --state open --json number,title,files output")
    r.add_argument("--file-url", default="", help="the link to the quarantine file at this run's commit")
    r.add_argument("--summary", default="", help="file to append the Markdown table to (the run summary)")
    a = p.parse_args(argv)
    today = date.fromisoformat(a.today) if a.today else datetime.now(UTC).date()
    if a.cmd == "red":
        return cmd_red(a.file, a.suite, today, a.output, a.prs, a.file_url, a.summary)
    if a.cmd == "listed":
        return cmd_listed(a.file, a.suite, today, a.list, a.label, a.summary)
    return cmd_check(a.file, a.suite, today, a.summary, a.github_output)


if __name__ == "__main__":
    sys.exit(main())
