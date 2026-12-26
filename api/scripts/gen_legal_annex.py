#!/usr/bin/env python3
"""Copy the public blocks of two root documents into the legal pages: DPA Annex 3 and the AI Use Register.

**DPA Annex 3** (AA-970, design v3 card CRM-37b).

The agency app's public pages "How we handle your data" (``/legal/data``) and "Sub-processors"
(``/legal/subprocessors``) are rendered from AA-Ecosys ``docs/legal/dpa-annex-3-subprocessors.md``, section 5: the
block between ``<!-- public-summary:begin -->`` and ``<!-- public-summary:end -->``. This script writes that block, with
the annex version (the ``(draft vX.Y)`` of its title) and its ``last_reviewed`` date, to
``web/lib/legal/annex3.generated.json``; the web parses the Markdown block (``web/lib/legal/annexMarkdown.ts``). The
annex is the one source: never edit the JSON by hand.

    python3 scripts/gen_legal_annex.py ../../../docs/legal/dpa-annex-3-subprocessors.md   # rewrite (from api/)
    python3 scripts/gen_legal_annex.py --check <annex>                                     # exit 1 on drift

**AI Use Register** (AA-1346). The "AI" section of every legal page shows the AI features from AA-Ecosys
``docs/architecture/ai-use-register.md``: the table between ``<!-- public-ai-summary:begin -->`` and
``<!-- public-ai-summary:end -->``, without its "Stages" column (that one is for the root's own guard). The rows of the
surfaces an app needs go to its committed JSON: ``studio`` and ``crm`` to ``web/lib/legal/aiUse.generated.json`` here,
``tripplanner`` in AA-TripPlanner-Web, which keeps a byte copy of this script (``.github/scripts/``).

    python3 scripts/gen_legal_annex.py --register <register>                               # rewrite (from api/)
    python3 scripts/gen_legal_annex.py --register <register> --check
    python3 .github/scripts/gen_legal_annex.py --register <register> --surfaces tripplanner --out <file>   # TripPlanner

The CI job "Vendored CIS copies" (``scripts/check_vendored_copies.py``) reads both documents on AA-Ecosys ``master`` and
fails when a JSON differs from what this script would write. Standard library only.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

API = Path(__file__).resolve().parents[1]
OUT = API.parent / "web" / "lib" / "legal" / "annex3.generated.json"
SOURCE = {
    "repo": "AdventureAsia365-Ecosys/AA-Ecosys",
    "branch": "master",
    "path": "docs/legal/dpa-annex-3-subprocessors.md",
}
BEGIN = "<!-- public-summary:begin -->"
END = "<!-- public-summary:end -->"
TITLE_RE = re.compile(r'^title:\s*"[^"]*\((draft v\d+\.\d+)\)"\s*$', re.M)
REVIEWED_RE = re.compile(r"^last_reviewed:\s*(\d{4}-\d{2}-\d{2})\s*$", re.M)
# The public block must never carry an AWS account number, an ARN or an internal ticket id (it is shown to anyone).
FORBIDDEN = (
    (re.compile(r"\b\d{12}\b"), "a 12-digit number (an AWS account id?)"),
    (re.compile(r"\barn:aws"), "an ARN"),
    (re.compile(r"\bAA-\d+\b"), "an internal issue id"),
    (re.compile(r"\bacc[1-4]\b", re.I), "an internal account label"),
)

REGISTER_SOURCE = {**SOURCE, "path": "docs/architecture/ai-use-register.md"}
REGISTER_OUT = API.parent / "web" / "lib" / "legal" / "aiUse.generated.json"
REGISTER_SURFACES = ("studio", "crm")
REGISTER_BEGIN = "<!-- public-ai-summary:begin -->"
REGISTER_END = "<!-- public-ai-summary:end -->"
# Column of the register table -> key in the JSON. "Surface" groups the rows; "Stages" is never copied.
REGISTER_COLUMNS = {
    "Key": "key",
    "Title": "title",
    "What it does": "purpose",
    "AI providers": "providers",
    "What they receive": "data",
    "Who checks": "check",
}
# The AI rows are also refused when they show how the gateway works inside.
FORBIDDEN_AI = (
    *FORBIDDEN,
    (re.compile(r"`|\b[a-z][a-z0-9]*_[a-z0-9_]+\b"), "a stage or setting name"),
    (re.compile(r"\bUSD\b|\$\s?\d|\b(?:budget|spending cap)", re.I), "a budget"),
    (re.compile(r"→|\bfall ?back\b", re.I), "a provider order"),
)


class AnnexError(ValueError):
    """A root document has no usable public block (missing markers, version, date, columns, or a forbidden token)."""


def marked_block(text: str, begin: str, end: str, name: str, doc: str = "annex") -> str:
    """The text between the one ``begin`` and the one ``end`` marker. Raises :class:`AnnexError`."""
    if text.count(begin) != 1 or text.count(end) != 1:
        raise AnnexError(f"the {doc} needs exactly one {name}:begin and one {name}:end marker")
    start, stop = text.index(begin) + len(begin), text.index(end)
    if stop <= start:
        raise AnnexError(f"{name}:end comes before {name}:begin")
    block = text[start:stop].strip("\n")
    if not block.strip():
        raise AnnexError("the public summary is empty")
    return block


def refuse_internal(text: str, patterns: tuple[tuple[re.Pattern[str], str], ...]) -> None:
    for pattern, what in patterns:
        if pattern.search(text):
            raise AnnexError(f"the public summary contains {what}")


def extract(text: str) -> dict[str, Any]:
    """The JSON object the web reads, from the annex text. Raises :class:`AnnexError`."""
    block = marked_block(text, BEGIN, END, "public-summary")
    refuse_internal(block, FORBIDDEN)
    title = TITLE_RE.search(text)
    reviewed = REVIEWED_RE.search(text)
    if not title:
        raise AnnexError('the front-matter title has no "(draft vX.Y)" version')
    if not reviewed:
        raise AnnexError("the front matter has no last_reviewed date")
    return {"source": dict(SOURCE), "version": title.group(1), "updated": reviewed.group(1), "markdown": block + "\n"}


def _cells(line: str) -> list[str]:
    return [c.strip() for c in line.strip().strip("|").split("|")]


def extract_ai(text: str, surfaces: tuple[str, ...] = REGISTER_SURFACES) -> dict[str, Any]:
    """The AI features of these surfaces, from the register text, in table order. Raises :class:`AnnexError`."""
    block = marked_block(text, REGISTER_BEGIN, REGISTER_END, "public-ai-summary", "register")
    lines = [_cells(ln) for ln in block.splitlines() if ln.lstrip().startswith("|")]
    head = lines[0] if lines else []
    missing = [c for c in ("Surface", *REGISTER_COLUMNS) if c not in head]
    if missing:
        raise AnnexError(f"the AI table has no column {', '.join(missing)}")
    out: dict[str, list[dict[str, Any]]] = {s: [] for s in surfaces}
    for cells in lines[1:]:
        if set("".join(cells)) <= set("-: "):
            continue
        if len(cells) != len(head):
            raise AnnexError(f"the AI table row {cells[0]!r} has {len(cells)} cells, the heading has {len(head)}")
        row = dict(zip(head, cells, strict=True))
        if row["Surface"] not in out:
            continue
        fact: dict[str, Any] = {key: row[column] for column, key in REGISTER_COLUMNS.items()}
        if not all(fact.values()):
            raise AnnexError(f"the AI table row {cells[0]!r} has an empty cell")
        refuse_internal(" ".join(fact.values()), FORBIDDEN_AI)
        fact["providers"] = [p.strip() for p in fact["providers"].split(";") if p.strip()]
        out[row["Surface"]].append(fact)
    empty = [s for s, facts in out.items() if not facts]
    if empty:
        raise AnnexError(f"the AI table has no row for {', '.join(empty)}")
    return {"source": dict(REGISTER_SOURCE), "surfaces": out}


def render(data: dict[str, Any]) -> str:
    """The exact file text (stable: the drift check compares strings)."""
    return json.dumps(data, ensure_ascii=False, indent=1) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("annex", type=Path, nargs="?", help="AA-Ecosys docs/legal/dpa-annex-3-subprocessors.md")
    parser.add_argument("--register", type=Path, help="AA-Ecosys docs/architecture/ai-use-register.md")
    parser.add_argument("--surfaces", default=",".join(REGISTER_SURFACES), help="with --register: rows to copy")
    parser.add_argument("--out", type=Path, default=REGISTER_OUT, help="with --register: the JSON to write")
    parser.add_argument("--check", action="store_true", help="exit 1 when a committed JSON differs")
    args = parser.parse_args(argv)
    if not args.annex and not args.register:
        parser.error("give the annex, --register, or both")
    surfaces = tuple(s.strip() for s in args.surfaces.split(",") if s.strip())
    jobs: list[tuple[Path, Path, Callable[[str], dict[str, Any]]]] = []
    if args.annex:
        jobs.append((args.annex, OUT, extract))
    if args.register:
        jobs.append((args.register, args.out, lambda text: extract_ai(text, surfaces)))
    return max(sync(*job, check=args.check) for job in jobs)


def sync(source: Path, out: Path, read: Callable[[str], dict[str, Any]], *, check: bool) -> int:
    """Write (or with ``check`` compare) one generated file. 1 when it cannot be made or differs."""
    try:
        want = render(read(source.read_text(encoding="utf-8")))
    except AnnexError as exc:
        print(f"FAIL  {source}: {exc}", file=sys.stderr)
        return 1
    if check:
        have = out.read_text(encoding="utf-8") if out.is_file() else ""
        if have != want:
            print(f"FAIL  {out.name} differs from {source.name}: re-run this script", file=sys.stderr)
            return 1
        print(f"ok    {out.name}")
        return 0
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(want, encoding="utf-8")
    print(f"wrote {out.name}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
