"""CONTEXT.md stays a short core page and indexes every detail page under docs/context/ (AA-1353).

Every lane of the agent workflow reads CONTEXT.md before it designs anything, so the file is capped and the detail
lives in docs/context/*.md. Repo-specific test (not one of the vendored lint files listed in README.md); the same file
sits in AA-Booking, AA-Partner and AA-TripPlanner-Web.
"""

from __future__ import annotations

import re
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
CORE = REPO_ROOT / "CONTEXT.md"
DETAIL_DIR = REPO_ROOT / "docs" / "context"
# The cap of the core page (AA-1353 Done-when: at most 300 lines). Move a section to a detail page instead of raising it.
CORE_MAX_LINES = 300
DETAIL_LINK = re.compile(r"\]\((docs/context/[^)#\s]+\.md)(?:#[^)\s]*)?\)")
BACK_LINK = "](../../CONTEXT.md)"


class ContextPagesTest(unittest.TestCase):
    def setUp(self) -> None:
        if not CORE.is_file():
            self.skipTest("no CONTEXT.md in this repo")
        self.core = CORE.read_text(encoding="utf-8")
        self.pages = sorted(DETAIL_DIR.glob("*.md")) if DETAIL_DIR.is_dir() else []

    def test_core_is_short(self) -> None:
        lines = self.core.count("\n")
        self.assertLessEqual(
            lines, CORE_MAX_LINES, f"CONTEXT.md has {lines} lines; move a section to a page under docs/context/"
        )

    def test_every_detail_page_is_indexed(self) -> None:
        linked = set(DETAIL_LINK.findall(self.core))
        for page in self.pages:
            rel = page.relative_to(REPO_ROOT).as_posix()
            self.assertIn(rel, linked, f"{rel} is not linked from CONTEXT.md (add a row to 'Detail pages')")

    def test_every_index_link_exists(self) -> None:
        for rel in sorted(set(DETAIL_LINK.findall(self.core))):
            self.assertTrue((REPO_ROOT / rel).is_file(), f"CONTEXT.md links {rel}, which does not exist")

    def test_every_detail_page_links_back(self) -> None:
        for page in self.pages:
            head = "\n".join(page.read_text(encoding="utf-8").split("\n")[:6])
            self.assertIn(BACK_LINK, head, f"{page.name}: the note under the title must link back to CONTEXT.md")


if __name__ == "__main__":
    unittest.main()
