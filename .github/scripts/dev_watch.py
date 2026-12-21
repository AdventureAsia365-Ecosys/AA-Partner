#!/usr/bin/env python3
"""Dev availability seen from the E2E Dev workflow while the suite runs (AA-1470).

The CRM web on Dev runs one ECS task. When ECS replaces it outside a deploy (21/12/2026 03:14 UTC: a new task with no
deployment, the old one gone), the host answers 5xx for about a minute: E2E Dev run 50719540437 then went red on the
spec that was running (the API's /me answered 503) and on the next one (the managed-login page never came, so the
e-mail field timed out after 30 s), while every later spec passed. Runs of 10/12, 11/12 and 15/12 show the same shape
(one spec failing mid-way, the next one or three failing at the sign-in 31 s apart, the rest green). `dev_deploys.py`
explains a red by a deploy that overlapped the tests; a task replaced outside a deploy is not a deploy, so those runs
stayed red with nothing for the spec to fix.

The Run step starts `watch` in the background before the tests: it asks each --url every --interval seconds and writes
one line per answer that is a 5xx or no answer at all (timeout, refused, DNS), nothing for a good answer. After a red
result, `outage` tells whether the log holds any such line: when it does, the workflow writes the window to the run
summary with a warning, waits with `wait-healthy` until every URL answers again, and runs the failed tests once more
(`npx playwright test --last-failed`); that second result is the run's result, as after an overlapping deploy. A red
with no unavailability seen stays red at once (no blind retry). The replaced task itself is a product problem: the
run summary says so, and the owner finds the stop reason (Dev ECS events and stopped-task reason).

  watch         Probe until stopped (SIGTERM from the step); one log line per bad answer: "<UTC time> <url> <status>".
  outage        Exit 0 and print the window per URL (first, last, count) when the log holds a bad answer; exit 1 when
                it holds none or does not exist.
  wait-healthy  Probe every URL up to --attempts times, --interval seconds apart, until one round is all good. Exit 0
                either way (a warning when the wait ran out: the second try then shows the real state).

Stdlib only. Run: python3 .github/scripts/dev_watch.py watch --url https://<host>/healthz --log dev-watch.log
Tests: python3 -B -m unittest discover -s .github/scripts -p 'test_dev_watch.py'
"""

from __future__ import annotations

import argparse
import sys
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Sequence
from datetime import UTC, datetime
from pathlib import Path

# Probe pacing of a CI helper (no settings registry in CI, as quarantine.py's bound); the workflow passes its own.
DEFAULT_INTERVAL_S = 5.0  # technical-constant: CI probe pacing, passed by the workflow (AA-1470)
DEFAULT_TIMEOUT_S = 5.0  # technical-constant: CI probe timeout, passed by the workflow (AA-1470)

Probe = Callable[[str, float], str | None]


def probe(url: str, timeout: float) -> str | None:
    """None when the URL answered below 500 (any page, a 404 or a 401 included: the host is up); else the status code
    or the error, as text."""
    req = urllib.request.Request(url, headers={"User-Agent": "e2e-dev-watch", "Cache-Control": "no-store"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status = resp.status
    except urllib.error.HTTPError as exc:
        status = exc.code
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        reason = getattr(exc, "reason", exc)
        return f"no-answer:{type(reason).__name__}"
    return str(status) if status >= 500 else None


def now_text() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def watch_round(urls: Sequence[str], timeout: float, check: Probe, stamp: Callable[[], str]) -> list[str]:
    """One round over the URLs: a log line per bad answer."""
    lines = []
    for url in urls:
        bad = check(url, timeout)
        if bad is not None:
            lines.append(f"{stamp()} {url} {bad}")
    return lines


def cmd_watch(
    urls: Sequence[str],
    log: Path,
    interval: float,
    timeout: float,
    check: Probe = probe,
    sleep: Callable[[float], None] = time.sleep,
    rounds: int | None = None,
) -> int:
    """Probe until stopped (or `rounds` rounds, for tests); each bad answer is appended and flushed at once, so a
    SIGTERM loses nothing."""
    done = 0
    while rounds is None or done < rounds:
        lines = watch_round(urls, timeout, check, now_text)
        if lines:
            with log.open("a", encoding="utf-8") as fh:
                fh.write("".join(f"{line}\n" for line in lines))
        done += 1
        sleep(interval)
    return 0


def windows(text: str) -> dict[str, tuple[str, str, int]]:
    """url -> (first bad time, last bad time, count) from a watch log; malformed lines are skipped."""
    out: dict[str, tuple[str, str, int]] = {}
    for line in text.splitlines():
        parts = line.split()
        if len(parts) < 3:
            continue
        when, url = parts[0], parts[1]
        first, _, count = out.get(url, (when, when, 0))
        out[url] = (first, when, count + 1)
    return out


def cmd_outage(log: Path) -> int:
    text = log.read_text(encoding="utf-8") if log.is_file() else ""
    found = windows(text)
    for url, (first, last, count) in found.items():
        print(f"{url}: {count} bad answer(s) between {first} and {last}")
    return 0 if found else 1


def cmd_wait_healthy(
    urls: Sequence[str],
    attempts: int,
    interval: float,
    timeout: float,
    check: Probe = probe,
    sleep: Callable[[float], None] = time.sleep,
) -> int:
    for attempt in range(1, attempts + 1):
        bad = watch_round(urls, timeout, check, now_text)
        if not bad:
            print(f"Dev answers again (round {attempt})")
            return 0
        print(f"round {attempt}/{attempts}: " + "; ".join(bad))
        if attempt < attempts:
            sleep(interval)
    print(f"::warning::Dev still answers badly after {attempts} rounds; the second try shows the real state")
    return 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    w = sub.add_parser("watch")
    w.add_argument("--url", action="append", required=True)
    w.add_argument("--log", type=Path, required=True)
    w.add_argument("--interval", type=float, default=DEFAULT_INTERVAL_S)
    w.add_argument("--timeout", type=float, default=DEFAULT_TIMEOUT_S)
    o = sub.add_parser("outage")
    o.add_argument("--log", type=Path, required=True)
    h = sub.add_parser("wait-healthy")
    h.add_argument("--url", action="append", required=True)
    h.add_argument("--attempts", type=int, required=True)
    h.add_argument("--interval", type=float, default=DEFAULT_INTERVAL_S)
    h.add_argument("--timeout", type=float, default=DEFAULT_TIMEOUT_S)
    a = p.parse_args(argv)
    for url in getattr(a, "url", None) or []:
        if not url.startswith("https://"):
            p.error(f"--url must be https, got {url!r}")
    if a.cmd == "watch":
        return cmd_watch(a.url, a.log, a.interval, a.timeout)
    if a.cmd == "outage":
        return cmd_outage(a.log)
    return cmd_wait_healthy(a.url, a.attempts, a.interval, a.timeout)


if __name__ == "__main__":
    sys.exit(main())
