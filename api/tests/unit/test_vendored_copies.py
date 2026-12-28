"""scripts/check_vendored_copies.py: the drift check of the files vendored from AA-CIS-App (job table template, AA-751;
multi-issuer verifier, AA-680)."""

from __future__ import annotations

import importlib.util
import io
import json
import urllib.error
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "check_vendored_copies.py"
_spec = importlib.util.spec_from_file_location("check_vendored_copies", SCRIPT)
assert _spec and _spec.loader
check = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(check)


def _local(tmp_path: Path) -> Path:
    for name in check.COPIES:
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_bytes(f"-- {name}\nline two\n".encode())
    return tmp_path


def test_the_vendored_files_exist_and_are_listed() -> None:
    assert all((check.API_DIR / name).is_file() for name in check.COPIES)
    assert check.COPIES["app/auth/identity_verifier.py"] == "api/core/identity_verifier.py"


def test_byte_copies_pass(tmp_path: Path) -> None:
    local = _local(tmp_path)
    by_source = {src: (local / name).read_bytes() for name, src in check.COPIES.items()}
    out = io.StringIO()
    assert check.run(local, by_source.get, out) == 0
    assert "3 file(s) checked, 0 failed" in out.getvalue()


def test_a_one_byte_difference_fails_with_its_position(tmp_path: Path) -> None:
    local = _local(tmp_path)
    by_source = {src: (local / name).read_bytes() for name, src in check.COPIES.items()}
    by_source["shared/jobs/job_table_shape.py"] = by_source["shared/jobs/job_table_shape.py"].replace(b"two", b"twO")
    out = io.StringIO()
    assert check.run(local, by_source.get, out) == 1
    assert "differs from AdventureAsia365-Ecosys/AA-CIS-App@main:shared/jobs/job_table_shape.py" in out.getvalue()
    assert "(line 2)" in out.getvalue()


def test_missing_upstream_missing_copy_and_fetch_errors_fail(tmp_path: Path) -> None:
    local = _local(tmp_path)
    (local / "tests/job_template/job_table_shape.py").unlink()

    def fetch(path: str) -> bytes | None:
        raise check.FetchError("HTTP 500")

    assert "missing; copy" in check.check_copy("tests/job_template/job_table_shape.py", local, fetch)
    assert "cannot compare" in check.check_copy("tests/job_template/job_table_template.sql", local, fetch)
    assert "not found on" in check.check_copy("app/auth/identity_verifier.py", local, lambda _p: None)
    assert "prefix" in check.first_difference(b"ab", b"abc")


def test_github_fetch_retries_then_reports(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[str] = []

    def boom(req, timeout: float):
        calls.append(req.full_url)
        raise urllib.error.URLError("offline")

    monkeypatch.setattr(check.urllib.request, "urlopen", boom)
    monkeypatch.delenv("GITHUB_TOKEN", raising=False)
    monkeypatch.delenv("GH_TOKEN", raising=False)
    with pytest.raises(check.FetchError, match="network error"):
        check.github_fetch("shared/jobs/job_table_shape.py", attempts=2, sleep=lambda _s: None)
    assert len(calls) == 2 and calls[0].endswith("/contents/shared/jobs/job_table_shape.py?ref=main")


def _annex_text(data: dict) -> str:
    """A root annex whose public summary gives ``data`` (front matter, a section, the marked block)."""
    return (
        f'---\nid: SEC-04-dpa-annex3\ntitle: "DPA Annex 3: sub-processors ({data["version"]})"\n'
        f"last_reviewed: {data['updated']}\n---\n\n# Annex\n\n## 5. Public summary\n\n"
        f"<!-- public-summary:begin -->\n{data['markdown']}<!-- public-summary:end -->\n"
    )


def _register_text(data: dict) -> str:
    """A root register whose public AI table gives ``data``."""
    head = ["Surface", *check._annex_module().REGISTER_COLUMNS]
    rows = [
        [surface, f["key"], f["title"], f["purpose"], "; ".join(f["providers"]), f["data"], f["check"]]
        for surface, facts in data["surfaces"].items()
        for f in facts
    ]
    table = "\n".join("| " + " | ".join(r) + " |" for r in [head, ["---"] * len(head), *rows])
    return f"# Register\n\n<!-- public-ai-summary:begin -->\n{table}\n<!-- public-ai-summary:end -->\n"


def _root_annex(path: str) -> bytes | None:
    """The root files on master, as the committed JSONs describe them."""
    legal = check.WEB_DIR / "lib" / "legal"
    if path == "docs/architecture/ai-use-register.md":
        return _register_text(json.loads((legal / "aiUse.generated.json").read_text(encoding="utf-8"))).encode()
    assert path == "docs/legal/dpa-annex-3-subprocessors.md"
    data = json.loads((legal / "annex3.generated.json").read_text(encoding="utf-8"))
    return _annex_text(data).encode()


def test_the_ai_features_are_compared_with_the_root_register() -> None:
    """AA-1346: the legal pages' AI features must equal what the script makes of the root AI Use Register on master."""
    out = io.StringIO()
    assert check.check_ai_use(_root_annex, out) == 0 and "ok    web/lib/legal/aiUse.generated.json" in out.getvalue()
    drifted = _root_annex("docs/architecture/ai-use-register.md").replace(b"OpenAI", b"Zz AI")
    assert check.check_ai_use(lambda _p: drifted, out) == 1
    assert "--register <AA-Ecosys>/docs/architecture/ai-use-register.md" in out.getvalue()


def test_the_annex_summary_is_compared_with_the_root_master_file(tmp_path: Path) -> None:
    """AA-970: the agency app's annex 3 JSON must equal what gen_legal_annex.py makes of the root annex on master."""
    data = {"version": "draft v9.1", "updated": "2030-01-02", "markdown": "### How we handle your data\n\nInvented.\n"}
    root = _annex_text(data).encode()
    gen = check._annex_module()
    local = tmp_path / "annex3.generated.json"
    local.write_text(gen.render(gen.extract(root.decode())), encoding="utf-8")
    out = io.StringIO()
    assert (
        check.check_annex(lambda _p: root, out, local) == 0
        and "ok    web/lib/legal/annex3.generated.json" in out.getvalue()
    )
    drifted = root.replace(b"Invented.", b"Invented, then changed.")
    out = io.StringIO()
    assert (
        check.check_annex(lambda _p: drifted, out, local) == 1 and "differs from the public summary" in out.getvalue()
    )
    out = io.StringIO()
    assert check.check_annex(lambda _p: None, out, local) == 1 and "merge the root change first" in out.getvalue()

    def offline(_p: str) -> bytes | None:
        raise check.FetchError("HTTP 500")

    out = io.StringIO()
    assert check.check_annex(offline, out, local) == 1 and "cannot compare" in out.getvalue()
    out = io.StringIO()
    no_markers = root.replace(b"<!-- public-summary:begin -->", b"")
    assert check.check_annex(lambda _p: no_markers, out, local) == 1 and "no usable public summary" in out.getvalue()


def test_the_root_fetch_reads_the_root_repo_on_master(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[str] = []

    def boom(req, timeout: float):
        calls.append(req.full_url)
        raise urllib.error.URLError("offline")

    monkeypatch.setattr(check.urllib.request, "urlopen", boom)
    monkeypatch.delenv("GITHUB_TOKEN", raising=False)
    monkeypatch.delenv("GH_TOKEN", raising=False)
    with pytest.raises(check.FetchError, match="AA-Ecosys:docs/legal"):
        check.github_fetch("docs/legal/x.md", attempts=1, sleep=lambda _s: None, repo="AA-Ecosys", branch="master")
    assert calls == [
        "https://api.github.com/repos/AdventureAsia365-Ecosys/AA-Ecosys/contents/docs/legal/x.md?ref=master"
    ]
    assert check.root_fetch.keywords == {"repo": "AA-Ecosys", "branch": "master"}


def test_web_lib_copies_exist_and_main_checks_every_set(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[object] = []  # the assistant's help text has its own tests (test_aa704_corpus.py)
    monkeypatch.setattr(check, "check_assistant_corpus", lambda fetch, _out: seen.append(fetch) or 0)
    assert all((check.WEB_DIR / name).is_file() for name in check.WEB_COPIES)
    assert check.WEB_COPIES["lib/bffPath.ts"] == "frontend/lib/bffPath.ts"
    by_source = {src: (check.API_DIR / name).read_bytes() for name, src in check.COPIES.items()}
    by_source |= {src: (check.WEB_DIR / name).read_bytes() for name, src in check.WEB_COPIES.items()}
    out = io.StringIO()
    assert check.main(by_source.get, out, _root_annex) == 0
    assert f"{len(check.WEB_COPIES)} file(s) checked, 0 failed" in out.getvalue()
    assert "ok    web/lib/bffPath.ts" in out.getvalue()
    assert "ok    web/lib/legal/annex3.generated.json" in out.getvalue()
    by_source["frontend/lib/bffPath.ts"] = b"drifted"
    out = io.StringIO()
    assert check.main(by_source.get, out, _root_annex) == 1
    assert "FAIL  web/lib/bffPath.ts" in out.getvalue()
    assert seen == [_root_annex, _root_annex]


def test_the_ui_kit_is_left_to_the_kit_lock_checks() -> None:
    """AA-994 S2a (root ADR 0016 decision 5): no kit or brand file is live-compared with CIS main any more; the kit
    core copies are pinned by kit.lock.json and checked by check-kit-copy.mjs + check_kit_provenance.py instead."""
    assert all(name.startswith("lib/") for name in check.WEB_COPIES), check.WEB_COPIES
    assert not any("_kit" in src or "_brand" in src for src in check.WEB_COPIES.values())
    # AA-1036: the separate studio app and its copies are gone.
    assert not hasattr(check, "PORTAL_COPIES") and not (check.API_DIR.parent / "portal").exists()
    for app in (check.WEB_DIR,):
        assert (app / "kit.lock.json").is_file()
        assert (app / "app" / "_kit" / "core" / "MANIFEST.json").is_file()
        assert not (app / "app" / "_brand").exists()
