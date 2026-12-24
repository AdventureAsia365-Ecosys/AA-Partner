"""The one-off read task revision step of Deploy Dev (AA-1440, ``.github/scripts/register-ops-read.sh``) run for real
under bash with a stub ``aws`` first on PATH: the image swap, the skip while the family does not exist, and the refusals
(a task role, two containers, any other describe error)."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[3]
SCRIPT = REPO / ".github" / "scripts" / "register-ops-read.sh"
WORKFLOW = REPO / ".github" / "workflows" / "deploy-dev.yml"

BASH = shutil.which("bash")

pytestmark = pytest.mark.skipif(
    (BASH is None or shutil.which("jq") is None) and not os.environ.get("CI"),
    reason="needs bash and jq (present on CI runners)",
)

# describe answers STUB_DESCRIBE (or fails with STUB_DESCRIBE_ERR); register saves its input JSON and answers an ARN.
AWS_STUB = """#!/usr/bin/env bash
echo "aws $*" >> "$STUB_LOG"
case "$2" in
  describe-task-definition)
    if [ -n "${STUB_DESCRIBE_ERR:-}" ]; then echo "$STUB_DESCRIBE_ERR" >&2; exit 254; fi
    printf '%s\\n' "$STUB_DESCRIBE" ;;
  register-task-definition)
    for a in "$@"; do case "$a" in file://*) cp "${a#file://}" "$STUB_REGISTERED" ;; esac; done
    echo "task-definition/ops-read-test:8" ;;
esac
"""

BASE = {
    "taskDefinitionArn": "task-definition/ops-read-test:7",
    "revision": 7,
    "status": "ACTIVE",
    "family": "ops-read-test",
    "executionRoleArn": "role/example-execution",
    "containerDefinitions": [{"name": "ops-read", "image": "example.invalid/crm:bootstrap", "secrets": []}],
    "registeredAt": "2026-12-24T00:00:00Z",
}


def _run(
    tmp_path: Path, *, describe: dict | None = None, describe_err: str = ""
) -> tuple[subprocess.CompletedProcess, Path]:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    stub = bin_dir / "aws"
    stub.write_text(AWS_STUB)
    stub.chmod(0o755)
    registered = tmp_path / "registered.json"
    env = {
        "PATH": f"{bin_dir}:{os.environ['PATH']}",
        "STUB_LOG": str(tmp_path / "log"),
        "STUB_REGISTERED": str(registered),
        "STUB_DESCRIBE": json.dumps(describe or {}),
        "STUB_DESCRIBE_ERR": describe_err,
        "OPS_READ_FAMILY": "ops-read-test",
        "DEPLOY_IMAGE": "example.invalid/crm:abc123",
    }
    proc = subprocess.run(  # noqa: S603
        [BASH, str(SCRIPT)], env=env, capture_output=True, text=True, timeout=30
    )
    return proc, registered


def test_registers_a_copy_with_only_the_image_swapped(tmp_path: Path) -> None:
    proc, registered = _run(tmp_path, describe=BASE)
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert "registered one-off read revision: ops-read-test:8" in proc.stdout
    assert "task-definition/" not in proc.stdout  # family:revision only in public logs
    new = json.loads(registered.read_text())
    assert new["containerDefinitions"][0]["image"] == "example.invalid/crm:abc123"
    assert new["executionRoleArn"] == BASE["executionRoleArn"]
    for gone in ("taskDefinitionArn", "revision", "status", "registeredAt"):
        assert gone not in new


def test_missing_family_is_a_notice_not_a_failure(tmp_path: Path) -> None:
    proc, registered = _run(
        tmp_path,
        describe_err="An error occurred (ClientException) when calling the DescribeTaskDefinition operation: "
        "Unable to describe task definition.",
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert "::notice::" in proc.stdout
    assert not registered.exists()


def test_other_describe_errors_fail_the_deploy(tmp_path: Path) -> None:
    proc, registered = _run(tmp_path, describe_err="An error occurred (AccessDeniedException) when calling it")
    assert proc.returncode == 1
    assert "::error::" in proc.stdout
    assert not registered.exists()


def test_a_task_role_is_refused(tmp_path: Path) -> None:
    proc, registered = _run(tmp_path, describe={**BASE, "taskRoleArn": "role/example-task"})
    assert proc.returncode == 1
    assert "task role" in proc.stdout
    assert not registered.exists()


def test_two_containers_are_refused(tmp_path: Path) -> None:
    two = {**BASE, "containerDefinitions": BASE["containerDefinitions"] * 2}
    proc, registered = _run(tmp_path, describe=two)
    assert proc.returncode == 1
    assert not registered.exists()


def test_the_deploy_runs_it_after_the_api_revision_and_before_the_wait() -> None:
    text = WORKFLOW.read_text(encoding="utf-8")
    api = text.index("- name: Register task definition and update service")
    step = text.index("- name: Register the one-off read task revision")
    stable = text.index("- name: Wait for the service to be stable")
    assert api < step < stable  # the deploy job still ends with the wait (test_post_deploy_verify)
    assert "run: bash .github/scripts/register-ops-read.sh" in text[step:]
