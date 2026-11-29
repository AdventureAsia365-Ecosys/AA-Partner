"""S298 guard (S297 UI evidence F2; rule: user-visible text never names an issue id): every text of a CRM platform
setting that CIS Platform › Settings shows (the CRM relay) — label, description and the EN / VI guide — is free of
issue ids. ``app/platform_settings/compiled_defaults.json`` is generated from every migration's settings blocks
(``scripts/gen_settings_defaults.py``, kept equal by its parity test), so a new seed that writes an id fails here. Code
comments, tests, PRs and migration headers keep their ids. Same rule as AA-CIS-App
``tests/unit/test_s298_no_issue_ids_in_setting_text.py``."""

from __future__ import annotations

import json
import re
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

COMPILED = Path(__file__).resolve().parents[2] / "app" / "platform_settings" / "compiled_defaults.json"
# An issue id of the team's tracker (AA-123), also glued to a word ("pre-AA-792"). Not "AA-CIS", "AA-Partner".
ISSUE_ID = re.compile(r"(?<![A-Za-z0-9])AA-\d+")


def _definitions() -> list[dict[str, Any]]:
    doc = json.loads(COMPILED.read_text(encoding="utf-8"))["definitions"]
    return doc if isinstance(doc, list) else [dict(v, key=k) for k, v in doc.items()]


def _texts(d: dict[str, Any]) -> Iterator[tuple[str, str]]:
    yield "label", d.get("label") or ""
    yield "description", d.get("description") or ""
    for lang, part in (d.get("guide") or {}).items():
        for name, text in (part or {}).items():
            yield f"guide.{lang}.{name}", text if isinstance(text, str) else json.dumps(text, ensure_ascii=False)


def test_pattern_matches_ids_and_spares_repo_names() -> None:
    assert ISSUE_ID.search("(AA-1126 L3)") and ISSUE_ID.search("the pre-AA-792 rule")
    assert not ISSUE_ID.search("AA-Partner crm_entitlement_pull, AA-CIS-App")


def test_compiled_defaults_hold_definitions() -> None:
    assert len(_definitions()) > 20


@pytest.mark.parametrize("field", ["label", "description", "guide"])
def test_no_issue_id_in_setting_text(field: str) -> None:
    hits = [
        f"{d['key']} {where}"
        for d in _definitions()
        for where, text in _texts(d)
        if where.split(".", 1)[0] == field and ISSUE_ID.search(text)
    ]
    assert not hits, "user-visible setting text names an issue id (move it to a comment): " + ", ".join(hits)
