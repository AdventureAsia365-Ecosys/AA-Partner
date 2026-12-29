"""S-02 for AA ground operations (AA-956, card CRM-26; design v3 S-02, Fix B3, §4.9 "AA ops reads", Q1 3.9 / 3.10).

Every function opens :func:`app.tenancy.ops_tx` (actor ``ops:<staff sub>``, audit actor kind ``aa_ops``) for one agency
at a time; the route (``app/routers/staff.py``) has already checked the WORKFORCE group ``crm-ops``.

- :func:`board`: the live releases of every active or locked agency, departing from ``on - 14 days`` (still on the
  ground) to ``on + horizon``, and the withdrawals of the last 14 days (a cancelled trip: the notice to AA ops).
  **No personal data**: agency name, trip reference, dates, party size, completeness counts, Booking departure ids,
  the purge countdown, views. One ``ops_release_list`` event per agency listed. ``view`` (AA-1340) narrows it to what
  one row of the staff Today page counts.
- :func:`today_counts`: the ``crm-ops`` counts of the staff Today page (AA-1340). Counts and times only, no audit event.
- :func:`read`: one release document, opened under the agency's ``ops_release`` DEK. 404 ``release_not_found`` unless
  the release is live (not withdrawn, not purged) and the trip still has a confirmed AA line now (card R). Each view:
  ``view_count`` + 1 (the crm-034 guard lets this actor change nothing else) and one ``ops_release_view`` event, the
  agency's "AA ops viewed trip X".
- :func:`manifest`: the minimal supplier manifest (CSV, the fields the caller picks), watermarked on every row; one
  ``crm.supplier_manifest_export`` record (no personal data, the file is never stored) and one
  ``ops_manifest_export`` event.

Fix B3: there is no incident flag here. :func:`incident_admin_url` is the Booking staff admin's B2B desk (tab
"Departures & incidents"), where AA flags an incident on a departure; the board and the release show it with the
departure ids to look for.
"""

from __future__ import annotations

import csv
import datetime as dt
import io
import json
import logging
import secrets
import uuid
from dataclasses import dataclass
from typing import Any, Literal

import asyncpg

from app import platform_settings as ps
from app import thresholds
from app.audit_export import registry
from app.auth.route_guard import Caller
from app.booking import extra_nights
from app.errors import Forbidden, Invalid, NotFound
from app.ops_release import build, service
from app.tenancy import OpsContext, ops_tx
from app.travel_ops import rooming
from app.vault import KeyProvider, Vault

log = logging.getLogger(__name__)

# AA-1341 (crm-097): the board's windows, its look-back and the "deleted soon" warning are platform settings
# (crm.staff_console.*); the horizon below is the widest window a setting may name.
BOARD_HORIZON_DAYS = 120  # technical-constant: one read's span (the window-choices setting's upper bound)
BOARD_MAX_PER_AGENCY = 200  # technical-constant: rows read per agency per board load
# The manifest columns a supplier may receive (Q1 3.10 minimal set; never insurance, which is the agency's matter).
MANIFEST_FIELDS = ("name", "age_band", "dietary", "mobility", "arrival_flight", "departure_flight", "room")
MANIFEST_DEFAULT = ("name", "age_band", "dietary", "mobility")
WATERMARK_PREFIX = "AAOPS"
INCIDENT_ADMIN_PATH = "/b2b-desk"
# AA-1220: the Booking staff admin's departure board; ``?departure=<id>`` opens that departure's drawer.
DEPARTURES_ADMIN_PATH = "/departures"
_FORMULA_START = ("=", "+", "-", "@", "\t", "\r")

AGENCY_NAME_SQL = "SELECT display_name FROM crm.tenant WHERE tenant_id = $1"
# Live releases in the window, and the withdrawals of the last crm.staff_console.board_past_days days (the "AA ops
# get a notice" of a cancel, data-privacy-integrations §3.4 step 6: the row shows as withdrawn, without its document).
# AA-1220: the board names a trip by its AA tour (``tour_title``: a catalogue title, no personal data), not an id
# slice. Only the lines the release document reads (confirmed); a withdrawn release may also be named by the line that
# was cancelled (what was released). A planning or requested line never names a trip.
_BOARD_SELECT = """
SELECT r.ops_release_id, r.trip_id, r.payload_version, r.completeness, r.complete, r.traveller_count,
       r.departure_ids, r.start_date, r.end_date, r.purge_at, r.refreshed_at, r.t21_alerted_at, r.view_count,
       r.last_viewed_at, r.withdrawn_at, r.withdraw_reason,
       (SELECT bl.title FROM crm.booking_line bl
         WHERE bl.trip_id = r.trip_id AND bl.supplier_kind = 'aa' AND bl.deleted_at IS NULL
           AND (bl.status = 'confirmed' OR (r.withdrawn_at IS NOT NULL AND bl.status = 'cancelled'))
         ORDER BY (bl.status = 'confirmed') DESC, bl.service_from NULLS LAST, bl.booking_line_id
         LIMIT 1) AS tour_title
  FROM crm.ops_release r
"""
_BOARD_ORDER = " ORDER BY r.start_date NULLS LAST, r.ops_release_id"
# AA-1340: the two views of the board, one fragment each for the list and for its count on the staff Today page, so the
# two never disagree. Missing: traveller details still missing on a trip that leaves from today ($1) to today + T-21
# ($2); a trip already under way, one without a start date and a withdrawal are not in it.
MISSING_WHERE = (
    "r.purged_at IS NULL AND r.withdrawn_at IS NULL AND NOT r.complete AND r.start_date BETWEEN $1::date AND $2::date"
)
WITHDRAWN_WHERE = "r.withdrawn_at IS NOT NULL AND r.withdrawn_at >= $1::date"
BOARD_SQL = f"""{_BOARD_SELECT}
 WHERE ((r.purged_at IS NULL AND r.withdrawn_at IS NULL
         AND (r.start_date IS NULL OR r.start_date BETWEEN $1 AND $2 OR (r.start_date < $1 AND r.end_date >= $1)))
        OR ({WITHDRAWN_WHERE}))
{_BOARD_ORDER} LIMIT $3
"""
MISSING_SQL = f"{_BOARD_SELECT} WHERE {MISSING_WHERE} {_BOARD_ORDER} LIMIT $3"
WITHDRAWN_SQL = f"{_BOARD_SELECT} WHERE {WITHDRAWN_WHERE} {_BOARD_ORDER} LIMIT $2"
# A release is due 21 days before departure, or on the day it was released (agency zone, $3 the default) when the
# booking came later than that: a late booking is not late before it existed.
MISSING_COUNT_SQL = f"""
SELECT count(*)::int AS n,
       min(greatest(r.start_date - {service.T21_DAYS},
                    (r.released_at AT TIME ZONE coalesce((SELECT timezone FROM crm.tenant_settings LIMIT 1), $3))::date
           )) AS due
  FROM crm.ops_release r WHERE {MISSING_WHERE}
"""  # noqa: S608 — fixed text
WITHDRAWN_COUNT_SQL = f"""
SELECT count(*)::int AS n, min(r.withdrawn_at) AS oldest FROM crm.ops_release r WHERE {WITHDRAWN_WHERE}
"""  # noqa: S608 — fixed text
View = Literal["missing", "withdrawn"]
READ_SQL = """
SELECT r.ops_release_id, r.payload_enc, r.payload_version, r.fields_released, r.completeness, r.complete,
       r.traveller_count, r.departure_ids, r.bk_booking_ids, r.start_date, r.end_date, r.released_at, r.refreshed_at,
       r.purge_at, r.view_count
  FROM crm.ops_release r
 WHERE r.trip_id = $1 AND r.purged_at IS NULL AND r.withdrawn_at IS NULL
   AND EXISTS (SELECT 1 FROM crm.booking_line bl
                WHERE bl.trip_id = r.trip_id AND bl.supplier_kind = 'aa' AND bl.status = 'confirmed'
                  AND bl.deleted_at IS NULL)
"""
VIEW_SQL = """
UPDATE crm.ops_release SET view_count = view_count + 1, last_viewed_at = now() WHERE ops_release_id = $1
RETURNING view_count
"""
MANIFEST_SQL = """
INSERT INTO crm.supplier_manifest_export (ops_release_id, payload_version, fields, row_count, watermark)
VALUES ($1, $2, $3, $4, $5)
RETURNING supplier_manifest_export_id
"""


def incident_admin_url(booking_admin_url: str) -> str | None:
    """Fix B3: where AA flags an incident on a departure (the Booking staff admin), or None when not configured."""
    return f"{booking_admin_url}{INCIDENT_ADMIN_PATH}" if booking_admin_url else None


def departures_admin_url(booking_admin_url: str) -> str | None:
    """AA-1220: the Booking staff admin's departure board (the console links each departure id to
    ``<this>?departure=<id>``), or None when not configured."""
    return f"{booking_admin_url}{DEPARTURES_ADMIN_PATH}" if booking_admin_url else None


def _iso(value: dt.date | dt.datetime | None) -> str | None:
    return value.isoformat() if value is not None else None


def _json(value: Any) -> Any:
    return json.loads(value) if isinstance(value, str) else value


def _trip_ref(trip_id: uuid.UUID) -> str:
    return str(trip_id)[:8]


def board_windows() -> tuple[list[int], int]:
    """AA-1341: the window choices of the board and the one it opens with (platform settings)."""
    default = int(ps.get(ps.STAFF_BOARD_WINDOW_DEFAULT))
    raw = ps.get(ps.STAFF_BOARD_WINDOW_CHOICES)
    return thresholds.window_choices(raw, default, ps.STAFF_BOARD_WINDOW_CHOICES), default


async def board(
    pool: asyncpg.Pool,
    caller: Caller,
    *,
    horizon_days: int | None = None,
    booking_admin_url: str = "",
    view: View | None = None,
) -> dict[str, Any]:
    """The S-02 list across agencies (no personal data).

    ``view`` (AA-1340) keeps only what one row of the staff Today page counts, and the answer names it: ``missing``
    (always the T-21 window, whatever ``horizon_days`` says) or ``withdrawn`` (the look-back). The read is audited the
    same way.

    Every registered agency is visited (like the job and the other cross-agency staff reads): the registry lists
    offboarded and trashed agencies too, in tenant_id order, so a cap on that list hid whole agencies (their live
    releases and their withdrawal notices) by the luck of their id, not by any rule AA ops could see."""
    choices, default = board_windows()
    if horizon_days is None:
        horizon_days = default
    if view == "missing":
        horizon_days = service.T21_DAYS
    past_days = int(ps.get(ps.STAFF_BOARD_PAST_DAYS))
    items: list[dict[str, Any]] = []
    for agency in await registry.agencies(pool):
        try:
            async with ops_tx(pool, caller, agency.tenant_id) as ctx:
                items.extend(await _agency_board(ctx, horizon_days, past_days, view))
        except NotFound:
            continue  # offboarding or gone
        except Forbidden:
            continue  # AA-1019: the Dev-only E2E staff identity, an agency that is not synthetic
    items.sort(key=lambda i: (i["start_date"] or "9999-12-31", i["agency_name"] or "", i["trip_id"]))
    return {
        **({"view": view} if view else {}),
        "items": items,
        "horizon_days": horizon_days,
        # AA-1341: the numbers the console writes into its copy and its chips (settings, or the data standard).
        "window_choices": choices,
        "window_default": default,
        "past_days": past_days,
        "purge_warning_days": int(ps.get(ps.STAFF_PURGE_WARNING_DAYS)),
        "retention_days": service.RETENTION_DAYS,
        "t21_days": service.T21_DAYS,
        "incident_admin_url": incident_admin_url(booking_admin_url),
        "departures_admin_url": departures_admin_url(booking_admin_url),
    }


@dataclass(frozen=True)
class OpsCounts:
    """What waits for AA ground operations over every agency the caller may see: counts and times, never whose."""

    missing: int = 0
    missing_late: bool = False
    missing_due: dt.date | None = None
    extra_nights: int = 0
    extra_nights_oldest: dt.datetime | None = None
    withdrawn: int = 0
    withdrawn_oldest: dt.datetime | None = None
    agencies: int = 0


async def today_counts(pool: asyncpg.Pool, caller: Caller) -> OpsCounts:
    """The ``crm-ops`` rows of the staff Today page (AA-1340), in one transaction per agency.

    Each count has the ``WHERE`` of the list its row opens (``board`` with ``view``, ``extra_nights.staff_board``) and
    the same agencies are left out, so it equals that list's rows up to ``BOARD_MAX_PER_AGENCY`` rows per agency (the
    lists stop there, the counts do not). "Late" is decided per agency, each on its own calendar day.

    No audit event: only counts leave the agency (as ``support.sessions.granted_agencies``), and one event per page load
    would bury the agency's access log. The list one click away is audited."""
    past = dt.timedelta(days=int(ps.get(ps.STAFF_BOARD_PAST_DAYS)))
    missing = extra = withdrawn = visited = 0
    dues: list[tuple[bool, dt.date]] = []  # (not late, the earliest due day) of each agency: a late one sorts first
    extra_oldest: list[dt.datetime] = []
    withdrawn_oldest: list[dt.datetime] = []
    for agency in await registry.agencies(pool):
        try:
            async with ops_tx(pool, caller, agency.tenant_id) as ctx:
                on = await service.today(ctx)
                m = await ctx.conn.fetchrow(
                    MISSING_COUNT_SQL, on, on + dt.timedelta(days=service.T21_DAYS), build.DEFAULT_TZ
                )
                w = await ctx.conn.fetchrow(WITHDRAWN_COUNT_SQL, on - past)
                nights, nights_oldest = await extra_nights.open_count(ctx)
        except (NotFound, Forbidden):
            continue  # offboarding or gone; AA-1019: the Dev-only E2E staff identity on a non-synthetic agency
        visited += 1
        missing += m["n"]
        withdrawn += w["n"]
        extra += nights
        if m["due"] is not None:
            dues.append((m["due"] >= on, m["due"]))
        if w["oldest"] is not None:
            withdrawn_oldest.append(w["oldest"])
        if nights_oldest is not None:
            extra_oldest.append(nights_oldest)
    not_late, due = min(dues, default=(True, None))
    return OpsCounts(
        missing=missing,
        missing_late=not not_late,
        missing_due=due,
        extra_nights=extra,
        extra_nights_oldest=min(extra_oldest, default=None),
        withdrawn=withdrawn,
        withdrawn_oldest=min(withdrawn_oldest, default=None),
        agencies=visited,
    )


async def _agency_board(
    ctx: OpsContext, horizon_days: int, past_days: int, view: View | None = None
) -> list[dict[str, Any]]:
    on = await service.today(ctx)
    since, until = on - dt.timedelta(days=past_days), on + dt.timedelta(days=horizon_days)
    if view == "missing":
        rows = await ctx.conn.fetch(MISSING_SQL, on, until, BOARD_MAX_PER_AGENCY)
    elif view == "withdrawn":
        rows = await ctx.conn.fetch(WITHDRAWN_SQL, since, BOARD_MAX_PER_AGENCY)
    else:
        rows = await ctx.conn.fetch(BOARD_SQL, since, until, BOARD_MAX_PER_AGENCY)
    if not rows:
        return []
    name = await ctx.conn.fetchval(AGENCY_NAME_SQL, ctx.tenant_id)
    ctx.audit("ops_release_list", "allowed", "ops_release", None, reason="board",
              object_ids=tuple(str(r["trip_id"]) for r in rows))  # fmt: skip
    return [
        {
            "tenant_id": str(ctx.tenant_id),
            "agency_name": name,
            "agency_status": ctx.status,
            "trip_id": str(r["trip_id"]),
            "trip_ref": _trip_ref(r["trip_id"]),
            "tour_title": r["tour_title"],
            "status": "withdrawn" if r["withdrawn_at"] else "live",
            "withdrawn_at": _iso(r["withdrawn_at"]),
            "withdraw_reason": r["withdraw_reason"],
            "start_date": _iso(r["start_date"]),
            "end_date": _iso(r["end_date"]),
            "traveller_count": r["traveller_count"],
            "complete": r["complete"],
            "completeness": _json(r["completeness"]),
            "departure_ids": list(r["departure_ids"]),
            "payload_version": r["payload_version"],
            "refreshed_at": _iso(r["refreshed_at"]),
            "t21_alerted": r["t21_alerted_at"] is not None,
            "purge_at": _iso(r["purge_at"]),
            "days_to_purge": (r["purge_at"] - on).days if r["purge_at"] and not r["withdrawn_at"] else None,
            "view_count": r["view_count"],
            "last_viewed_at": _iso(r["last_viewed_at"]),
        }
        for r in rows
    ]


async def _live(ctx: OpsContext, trip_id: uuid.UUID) -> Any:
    row = await ctx.conn.fetchrow(READ_SQL, trip_id)
    if row is None:
        raise NotFound("release_not_found", "no ops release for this trip (no confirmed AA line, or withdrawn)")
    return row


async def _open(ctx: OpsContext, keys: KeyProvider, row: Any) -> dict[str, Any]:
    vault = Vault(keys, ctx)  # type: ignore[arg-type] — same shape as SystemContext (tenant_id, audit, DEK memo)
    text = await vault.decrypt("ops_release", "payload_enc", row["ops_release_id"], row["payload_enc"],
                               purpose="ops_release")  # fmt: skip
    return json.loads(text)


async def read(
    pool: asyncpg.Pool,
    keys: KeyProvider,
    caller: Caller,
    tenant_id: uuid.UUID,
    trip_id: uuid.UUID,
    *,
    booking_admin_url: str = "",
) -> dict[str, Any]:
    """One release document for AA ops, audited as "AA ops viewed trip X"."""
    async with ops_tx(pool, caller, tenant_id) as ctx:
        row = await _live(ctx, trip_id)
        doc = await _open(ctx, keys, row)
        views = await ctx.conn.fetchval(VIEW_SQL, row["ops_release_id"])
        ctx.audit("ops_release_view", "allowed", "trip", str(trip_id), fields=tuple(row["fields_released"]),
                  reason="ops_release")  # fmt: skip
        on = await service.today(ctx)
        log.info("crm_ops_release_viewed tenant_id=%s ops_release_id=%s", tenant_id, row["ops_release_id"])
        return {
            "tenant_id": str(tenant_id),
            "trip_id": str(trip_id),
            "ops_release_id": str(row["ops_release_id"]),
            "payload_version": row["payload_version"],
            "fields_released": list(row["fields_released"]),
            "completeness": _json(row["completeness"]),
            "complete": row["complete"],
            "departure_ids": list(row["departure_ids"]),
            "bk_booking_ids": list(row["bk_booking_ids"]),
            "released_at": _iso(row["released_at"]),
            "refreshed_at": _iso(row["refreshed_at"]),
            "purge_at": _iso(row["purge_at"]),
            "days_to_purge": (row["purge_at"] - on).days if row["purge_at"] else None,
            "view_count": views,
            "incident_admin_url": incident_admin_url(booking_admin_url),
            "departures_admin_url": departures_admin_url(booking_admin_url),
            "document": doc,
        }


def watermark() -> str:
    return f"{WATERMARK_PREFIX}-{secrets.token_hex(5).upper()}"


def _cell(value: str | None) -> str:
    """CSV formula injection: a cell a spreadsheet would run starts with a quote instead."""
    text = value or ""
    return f"'{text}" if text.startswith(_FORMULA_START) else text


def _flight(f: dict[str, Any] | None) -> str:
    if not f:
        return ""
    return " ".join(str(p) for p in (f.get("flight_no"), f.get("airport"), f.get("sched_local"), f.get("tz")) if p)


def _name(person: dict[str, Any]) -> str:
    full = " ".join(p for p in (person.get("given_name"), person.get("family_name")) if p)
    return full or person.get("name") or ""


def manifest_csv(doc: dict[str, Any], fields: tuple[str, ...], mark: str) -> tuple[str, int]:
    """The CSV text and its row count. Columns: the watermark, the row number, then the picked fields."""
    out = io.StringIO()
    w = csv.writer(out, lineterminator="\r\n")
    w.writerow(["watermark", "no", *fields])
    rows = 0
    for i, person in enumerate(doc.get("travellers") or [], start=1):
        values = {
            "name": _name(person),
            "age_band": person.get("age_band") or "",
            "dietary": " ".join(person.get("dietary") or []),
            "mobility": " ".join(person.get("mobility") or []),
            "arrival_flight": _flight(person.get("arrival")),
            "departure_flight": _flight(person.get("departure")),
            "room": rooming.room_text(person.get("room")),  # AA-1070: a v1 document has none
        }
        w.writerow([mark, str(i), *(_cell(values[f]) for f in fields)])
        rows += 1
    return out.getvalue(), rows


def pick_fields(fields: list[str] | None) -> tuple[str, ...]:
    if not fields:
        return MANIFEST_DEFAULT
    unknown = sorted(set(fields) - set(MANIFEST_FIELDS))
    if unknown:
        raise Invalid("manifest_field_unknown", ", ".join(MANIFEST_FIELDS), fields=unknown)
    return tuple(f for f in MANIFEST_FIELDS if f in set(fields))


async def manifest(
    pool: asyncpg.Pool, keys: KeyProvider, caller: Caller, tenant_id: uuid.UUID, trip_id: uuid.UUID, fields: list[str]
) -> dict[str, Any]:
    """The minimal supplier manifest of one release: ``{filename, watermark, row_count, csv}``."""
    picked = pick_fields(fields)
    async with ops_tx(pool, caller, tenant_id) as ctx:
        row = await _live(ctx, trip_id)
        doc = await _open(ctx, keys, row)
        mark = watermark()
        text, count = manifest_csv(doc, picked, mark)
        export_id = await ctx.conn.fetchval(MANIFEST_SQL, row["ops_release_id"], row["payload_version"], list(picked),
                                            count, mark)  # fmt: skip
        ctx.audit("ops_manifest_export", "allowed", "trip", str(trip_id), fields=picked, reason="supplier_manifest",
                  object_ids=(str(export_id),))  # fmt: skip
        log.info("crm_ops_manifest_exported tenant_id=%s ops_release_id=%s rows=%s", tenant_id, row["ops_release_id"],
                 count)  # fmt: skip
    return {
        "filename": f"manifest-{_trip_ref(trip_id)}-{mark}.csv",
        "watermark": mark,
        "row_count": count,
        "fields": list(picked),
        "csv": text,
    }
