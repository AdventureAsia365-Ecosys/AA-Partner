#!/usr/bin/env python3
"""AA-1273: one GitHub issue per workflow while its run on main is red (the root hygiene_issues.py pattern).

A red Visual or E2E run on main used to leave no trace but the run list (Visual) or opened a new issue each time the
suite went red again on the same day (E2E). This keeps exactly one issue per workflow, found by its label and its
exact title:

  red    (failure, timed_out)    open the issue, or comment on the open one with the run link. At most one comment a
                                 day: a later red run of the same UTC day is added to that day's comment (edited), so
                                 a nightly run plus three deploys make one comment, not four. An issue closed earlier
                                 the same day is reopened instead of opening a second one.
  green  (success)               close the open issue with a comment naming the green run.
  other  (cancelled, skipped, empty)   leave everything as it is (no result is no evidence either way).

Two open issues with the title (a race) keep the oldest; the others are closed as duplicates. Only a day comment
written by the bot (`github-actions[bot]`) counts: a comment by anyone else that carries the day mark is ignored.

    python3 .github/scripts/red_main_issue.py sync --title "Visual (agency host) is red on main" --label visual-red \
        --result failure --run-url URL --sha SHA [--why "workflow_run after Deploy Web Dev"] [--hint TEXT] [--apply]
    python3 .github/scripts/red_main_issue.py sync --title ... --label ... --from-run RUN_ID   # dry run, a past run

Without --apply it prints the plan and writes nothing (the dry run of the live demonstration: `--from-run` reads the
result, commit and link of any past run with `gh run view`). The plan is Markdown (the workflow appends it to the
run summary). Needs GH_TOKEN (issues: write for --apply; actions: read for --from-run) and GH_REPO, as the gh CLI.
Exit 0 planned / applied, 1 a write failed, 2 a read failed or bad input. Stdlib only.
Tests: python3 -B -m unittest discover -s .github/scripts -p 'test_red_main_issue.py'
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime

RED = ("failure", "timed_out", "startup_failure")
GREEN = ("success",)
DAY_MARK = "<!-- red-main-day:{day} -->"
# The only author whose day comment is reused: the workflows run with `github.token`. The repos are public, so anyone
# can post a comment carrying the day mark first; such a comment is ignored (never edited, never trusted).
BOT_LOGIN = "github-actions[bot]"
FOOTER = (
    "_Kept by `.github/scripts/red_main_issue.py`: one issue per workflow, at most one comment a day (later red runs "
    "of the day are added to it), closed by the next green run on main._"
)

Runner = Callable[[list[str]], str]


def _gh(args: list[str]) -> str:
    return subprocess.run(["gh", *args], check=True, capture_output=True, text=True).stdout


@dataclass
class Run:
    result: str
    url: str
    sha: str
    why: str = ""


@dataclass
class Action:
    kind: str  # create | comment | edit-comment | reopen | close | duplicate | none
    number: int | None = None
    comment_id: int | None = None
    body: str = ""
    why: str = ""


@dataclass
class Plan:
    actions: list[Action] = field(default_factory=list)


def _day(ts: str | None) -> date | None:
    if not ts:
        return None
    return datetime.fromisoformat(ts.replace("Z", "+00:00")).astimezone(UTC).date()


def run_line(run: Run) -> str:
    why = f" ({run.why})" if run.why else ""
    return f"- **{run.result}**{why}, main `{run.sha[:8]}`: {run.url}"


def issue_body(title: str, run: Run, hint: str) -> str:
    parts = [f"{title}: the latest run on main ended **{run.result}**.", "", run_line(run), ""]
    if hint:
        parts += [hint, ""]
    return "\n".join([*parts, FOOTER])


def plan(
    title: str, run: Run, issues: list[dict], comments: Callable[[int], list[dict]], today: date, hint: str = ""
) -> Plan:
    """What to write, from the issues with the label (open and closed) and, for the open one, its comments."""
    mine = sorted((i for i in issues if i.get("title") == title), key=lambda i: i["number"])
    open_ = [i for i in mine if str(i.get("state", "")).upper() == "OPEN"]
    p = Plan()
    keep = open_[0] if open_ else None
    for dup in open_[1:]:
        p.actions.append(
            Action(
                "duplicate",
                dup["number"],
                body=f"Duplicate of #{keep['number']}.",
                why="two open issues with one title",
            )
        )
    if run.result in GREEN:
        if keep:
            p.actions.append(
                Action(
                    "close", keep["number"], body=f"Green again: {run_line(run)[2:]}", why="the run on main is green"
                )
            )
        else:
            p.actions.append(Action("none", why="green, no open issue"))
        return p
    if run.result not in RED:
        p.actions.append(Action("none", why=f"result {run.result or '(none)'}: no evidence, nothing changes"))
        return p
    mark = DAY_MARK.format(day=today.isoformat())
    if keep:
        for c in comments(keep["number"]):
            if c.get("login") != BOT_LOGIN:
                continue  # public repo: an outsider can post the mark; only the bot's own comment is reused
            if mark in (c.get("body") or ""):
                if run.url in c["body"]:
                    p.actions.append(Action("none", keep["number"], why="this run is already in today's comment"))
                else:
                    p.actions.append(
                        Action(
                            "edit-comment",
                            keep["number"],
                            comment_id=c["id"],
                            body=c["body"].rstrip() + "\n" + run_line(run),
                            why="another red run today: added to today's comment",
                        )
                    )
                return p
        p.actions.append(
            Action(
                "comment",
                keep["number"],
                body=f"{mark}\nRed on {today.isoformat()}:\n{run_line(run)}",
                why="first red run today",
            )
        )
        return p
    closed_today = [i for i in mine if str(i.get("state", "")).upper() == "CLOSED" and _day(i.get("closedAt")) == today]
    if closed_today:
        n = closed_today[-1]["number"]
        p.actions.append(
            Action(
                "reopen",
                n,
                body=f"{mark}\nRed again on {today.isoformat()}:\n{run_line(run)}",
                why="closed earlier today: reopened, not a second issue",
            )
        )
        return p
    p.actions.append(Action("create", body=f"{issue_body(title, run, hint)}\n\n{mark}", why="red, no issue"))
    return p


def render(title: str, label: str, run: Run, p: Plan, applied: bool) -> str:
    head = "applied" if applied else "dry run (nothing written)"
    lines = [f"### {title}: issue plan ({head})", "", f"Label `{label}`. {run_line(run)[2:]}", ""]
    for a in p.actions:
        target = f" #{a.number}" if a.number else ""
        lines.append(f"- **{a.kind}**{target}: {a.why}")
    return "\n".join(lines) + "\n"


def read_issues(label: str, run: Runner) -> list[dict]:
    out = run(
        [
            "issue",
            "list",
            "--label",
            label,
            "--state",
            "all",
            "--limit",
            "100",
            "--json",
            "number,title,state,closedAt,createdAt",
        ]
    )
    return json.loads(out or "[]")


def read_comments(repo: str, run: Runner) -> Callable[[int], list[dict]]:
    def get(number: int) -> list[dict]:
        jq = ".[] | {id, body, login: .user.login} | @json"
        out = run(["api", "--paginate", f"repos/{repo}/issues/{number}/comments", "--jq", jq])
        return [json.loads(line) for line in (out or "").splitlines() if line.strip()]

    return get


def read_run(run_id: str, run: Runner) -> Run:
    d = json.loads(run(["run", "view", run_id, "--json", "conclusion,headSha,url,event,headBranch,workflowName"]))
    why = f"{d.get('workflowName', '?')} {d.get('event', '?')} on {d.get('headBranch', '?')} (--from-run)"
    return Run(d.get("conclusion") or "", d.get("url") or "", d.get("headSha") or "", why)


def apply(title: str, label: str, label_description: str, repo: str, p: Plan, run: Runner) -> list[str]:
    errors = []
    for a in p.actions:
        try:
            if a.kind == "create":
                run(["label", "create", label, "--color", "B60205", "--force", "--description", label_description])
                run(["issue", "create", "--title", title, "--label", label, "--body", a.body])
            elif a.kind == "comment":
                run(["issue", "comment", str(a.number), "--body", a.body])
            elif a.kind == "edit-comment":
                run(["api", "-X", "PATCH", f"repos/{repo}/issues/comments/{a.comment_id}", "-f", f"body={a.body}"])
            elif a.kind == "reopen":
                run(["issue", "reopen", str(a.number), "--comment", a.body])
            elif a.kind in ("close", "duplicate"):
                extra = ["--reason", "not planned"] if a.kind == "duplicate" else []
                run(["issue", "close", str(a.number), "--comment", a.body, *extra])
        except subprocess.CalledProcessError as exc:
            errors.append(f"{a.kind} {a.number or ''}: {(exc.stderr or exc).__str__().strip()[:300]}")
    return errors


def cmd_sync(a: argparse.Namespace, run: Runner = _gh, out=sys.stdout) -> int:
    repo = a.repo or os.environ.get("GH_REPO", "")
    if a.apply and a.from_run:
        print("--from-run is a dry run only (a past run never writes)", file=sys.stderr)
        return 2
    try:
        r = read_run(a.from_run, run) if a.from_run else Run(a.result or "", a.run_url or "", a.sha or "", a.why)
        if r.result in RED and not r.url:
            print("a red result needs --run-url", file=sys.stderr)
            return 2
        today = date.fromisoformat(a.today) if a.today else datetime.now(UTC).date()
        p = plan(a.title, r, read_issues(a.label, run), read_comments(repo, run), today, a.hint)
    except (subprocess.CalledProcessError, ValueError, KeyError) as exc:
        print(f"::error::could not read the run or the issues: {exc}", file=out)
        return 2
    errors = apply(a.title, a.label, a.label_description, repo, p, run) if a.apply else []
    text = render(a.title, a.label, r, p, a.apply)
    print(text, file=out)
    if a.summary:
        with open(a.summary, "a", encoding="utf-8") as fh:
            fh.write(text)
    for e in errors:
        print(f"::error::{e}", file=out)
    if a.apply and r.result in RED:
        print(f"::warning::{a.title}: {r.result} (label {a.label})", file=out)
    return 1 if errors else 0


def parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("sync")
    s.add_argument("--title", required=True, help="the issue title (its identity: keep it fixed)")
    s.add_argument("--label", required=True)
    s.add_argument("--label-description", default="A workflow run on main is red (red_main_issue.py)")
    s.add_argument("--result", default="", help="the job or run conclusion: success | failure | cancelled | ...")
    s.add_argument("--run-url", default="")
    s.add_argument("--sha", default="")
    s.add_argument("--why", default="", help="what started the run (event, triggering workflow)")
    s.add_argument("--hint", default="", help="triage text for a new issue")
    s.add_argument("--from-run", default="", help="read result, commit and link of this past run id (dry run)")
    s.add_argument("--repo", default="", help="owner/name; default GH_REPO")
    s.add_argument("--today", help="YYYY-MM-DD (tests); default today in UTC")
    s.add_argument("--summary", default="", help="file to append the plan to (the run summary)")
    s.add_argument("--apply", action="store_true", help="write; without it the plan is only printed")
    return p


def main(argv: list[str] | None = None) -> int:
    return cmd_sync(parser().parse_args(argv))


if __name__ == "__main__":
    sys.exit(main())
