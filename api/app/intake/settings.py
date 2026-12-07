"""Settings > Forms, the CRM-15 part (AA-943): the agency's timezone (the date rule's "today", call-slot windows),
Stage 2 auto-send and the call-slot rules the inquiry form offers (R15). Owner only (``SETTINGS_FORMS_MANAGE``).

``crm.tenant_settings`` has one row per agency (crm-005; an agency without one runs on the defaults). The database
checks the shapes (crm-012 ``tenant_settings_timezone_chk``, ``crm.call_slot_rules_ok``); this module answers 422 with
a field code first and checks the timezone against ``pg_timezone_names``.

S307 (AA-1209, C4.3 W50 finding 7): the zone names are read once per process (:func:`known_zone`), not on each save:
``pg_timezone_names`` reads the zone files on every call (~98 ms mean on Dev). The list changes only when the server's
tz database does (a PostgreSQL upgrade); until the process restarts, a zone added there is refused with the usual 422
and one dropped there is still accepted (the database checks the name's shape only, as for any zone it later drops).
"""

from __future__ import annotations

import json
from typing import Any

import asyncpg

from app.errors import Invalid
from app.tenancy import AnyContext, TenantContext

DEFAULT_TIMEZONE = "Asia/Ho_Chi_Minh"
READ_SQL = "SELECT timezone, stage2_auto_send, call_slot_rules FROM crm.tenant_settings"
ZONES_SQL = "SELECT name FROM pg_catalog.pg_timezone_names"
UPSERT_SQL = """
INSERT INTO crm.tenant_settings (timezone, stage2_auto_send, call_slot_rules) VALUES ($1, $2, $3::jsonb)
ON CONFLICT (tenant_id) DO UPDATE
   SET timezone = EXCLUDED.timezone, stage2_auto_send = EXCLUDED.stage2_auto_send,
       call_slot_rules = EXCLUDED.call_slot_rules
"""


_ZONES: dict[str, frozenset[str]] = {}  # "names" -> the process's copy of pg_timezone_names (S307)


async def known_zone(ctx: AnyContext, name: str) -> bool:
    """Whether ``name`` is one of the server's zone names (exact match, as ``WHERE name = $1`` was). The list is kept
    only when the server returned one."""
    zones = _ZONES.get("names")
    if zones is None:
        zones = frozenset(r["name"] for r in await ctx.conn.fetch(ZONES_SQL))
        if zones:
            _ZONES["names"] = zones
    return name in zones


async def read(ctx: AnyContext) -> dict[str, Any]:
    row = await ctx.conn.fetchrow(READ_SQL)
    if row is None:
        return {"timezone": DEFAULT_TIMEZONE, "stage2_auto_send": False, "call_slot_rules": {}}
    rules = row["call_slot_rules"]
    return {
        "timezone": row["timezone"],
        "stage2_auto_send": row["stage2_auto_send"],
        "call_slot_rules": json.loads(rules) if isinstance(rules, str) else dict(rules or {}),
    }


async def update(ctx: TenantContext, changes: dict[str, Any]) -> dict[str, Any]:
    current = await read(ctx)
    merged = {**current, **{k: v for k, v in changes.items() if k in current}}
    if not isinstance(merged["stage2_auto_send"], bool):
        raise Invalid("invalid_stage2_auto_send", "true or false")
    zone = merged["timezone"]
    if not isinstance(zone, str) or not await known_zone(ctx, zone):
        raise Invalid("invalid_timezone", "an IANA timezone name, e.g. Asia/Ho_Chi_Minh")
    try:
        async with ctx.conn.transaction():
            await ctx.conn.execute(UPSERT_SQL, zone, merged["stage2_auto_send"], json.dumps(merged["call_slot_rules"]))
    except asyncpg.CheckViolationError as exc:
        if exc.constraint_name == "tenant_settings_timezone_chk":
            # In pg_timezone_names but not the Area/Location shape the database keeps (Singapore, GMT, EST5EDT, ...).
            raise Invalid("invalid_timezone", "UTC or an IANA Area/Location name, e.g. Asia/Singapore") from None
        raise Invalid(
            "invalid_call_slot_rules",
            "windows (day 1-7, start < end, HH:MM), duration_min 10-240, horizon_days 1-60",
        ) from None
    ctx.audit("update", "allowed", "tenant_settings", None, fields=tuple(sorted(changes)))
    return await read(ctx)
