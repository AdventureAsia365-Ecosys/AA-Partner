"""A test must not check that a number is absent with a plain substring (lessons S275 and S277, tech lead S313).

``assert "900" not in body`` goes red at random when the body also holds a random id: a hex hash such as
``...9660900c09`` contains "900" (Partner #258), and a ``request_id`` inside ``repr(event)`` contained "388" (#279).
Use a word-boundary match, ``assert not re.search(r"\\b900(?:\\.00)?\\b", body)``, or compare the field itself.

The rule: in ``tests/**/*.py`` a comparison ``"<number>" not in X`` whose left side is a str literal made only of
digits (optionally with one decimal point) and holding at least :data:`MIN_DIGITS` digits fails. The hits that were
there on 15/12/2026 sit in ``snapshots/s313_digit_substring_baseline.json`` (``"<path>::<literal>": count``), a list
that may only shrink: a count above the baseline fails, and an entry whose hits are gone must leave the file.
Regenerate it (only to remove entries) with ``python -m tests.unit.test_s313_digit_substring_lint``.
"""

from __future__ import annotations

import ast
import json
import re
import sys
from collections import Counter
from pathlib import Path

API = Path(__file__).resolve().parents[2]
TESTS = API / "tests"
BASELINE = Path(__file__).resolve().parent / "snapshots" / "s313_digit_substring_baseline.json"
NUMBER = re.compile(r"^\d+(?:\.\d+)?$")
MIN_DIGITS = 3
HINT = 'use re.search(r"\\b<number>\\b", text) or compare the field, never "<number>" not in text'


def hits_in_source(source: str) -> list[tuple[int, str]]:
    """``(line, literal)`` of every ``"<number>" not in X`` comparison in one file."""
    found: list[tuple[int, str]] = []
    for node in ast.walk(ast.parse(source)):
        if not isinstance(node, ast.Compare):
            continue
        left = node.left
        for op, _right in zip(node.ops, node.comparators, strict=True):
            if (
                isinstance(op, ast.NotIn)
                and isinstance(left, ast.Constant)
                and isinstance(left.value, str)
                and NUMBER.match(left.value)
                and sum(ch.isdigit() for ch in left.value) >= MIN_DIGITS
            ):
                found.append((node.lineno, left.value))
            left = _right
    return found


def current_counts() -> Counter[str]:
    counts: Counter[str] = Counter()
    for path in sorted(TESTS.rglob("*.py")):
        rel = path.relative_to(API).as_posix()
        for _line, literal in hits_in_source(path.read_text(encoding="utf-8")):
            counts[f"{rel}::{literal}"] += 1
    return counts


def _baseline() -> dict[str, int]:
    return json.loads(BASELINE.read_text(encoding="utf-8"))


def test_refuses_a_plain_number_substring_check() -> None:
    assert hits_in_source('assert "900" not in body\n') == [(1, "900")]
    assert hits_in_source('assert "388" not in repr(event)\n') == [(1, "388")]
    assert hits_in_source('assert "40.00" not in r.text\n') == [(1, "40.00")]
    assert hits_in_source('assert "ok" == x and "1250" not in text\n') == [(1, "1250")]


def test_passes_a_word_boundary_match_or_a_field_comparison() -> None:
    assert hits_in_source('assert not re.search(r"\\b900(?:\\.00)?\\b", body)\n') == []
    assert hits_in_source('assert body["amount"] != "900.00"\n') == []
    assert hits_in_source('assert "net_cost" not in first\n') == []
    assert hits_in_source('assert "42" not in body\n') == []  # two digits: too short to be a price
    assert hits_in_source('assert b"0000" not in gids\n') == []  # bytes, not a rendered body
    assert hits_in_source('assert "900" in body\n') == []


def test_no_new_number_substring_check() -> None:
    baseline = _baseline()
    over = {key: n for key, n in current_counts().items() if n > baseline.get(key, 0)}
    assert not over, f"number-absence checks by substring ({HINT}): {over}"


def test_baseline_only_shrinks() -> None:
    counts = current_counts()
    stale = sorted(key for key, n in _baseline().items() if counts.get(key, 0) < n)
    assert not stale, f"fixed hits still in {BASELINE.name}; lower or remove them (python -m {__spec__.name}): {stale}"


if __name__ == "__main__":
    BASELINE.write_text(json.dumps(dict(sorted(current_counts().items())), indent=2) + "\n", encoding="utf-8")
    sys.stdout.write(f"wrote {BASELINE}\n")
