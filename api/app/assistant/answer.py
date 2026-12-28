"""The check of the answer reply (AA-704): plain text without addresses, sources and links from closed sets.

A planted instruction that got through the fences must not reach outside the panel: every web address, e-mail address
and Markdown link or image is taken out of the text, before and after the placeholders are put back.
"""

from __future__ import annotations

import re
from collections.abc import Collection
from dataclasses import dataclass, field
from typing import Any

from app.assistant.prompts import REFUSALS
from app.llm.structured import parse_object
from app.privacy.patterns import PLACEHOLDER

MAX_ANSWER_CHARS = 4000  # technical-constant: above what the answer token cap can produce as readable text
SHOWN_KINDS = frozenset(
    {"PERSON", "PLACE"}
)  # placeholders put back in an answer; a phone, an e-mail, a passport is not
HIDDEN = "…"

_IMAGE_OR_LINK = re.compile(r"!?\[([^\]\n]*)\]\s*\([^)\n]*\)")
_REFERENCE_LINK = re.compile(r"^\s*\[[^\]\n]+\]:\s*\S+.*$", re.M)
_EMAIL = re.compile(r"[\w.+%-]+@[\w-]+(?:\.[\w-]+)+")
_URL = re.compile(r"\b[a-z][a-z0-9+.-]{1,15}://\S+|\b(?:mailto|javascript|data|tel):\S+|\bwww\.\S+", re.I)
_DOMAIN = re.compile(r"\b(?:[a-z0-9-]+\.)+[a-z]{2,24}(?:/\S*|\?\S*|:\d+\S*)", re.I)
_BARE_DOMAIN = re.compile(
    r"\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|co|vn|app|dev|info|biz|xyz|site|online|link|shop|me|test|example)\b", re.I
)
_HTML = re.compile(r"</?(?!PERSON_|PLACE_)[a-zA-Z][^<>\n]{0,200}>")
_MARKS = re.compile(r"\*\*|__|`+|^#{1,6}\s+", re.M)
_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2060-\u2069]")


def _keep_shown(m: re.Match[str]) -> str:
    return m.group(0) if m.group(1) in SHOWN_KINDS else HIDDEN


def clean(text: str) -> str:
    """The text as the panel may show it (placeholders of people and places still in)."""
    text = _CONTROL.sub("", text)
    text = PLACEHOLDER.sub(_keep_shown, text)
    text = _REFERENCE_LINK.sub("", _IMAGE_OR_LINK.sub(r"\1", text))
    for pattern in (_URL, _EMAIL, _DOMAIN, _BARE_DOMAIN):
        text = pattern.sub(HIDDEN, text)
    text = _MARKS.sub("", _HTML.sub("", text))
    return re.sub(r"\n{3,}", "\n\n", re.sub(r"[ \t]+", " ", text)).strip()[:MAX_ANSWER_CHARS]


def after_restore(text: str) -> str:
    """The last pass once names are back: a placeholder nobody could restore is hidden, and a value cannot bring an
    address in."""
    return PLACEHOLDER.sub(HIDDEN, clean(text))


@dataclass(frozen=True)
class Answer:
    text: str = ""  # cleaned, placeholders in
    chunk_ids: list[str] = field(default_factory=list)
    tools: list[str] = field(default_factory=list)
    links: Any = None  # what the model named; app.assistant.links.Allowed.pick checks it
    no_answer: bool = False
    refusal: str | None = None


def check(raw: str | None, chunk_ids: list[str], ran: Collection[str]) -> Answer | None:
    """The answer, or None when the reply cannot be used. ``chunk_ids``: the passages in the order they were numbered;
    ``ran``: the look-ups whose data was given."""
    reply = parse_object(raw)
    if reply is None:
        return None
    refusal = reply.get("refusal")
    if isinstance(refusal, str) and refusal in REFUSALS:
        return Answer(refusal=refusal)
    text = clean(reply["answer"]) if isinstance(reply.get("answer"), str) else ""
    if not text:
        return None
    sources = reply.get("sources")
    named = [str(s).strip("[] ") for s in (sources if isinstance(sources, list) else [])]
    numbers = [int(s) for s in dict.fromkeys(named) if s.isdecimal() and len(s) <= 2]
    return Answer(
        text=text,
        chunk_ids=[chunk_ids[n - 1] for n in numbers if 1 <= n <= len(chunk_ids)],
        tools=[s for s in dict.fromkeys(named) if s in ran],
        links=reply.get("links"),
        no_answer=reply.get("no_answer") is True,
    )
