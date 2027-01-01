"""AA-1470 part 2: the E2E Dev identity table (e2e/helpers/identity.ts) fits the specs and their run order. Files only."""

from __future__ import annotations

import re
import unittest
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SPECS = ROOT / "e2e" / "tests"
HELPER = ROOT / "e2e" / "helpers" / "identity.ts"
CONFIG = ROOT / "e2e" / "playwright.config.ts"
WORKFLOW = ROOT / ".github" / "workflows" / "e2e-dev.yml"

ROW = re.compile(r'^  "([a-z0-9-]+)": \{ as: \[([^\]]+)\]((?:, (?:long|onRequest): true)*) \},', re.M)
# How a spec names a member: the helper, the variable of its address, or the invite run's own helper.
BY_VARIABLE = {"": "owner", "AGENT": "agent", "ASSISTANT": "assistant", "STUDIOOWNER": "studio-owner"}


@dataclass(frozen=True)
class Row:
    spec: str
    identities: tuple[str, ...]
    long: bool
    on_request: bool


def table(text: str) -> list[Row]:
    body = text.split("export const SPEC_IDENTITIES", 1)[1].split("\n};", 1)[0]
    rows = [
        Row(m[1], tuple(re.findall(r'"([a-z-]+)"', m[2])), "long: true" in m[3], "onRequest: true" in m[3])
        for m in ROW.finditer(body)
    ]
    entries = [line for line in body.splitlines()[1:] if line.strip()]
    if len(rows) != len(entries):
        raise AssertionError("every entry of SPEC_IDENTITIES is one line: \"name\": { as: [...], long: true },")
    return rows


def used(spec_text: str) -> set[str]:
    """The members a spec can sign in as, read from its code (comment lines left out)."""
    code = "\n".join(line for line in spec_text.splitlines() if not line.lstrip().startswith(("//", "*", "/*")))
    found = set(re.findall(r'crmUser\("([a-z-]+)"\)', code))
    found |= {BY_VARIABLE.get(name, name) for name in re.findall(r'env\("E2ECRM([A-Z]*)EMAIL"\)', code)}
    if "INVITE_OWNER" in code:
        found.add("invite-owner")
    return found


def clashes(rows: list[Row]) -> list[str]:
    """Places in the run order where one member does two long walks in a row, or starts right after their long walk."""
    order = sorted((r for r in rows if not r.on_request), key=lambda r: r.spec)
    out = []
    for before, after in zip(order, order[1:], strict=False):
        member = before.identities[0]
        if before.long and after.identities[0] == member:
            out.append(f"{after.spec} starts as {member} right after the long walk {before.spec}")
    return out


class TestE2eIdentities(unittest.TestCase):
    def setUp(self) -> None:
        self.rows = table(HELPER.read_text(encoding="utf-8"))

    def test_every_spec_is_in_the_table_once(self) -> None:
        files = sorted(p.name.removesuffix(".spec.ts") for p in SPECS.rglob("*.spec.ts"))
        self.assertEqual(sorted(r.spec for r in self.rows), files)

    def test_each_spec_signs_in_as_the_table_says(self) -> None:
        for row in self.rows:
            with self.subTest(row.spec):
                text = (SPECS / f"{row.spec}.spec.ts").read_text(encoding="utf-8")
                self.assertEqual(used(text), set(row.identities))

    def test_no_spec_starts_as_the_member_of_the_long_walk_before_it(self) -> None:
        self.assertEqual(clashes(self.rows), [], "rename a spec so that another member's spec sits between them")

    def test_the_run_order_is_the_file_order(self) -> None:
        config = CONFIG.read_text(encoding="utf-8")
        self.assertIn("workers: 1,", config)
        self.assertNotIn("projects:", config)
        self.assertNotIn("fullyParallel", config)

    def test_the_run_step_hands_over_each_shared_member(self) -> None:
        suite = WORKFLOW.read_text(encoding="utf-8").split("\n  ux-measure:\n")[0]
        for prefix in ("E2ECRM", "E2ECRMAGENT", "E2ECRMASSISTANT"):
            self.assertIn(f"{prefix}EMAIL: ${{{{ vars.{prefix}EMAIL }}}}", suite)
            for name in (f"{prefix}PASSWORD", f"{prefix}TOTP"):
                self.assertIn(f"{name}: ${{{{ secrets.{name} }}}}", suite)


class TestTheCheckItself(unittest.TestCase):
    def test_clashes(self) -> None:
        def row(spec: str, *who: str, long: bool = False, on_request: bool = False) -> Row:
            return Row(spec, who, long, on_request)

        walk, short = row("b-walk", "owner", long=True), row("c-page", "owner")
        self.assertEqual(clashes([short, walk]), ["c-page starts as owner right after the long walk b-walk"])
        self.assertEqual(len(clashes([walk, row("c-walk", "owner", long=True)])), 1)
        self.assertEqual(clashes([walk, row("c-walk", "agent", "owner", long=True)]), [])
        self.assertEqual(clashes([row("a-page", "owner"), walk]), [])
        # A spec that is skipped in a normal run does not keep two walks apart.
        self.assertEqual(len(clashes([walk, row("bb-once", "agent", on_request=True), short])), 1)

    def test_used_reads_code_not_comments(self) -> None:
        text = '// crmUser("owner")\nconst A = crmUser("agent");\nconst B = { email: env("E2ECRMASSISTANTEMAIL") };\n'
        self.assertEqual(used(text), {"agent", "assistant"})
        self.assertEqual(used('const E = env("E2ECRMNEWEMAIL");'), {"NEW"})

    def test_a_row_the_check_cannot_read_is_refused(self) -> None:
        with self.assertRaises(AssertionError):
            table('export const SPEC_IDENTITIES = {\n  "a": {\n    as: ["owner"] },\n};\n')


if __name__ == "__main__":
    unittest.main()
