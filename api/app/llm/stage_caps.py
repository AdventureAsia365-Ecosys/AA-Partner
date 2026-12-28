"""The output token cap of each CRM AI stage that has its own (AA-965, CRM-33b; AA-1096: admin-editable settings read at
each call). The gateway holds the cap, never the call site (lessons: "the token cap is held by the gateway");
``crm_draft_reply`` keeps ``crm.ai.draft_reply_max_tokens`` on the provider itself.
"""

from __future__ import annotations

from typing import Any

from app import platform_settings as ps

STAGE_OUTPUT_CAPS = {
    "crm_supplier_confirm": ps.AI_SUPPLIER_CONFIRM_MAX_TOKENS,
    "crm_notes_options": ps.AI_NOTES_OPTIONS_MAX_TOKENS,
}
# AA-704: one stage, two calls of different length (root ADR 0026): the cap goes by the prompt version of the call.
PROMPT_OUTPUT_CAPS = {
    "crm-assist-plan-1": ps.ASSISTANT_PLAN_MAX_TOKENS,
    "crm-assist-answer-1": ps.ASSISTANT_ANSWER_MAX_TOKENS,
}


def stage_output_cap(stage: str, prompt_version: str | None = None) -> int | None:
    """The output token cap of this call (its prompt version's own setting, else its stage's), else None (the
    provider's own cap)."""
    key = PROMPT_OUTPUT_CAPS.get(prompt_version or "") or STAGE_OUTPUT_CAPS.get(stage)
    return int(ps.get(key)) if key else None


async def complete(who: Any, stage: str, text: str, system: str | None, prompt_version: str | None = None) -> Any:
    """One provider attempt with the stage's own output cap when it has one (the call shape of CRM-33a otherwise)."""
    cap = stage_output_cap(stage, prompt_version)
    if cap is not None:
        return await who.complete(text, system=system, max_tokens=cap)
    return await (who.complete(text, system=system) if system else who.complete(text))
