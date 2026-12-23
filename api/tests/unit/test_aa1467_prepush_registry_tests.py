"""AA-1467 follow-up (S320): the fast pre-push runs the repo-wide tests/** lints when a test file changes.

The fast mode picks unit tests by name and import match, so a NEW test file never ran ``tests/unit/test_s313_*`` (the
digit-substring lint and its shrink-only baseline) and CI went red after the push (#599). ``REGISTRY_TESTS`` in
``scripts/pre-push.sh`` now maps ``api/tests/*.py`` to them. Its ``--self-test`` (decision logic only, no tool run)
covers the selection; nothing else runs it in CI, so this test does.
"""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[3]
SCRIPT = REPO / "scripts" / "pre-push.sh"
BASH = shutil.which("bash")
GIT = shutil.which("git")


@pytest.mark.skipif(BASH is None or GIT is None, reason="needs git and bash")
def test_pre_push_self_test_selects_the_registry_lints_for_a_test_file():
    p = subprocess.run(  # noqa: S603 (the repo's own script, fixed argv)
        [BASH, str(SCRIPT), "--self-test"], cwd=REPO, capture_output=True, text=True, timeout=120
    )
    assert p.returncode == 0, p.stdout + p.stderr
    for name in (
        "select: a new test file -> itself + the test_s313_* lints",
        "select: an integration test file (also deleted) -> the test_s313_* lints",
        "select: a test package marker still selects nothing",
        "select: an app module does not run the test_s313_* lints",
    ):
        assert f"ok   {name}" in p.stdout.splitlines(), name


def test_registry_rule_points_at_existing_lint_tests():
    """The rule's test glob still matches the repo's lints, so a rename cannot silently empty it."""
    text = SCRIPT.read_text()
    assert 'REGISTRY_TESTS=("api/tests/*.py|tests/unit/test_s313_*.py")' in text
    lints = sorted(p.name for p in (REPO / "api" / "tests" / "unit").glob("test_s313_*.py"))
    assert "test_s313_digit_substring_lint.py" in lints
