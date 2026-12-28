"""The check of the plan reply (AA-704): everything the model named is on a closed list, or it is dropped."""

from __future__ import annotations

from collections.abc import Collection, Sequence
from dataclasses import dataclass, field
from typing import Any

from app import platform_settings as ps
from app.assistant.prompts import REFUSALS, TOPICS
from app.assistant.tools import TOOLS, Tool, check_args
from app.llm.structured import parse_object


@dataclass(frozen=True)
class Plan:
    calls: list[dict[str, Any]] = field(default_factory=list)  # [{"tool", "args"}], each name once
    topic: str = "other"
    refusal: str | None = None
    link: str | None = None


def _calls(raw: Any, tools: Sequence[Tool]) -> list[dict[str, Any]]:
    names = {t.name for t in tools}
    calls: dict[str, dict[str, Any]] = {}
    for item in raw if isinstance(raw, list) else []:
        name = item.get("name") if isinstance(item, dict) else None
        if not isinstance(name, str) or name not in names or name in calls:
            continue
        args = check_args(TOOLS[name], item.get("args"))
        if args is not None:
            calls[name] = {"tool": name, "args": args}
    return list(calls.values())[: int(ps.get(ps.ASSISTANT_MAX_TOOLS))]


def _member(value: Any, allowed: Collection[str]) -> str | None:
    return value if isinstance(value, str) and value in allowed else None


def check(text: str | None, tools: Sequence[Tool], links: Collection[str]) -> Plan | None:
    """The plan, or None when the reply is not a JSON object. A refusal runs no look-up."""
    reply = parse_object(text)
    if reply is None:
        return None
    refusal = _member(reply.get("refusal"), REFUSALS)
    return Plan(
        calls=[] if refusal else _calls(reply.get("tools"), tools),
        topic=_member(reply.get("topic"), TOPICS) or "other",
        refusal=refusal,
        link=_member(reply.get("link"), links),
    )
