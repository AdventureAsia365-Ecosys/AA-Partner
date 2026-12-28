"""AA-704: the help text of the agency assistant (scripts/gen_assistant_corpus.py). Staff text and personal data never
get in, a guide edit that nobody classified stops the generator, and the half made from this repo's own help is current.

The guides here are synthetic: they carry the headings, rows and staff clauses the configuration names, with invented
text around them. The real guides are compared by the "Vendored CIS copies" check, which has the network."""

from __future__ import annotations

import io
import json

import pytest

from tests.unit.test_vendored_copies import check

gen = check._sibling("gen_assistant_corpus")
STAFF = "Zebra staff-only sentence."


def _section(section, lang: str) -> list[str]:
    """The markdown of one section, as the configuration expects it."""
    cuts = [old for cut_lang, old, _new in section.cut if cut_lang == lang]
    if not section.use:
        return [STAFF, ""]
    if section.keep is None:
        return ["Agency text of this section.", "", *[line for old in cuts for line in (f"Clause{old} end.", "")]]
    rows = [pair[gen.LANGS.index(lang)] for pair in section.keep]
    lines = [gen.STAFF_MARK, STAFF, "", *[line for old in cuts for line in (f"Clause{old} end.", "")]]
    return [*lines, *[line for row in rows for line in (f"{row} | kept text |" if row[0] == "|" else row, "")]]


def _guide(stem: str, lang: str) -> str:
    lines = ["# Title", "", STAFF, ""]
    for section in gen.PAGES[stem][1]:
        lines += [f"## {getattr(section, lang)}", "", *_section(section, lang)]
    return "\n".join(lines)


def guides(edit=lambda path, text: text):
    """The four synthetic guides by path, each through ``edit``."""
    texts = {gen.root_path(stem, lang): _guide(stem, lang) for stem in gen.PAGES for lang in gen.LANGS}
    return lambda path: edit(path, texts[path])


def test_only_agency_text_gets_in() -> None:
    corpus = gen.build(guides())
    everything = json.dumps(corpus, ensure_ascii=False)
    assert "Zebra" not in everything and "kept text" in everything and "Agency text of this section." in everything
    chunks = corpus["chunks"]
    assert {c["lang"] for c in chunks} == {"en", "vi"} and all(len(c["text"]) <= gen.MAX_CHUNK_CHARS for c in chunks)
    ids = {c["id"] for c in chunks}
    assert "docs/guides/crm-runbook.md#the-owner-invites-the-team" in ids
    assert not any("staff-console" in i or "caveats" in i for i in ids)


@pytest.mark.parametrize(
    ("old", "new", "why"),
    [
        ("## Receive inquiries", "## Receive leads", "not classified"),
        ("## Clients\n", "## A new page\n\nText.\n\n## Clients\n", "not classified"),
        ("Agency text of this section.", f"{gen.STAFF_MARK}\n\nAgency text.", "marked for staff"),
        (" Four groups use it:", " Five groups use it:", "exactly once"),
        ("| **Owner**", "| **Boss**", "want 1"),
        ("Agency text of this section.", "Tell the engineer on duty.", "a staff role"),
        ("Agency text of this section.", "Open the CIS admin.", "a staff page"),
        ("Agency text of this section.", "See https://staff.example.test/x now.", "an address"),
        ("Agency text of this section.", "The key crm.rate.ai_per_minute.", "a setting key"),
        ("Agency text of this section.", "See ticket PR-12 for it.", "an internal reference"),
        ("Agency text of this section.", "Write to lan.hoa@example.test today.", "personal data"),
        ("Agency text of this section.", "Word " * 400, "a sentence of"),
        ("## Clients\n", "#### Deeper\n\n## Clients\n", "another level"),
    ],
)
def test_a_guide_edit_nobody_looked_at_stops_the_generator(old: str, new: str, why: str) -> None:
    def edit(path: str, text: str) -> str:
        return text.replace(old, new, 1) if path == "docs/guides/crm-runbook.md" else text

    assert old in guides()("docs/guides/crm-runbook.md")
    with pytest.raises(gen.CorpusError, match=why):
        gen.build(guides(edit))


def test_the_in_app_half_of_the_committed_file_is_current() -> None:
    committed = json.loads(gen.OUT.read_text(encoding="utf-8"))["chunks"]
    want = gen.web_chunks()
    assert want and [c for c in committed if c["id"].startswith("web/")] == want, (
        "run python3 scripts/gen_assistant_corpus.py <AA-Ecosys checkout> from api/"
    )
    gen.screen(committed)
    assert {c["id"].split("#")[0] for c in committed} >= {gen.root_path(s, la) for s in gen.PAGES for la in gen.LANGS}


def test_an_entry_for_some_agencies_only_stays_out() -> None:
    entry = (
        '  {{\n    id: "{0}",\n{1}    en: {{ title: "T {0}", body: "B" }},\n'
        '    vi: {{ title: "V", body: "C" }},\n  }},\n'
    )
    source = (
        "export const WHATS_NEW = [\n" + entry.format("one", "") + entry.format("two", '    preview: "x",\n') + "];"
    )
    assert [c["id"] for c in gen.news_chunks(source)] == ["web/whats-new.en#one", "web/whats-new.vi#one"]
    with pytest.raises(gen.CorpusError):
        gen.news_chunks("nothing here")
    with pytest.raises(gen.CorpusError):
        gen.help_chunks("nothing here")


def test_text_helpers() -> None:
    assert gen.plain("| **Say** [this](x.md) | then <!-- no -->that |") == "Say this: then that"
    assert gen.plain("Say <!-- a note\nto authors --> this") == "Say this"
    with pytest.raises(gen.CorpusError, match="does not end"):
        gen.plain("Say <!-- a note")
    assert gen.renumber(["3. a", "4. b", "text", "9. c"]) == ["1. a", "2. b", "text", "1. c"]
    assert gen.pack(["a" * 6, "b" * 6], 10) == ["a" * 6, "b" * 6] and gen.pack(["One. Two."], 6) == ["One.", "Two."]
    with pytest.raises(gen.CorpusError, match="twice"):
        gen.screen([{"id": "x", "title": "t", "text": "u"}] * 2)


def test_the_drift_check_compares_with_the_root_guides(tmp_path) -> None:
    read = guides()
    local = tmp_path / "corpus.json"
    local.write_text(gen.render(gen.build(read)), encoding="utf-8")
    out = io.StringIO()

    def fetch(path: str) -> bytes | None:
        return read(path).encode()

    assert check.check_assistant_corpus(fetch, out, local) == 0
    assert check.check_assistant_corpus(lambda p: fetch(p).replace(b"Agency text", b"New text"), out, local) == 1
    assert "gen_assistant_corpus.py <root>" in out.getvalue()
    assert check.check_assistant_corpus(lambda p: fetch(p).replace(b"## 6. ", b"## 66. "), out, local) == 1
    assert check.check_assistant_corpus(lambda _p: None, out, local) == 1 and "not found on" in out.getvalue()


def test_the_command_writes_checks_and_screens(tmp_path, monkeypatch, capsys) -> None:
    read = guides()
    for stem in gen.PAGES:
        for lang in gen.LANGS:
            path = tmp_path / gen.root_path(stem, lang)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(read(gen.root_path(stem, lang)), encoding="utf-8")
    monkeypatch.setattr(gen, "OUT", tmp_path / "out.json")
    assert gen.main(["--check", str(tmp_path)]) == 1
    assert gen.main([str(tmp_path)]) == 0
    assert gen.main(["--check", str(tmp_path)]) == 0 and gen.main(["--screen"]) == 0
    (tmp_path / "out.json").write_text(json.dumps({"chunks": [{"id": "a", "title": "t", "text": "tech lead"}]}))
    assert gen.main(["--screen"]) == 1 and "a staff role" in capsys.readouterr().err
