"""The help text and its search (AA-704, design section 4): BM25 in memory, no cost per question.

``corpus.generated.json`` is written by ``scripts/gen_assistant_corpus.py`` from the agency guides and the in-app help;
never edit it. Both sides are folded like the global search (:func:`app.search.fold.words`: "Đà Lạt" = "da lat"), so a
question typed without Vietnamese marks still matches.
"""

from __future__ import annotations

import functools
import json
import math
from collections import Counter
from dataclasses import dataclass
from pathlib import Path

from app import platform_settings as ps
from app.search.fold import words

PATH = Path(__file__).with_name("corpus.generated.json")
# The usual BM25 constants (term saturation, length normalisation) and the weight of a word in the title.
K1 = 1.2  # technical-constant: BM25 term saturation
B = 0.75  # technical-constant: BM25 length normalisation
TITLE_WEIGHT = 2  # technical-constant: a title word counts as two text words

# Words of a question that say nothing about its subject (folded; English and Vietnamese). A word in both lists' texts
# with a meaning of its own (Vietnamese "mời", "đặt"; "ai", also the feature) is not here.
STOP = frozenset(
    "a an and any are at be by can could did do does for from get has have how i if in is it me my of on or our please "
    "should so that the their there this to us was we what when where which who why will with would you your "
    "bang cai cho co cua duoc em gi hay hoi ho khong la lam lai mot muon nao nay nhu nhung o ra roi sao the thi toi "
    "trong va vao vay ve voi xin".split()
)


@dataclass(frozen=True)
class Chunk:
    id: str
    lang: str
    title: str
    text: str


@dataclass(frozen=True)
class Hit:
    chunk: Chunk
    score: float


class Index:
    """The BM25 index of one language."""

    def __init__(self, chunks: list[Chunk]) -> None:
        self.chunks = chunks
        self.counts = [Counter(words(c.text) + words(c.title) * TITLE_WEIGHT) for c in chunks]
        self.lengths = [sum(c.values()) for c in self.counts]
        self.average = sum(self.lengths) / max(1, len(chunks))
        found_in = Counter(w for c in self.counts for w in c)
        total = len(chunks)
        self.idf = {w: math.log(1 + (total - n + 0.5) / (n + 0.5)) for w, n in found_in.items()}

    def search(self, question: str) -> list[Hit]:
        terms = [w for w in dict.fromkeys(words(question)) if w in self.idf and w not in STOP]
        hits = []
        for chunk, counts, length in zip(self.chunks, self.counts, self.lengths, strict=True):
            norm = K1 * (1 - B + B * length / self.average)
            score = sum(self.idf[w] * counts[w] * (K1 + 1) / (counts[w] + norm) for w in terms if counts[w])
            if score > 0:
                hits.append(Hit(chunk, score))
        return sorted(hits, key=lambda h: (-h.score, h.chunk.id))


@functools.cache
def indexes() -> dict[str, Index]:
    chunks = [Chunk(**c) for c in json.loads(PATH.read_text(encoding="utf-8"))["chunks"]]
    return {lang: Index([c for c in chunks if c.lang == lang]) for lang in sorted({c.lang for c in chunks})}


def search(question: str, lang: str) -> list[Hit]:
    """The best passages above the floor, in the question's language; in the other one when it has none."""
    floor = float(ps.decimal(ps.ASSISTANT_MIN_SCORE))
    top = int(ps.get(ps.ASSISTANT_TOP_K))
    by_lang = indexes()
    for name in (lang, *(x for x in by_lang if x != lang)):
        hits = [h for h in by_lang[name].search(question) if h.score >= floor][:top]
        if hits:
            return hits
    return []


def by_ids(chunk_ids: list[str]) -> list[Chunk]:
    """The passages with these ids, in their order; one a later release no longer has is left out."""
    held = {c.id: c for i in indexes().values() for c in i.chunks}
    return [held[c] for c in chunk_ids if c in held]
