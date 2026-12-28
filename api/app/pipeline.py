"""The agency's pipeline (A-02 board, A-03 trip, card CRM-08): queries and moves inside ``tenant_tx()``.

Every function takes the open :class:`~app.tenancy.TenantContext` (the DB lint allows ``ctx.conn`` on a context-typed
parameter) and a :class:`~app.vault.Vault` when it shows personal data.

Personal data on these screens (design v3 §4.4, Fix B15, Decision D7):

- the **board** decrypts the lead traveller's ``display_name`` only, and one page load writes **one**
  ``audit_event`` (``list_view``, field ``display_name``, the travellers shown in ``object_ids``, AA-937); no
  e-mail, no phone, no partial digits;
- the **trip** decrypts the party's display names, the notes and the non-identity answers of its submissions, and
  writes one ``view`` event naming those fields;
- the e-mail and phone open only on a click (:func:`app.travellers.reveal.reveal`, AA-937: with a reason code), one
  ``reveal`` event per field.

Stage moves: :mod:`app.stages` (AA-943, CRM-15: every edge, the gates, Undo, bulk moves, cancel); the DB enforces
the edges and gates (``crm.enforce_stage_transition``, crm-012). Every move writes ``crm.trip_stage_history`` and an
audit event. The board shows the six open stages plus a Closed group (completed / lost / cancelled), each card with
its ``waiting_on``, how long it has been quiet (``last_activity_at``, flagged after 3 days) and, on Inquiry /
Qualifying, its Stage 2 percentage.

Assignment (R8, design §4.6 "Reassign clients and trips: owner"): the owner assigns any active member (or nobody);
an agent or assistant may only take an unassigned trip for themselves.
"""

from __future__ import annotations

import datetime as dt
import json
import uuid
from dataclasses import dataclass
from typing import Any

import asyncpg

from app import cancellation, pipeline_value, stages
from app import platform_settings as ps
from app.audit import MAX_OBJECT_IDS
from app.catalog import retired as tour_retired
from app.catalog import trip_source
from app.errors import Conflict, Invalid, NotFound
from app.intake import stage1
from app.intake.completeness import STAGE2_GATE
from app.lifecycle import trash
from app.lifecycle.window import accounting_years
from app.permissions import Action, require
from app.stages import CANCELLABLE, allowed_moves, quiet_after_days, touch
from app.tags import service as tag_service
from app.tenancy import TenantContext
from app.travel_ops import aa_cancel, passport
from app.travellers import age_bands
from app.vault import Vault

BOARD_STAGES = ("inquiry", "qualifying", "proposal", "booked", "pre_departure", "travelling")
CLOSED_STAGES = ("completed", "lost", "cancelled")
WAITING_ON = ("agency", "client", "aa", "supplier", "none")
LOST_REASONS = (
    "price",
    "price_aa_tour",
    "aa_sold_out",
    "aa_on_request_declined",
    "dates_changed",
    "went_elsewhere",
    "no_response",
    "postponed",
    "other",
)
TASK_STATUSES = ("open", "done", "skipped")
PER_STAGE = 50
MAX_NOTE = 4000
MAX_TITLE = 120

BOARD_SQL = """
WITH visible AS (
    SELECT t.*, row_number() OVER (PARTITION BY t.stage ORDER BY t.last_inquiry_at DESC, t.trip_id) AS n
      FROM crm.trip t
     WHERE t.deleted_at IS NULL AND t.stage = ANY($1::text[])
       AND ($2::text IS NULL OR t.waiting_on = $2)
       AND ($3::uuid IS NULL OR t.owner_member_id = $3)
)
SELECT v.trip_id, v.title, v.stage, v.waiting_on, v.owner_member_id, v.month, v.start_date, v.nights,
       v.party_adults, cardinality(v.party_child_ages) AS children, v.budget_band, v.lead_source,
       v.last_inquiry_at, v.stage_entered_at, v.created_at, v.last_activity_at,
       (v.intake_completeness ->> 's2')::int AS s2,
       greatest(0, extract(day FROM now() - v.last_activity_at))::int AS quiet_days,
       lead.traveler_id AS lead_traveler_id, lead.display_name_enc AS lead_name_enc,
       (SELECT count(*) FROM crm.trip_traveler c
         WHERE c.trip_id = v.trip_id AND c.role = 'companion' AND c.deleted_at IS NULL)::int AS companions,
       (SELECT min(k.due_at) FROM crm.task k
         WHERE k.trip_id = v.trip_id AND k.status = 'open' AND k.deleted_at IS NULL) AS next_due_at,
       (SELECT count(*) FROM crm.form_submission s WHERE s.trip_id = v.trip_id AND s.deleted_at IS NULL)::int
           AS submissions,
       EXISTS (SELECT 1 FROM crm.trip_cancellation x WHERE x.trip_id = v.trip_id AND x.status = 'pending')
           AS cancellation_pending
  FROM visible v
  LEFT JOIN LATERAL (
      SELECT tt.traveler_id, tr.display_name_enc FROM crm.trip_traveler tt
        JOIN crm.traveler tr ON tr.traveler_id = tt.traveler_id
       WHERE tt.trip_id = v.trip_id AND tt.role = 'lead' AND tt.deleted_at IS NULL
       LIMIT 1
  ) lead ON true
 WHERE v.n <= $4
 ORDER BY v.stage, v.last_inquiry_at DESC, v.trip_id
"""
STAGE_COUNTS_SQL = """
SELECT stage, count(*)::int AS n FROM crm.trip
 WHERE deleted_at IS NULL AND stage = ANY($1::text[]) AND ($2::text IS NULL OR waiting_on = $2)
   AND ($3::uuid IS NULL OR owner_member_id = $3)
 GROUP BY stage
"""
WAITING_COUNTS_SQL = """
SELECT waiting_on, count(*)::int AS n FROM crm.trip
 WHERE deleted_at IS NULL AND stage = ANY($1::text[]) AND ($2::uuid IS NULL OR owner_member_id = $2)
 GROUP BY waiting_on
"""
TRIP_SQL = """
SELECT trip_id, title, stage, stage_entered_at, waiting_on, start_date, end_date, month, date_flex_days, nights,
       destinations, party_adults, party_child_ages, party_type, budget_band, trip_style, owner_member_id,
       intake_form_id, lead_source, lost_reason_code, last_inquiry_at, created_at, updated_at, intake_completeness,
       sales_partner_id, cancel_reason_code, last_activity_at,
       greatest(0, extract(day FROM now() - last_activity_at))::int AS quiet_days,
       EXISTS (SELECT 1 FROM crm.trip_cancellation x WHERE x.trip_id = trip.trip_id AND x.status = 'pending')
           AS cancellation_pending
  FROM crm.trip WHERE trip_id = $1 AND deleted_at IS NULL
"""
STAGE2_LINK_SQL = """
SELECT link_id, status, created_at, expires_at, first_opened_at, submitted_at FROM crm.client_link
 WHERE trip_id = $1 AND purpose = 'stage2_form' AND deleted_at IS NULL
 ORDER BY created_at DESC LIMIT 1
"""
PARTY_SQL = """
SELECT tt.traveler_id, tt.role, tr.display_name_enc, tr.preferred_channel,
       tr.email_enc IS NOT NULL AS has_email, tr.phone_enc IS NOT NULL AS has_phone
  FROM crm.trip_traveler tt JOIN crm.traveler tr ON tr.traveler_id = tt.traveler_id
 WHERE tt.trip_id = $1 AND tt.deleted_at IS NULL AND tr.deleted_at IS NULL
 ORDER BY tt.role DESC, tt.created_at, tt.traveler_id
"""
TASKS_SQL = """
SELECT task_id, kind, priority, assignee_member_id, status, due_at, done_at, created_at, title_enc, workflow_run_id,
       due_anchor, due_offset_days, due_overridden
  FROM crm.task
 WHERE trip_id = $1 AND deleted_at IS NULL ORDER BY (status = 'open') DESC, due_at NULLS LAST, created_at
"""
NOTES_SQL = """
SELECT note_id, kind, body_enc, created_at, created_by FROM crm.note
 WHERE trip_id = $1 AND deleted_at IS NULL ORDER BY created_at DESC, note_id LIMIT 100
"""
HISTORY_SQL = """
SELECT history_id, from_stage, to_stage, reason_code, at, created_by, override_reason_code, undo_of, batch_id
  FROM crm.trip_stage_history
 WHERE trip_id = $1 ORDER BY at, history_id
"""
SUBMISSIONS_SQL = """
SELECT submission_id, payload_enc, outcome, status, created_at FROM crm.form_submission
 WHERE trip_id = $1 AND deleted_at IS NULL ORDER BY created_at, submission_id LIMIT 20
"""
# AA-1129 (P2): with the address each member was invited with (the latest accepted invitation; null for a member made by
# the seeder, the L1 console or the CIS account feed), and its place among the members of the same role (seq, 1-based,
# by join time) so the web never has to name a person by an id.
MEMBERS_SQL = """
SELECT m.member_id, m.role, m.status,
       row_number() OVER (PARTITION BY m.role ORDER BY m.created_at, m.member_id)::int AS seq,
       i.invitation_id, i.email_enc
  FROM crm.member m
  LEFT JOIN LATERAL (
        SELECT inv.invitation_id, inv.email_enc FROM crm.member_invitation inv
         WHERE inv.member_id = m.member_id AND inv.status = 'accepted'
         ORDER BY inv.accepted_at DESC LIMIT 1
       ) i ON true
 WHERE m.deleted_at IS NULL
 ORDER BY m.role, m.created_at, m.member_id
"""
ACTIVE_MEMBER_SQL = "SELECT 1 FROM crm.member WHERE member_id = $1 AND status = 'active' AND deleted_at IS NULL"
LOCK_TRIP_SQL = "SELECT stage, owner_member_id FROM crm.trip WHERE trip_id = $1 AND deleted_at IS NULL FOR UPDATE"
OWNER_SQL = "UPDATE crm.trip SET owner_member_id = $2 WHERE trip_id = $1"
OWNER_OF_SQL = "SELECT owner_member_id FROM crm.trip WHERE trip_id = $1 AND deleted_at IS NULL"
TASK_OWNER_SQL = """
UPDATE crm.task SET assignee_member_id = $2
 WHERE trip_id = $1 AND status = 'open' AND deleted_at IS NULL
   AND (assignee_member_id IS NULL OR assignee_member_id = $3)
"""
TASK_LOCK_SQL = "SELECT status, trip_id FROM crm.task WHERE task_id = $1 AND deleted_at IS NULL FOR UPDATE"
TASK_STATUS_SQL = """
UPDATE crm.task SET status = $2,
       done_at = CASE WHEN $2 = 'open' THEN NULL ELSE now() END,
       done_by = CASE WHEN $2 = 'open' THEN NULL ELSE $3 END
 WHERE task_id = $1
RETURNING task_id, kind, priority, assignee_member_id, status, due_at, done_at, created_at
"""
NOTE_INSERT_SQL = """
INSERT INTO crm.note (note_id, trip_id, kind, body_enc) VALUES ($1, $2, 'internal', $3) RETURNING created_at, created_by
"""
TRIP_EXISTS_SQL = "SELECT 1 FROM crm.trip WHERE trip_id = $1 AND deleted_at IS NULL"
TRIP_DATES_SQL = "SELECT start_date, end_date FROM crm.trip WHERE trip_id = $1 AND deleted_at IS NULL FOR UPDATE"
TRIP_EDITABLE = ("waiting_on", "title", "start_date", "end_date")

# The answers of a submission the trip page shows: everything except identity (name, e-mail, phone, companions are
# the party list, the message is a note).
SHOWN_ANSWERS = (
    "destinations",
    "month",
    "start_date",
    "end_date",
    "date_flex_days",
    "nights",
    "adults",
    "child_ages",
    "party_type",
    "budget_band",
    "trip_style",
    "preferred_channel",
    "heard_from",
    "consent_marketing",
    "locale",
)


def _iso(value: Any) -> str | None:
    return value.isoformat() if value is not None else None


def _id(value: Any) -> str | None:
    return str(value) if value is not None else None


@dataclass(frozen=True)
class BoardFilter:
    waiting_on: str | None = None
    owner: str = "anyone"  # anyone | me
    # AA-1070: "passport" = only the cards with a passport issue; "aa_cancelled" = only the trips on a departure AA
    # cancelled that the agent has not settled yet (crm-13, crm.aa_cancel_case); AA-1093: "aa_tour_retired" = only the
    # trips with an open "AA tour discontinued" flag (crm-063).
    issue: str | None = None

    def owner_id(self, ctx: TenantContext) -> uuid.UUID | None:
        return ctx.member_id if self.owner == "me" else None


async def board(ctx: TenantContext, vault: Vault, flt: BoardFilter) -> dict[str, Any]:
    owner = flt.owner_id(ctx)
    quiet_after = int(await ps.tenant_get(ctx.conn, ps.PIPELINE_QUIET_DAYS, ctx.tenant_id))
    rows = await ctx.conn.fetch(BOARD_SQL, [*BOARD_STAGES, *CLOSED_STAGES], flt.waiting_on, owner, PER_STAGE)
    stage_counts = {
        r["stage"]: r["n"]
        for r in await ctx.conn.fetch(STAGE_COUNTS_SQL, [*BOARD_STAGES, *CLOSED_STAGES], flt.waiting_on, owner)
    }
    waiting = {r["waiting_on"]: r["n"] for r in await ctx.conn.fetch(WAITING_COUNTS_SQL, list(BOARD_STAGES), owner)}
    cards: dict[str, list[dict[str, Any]]] = {s: [] for s in (*BOARD_STAGES, *CLOSED_STAGES)}
    for r in rows:
        name = None
        if r["lead_name_enc"] is not None:
            name = await vault.decrypt(
                "traveler", "display_name_enc", r["lead_traveler_id"], r["lead_name_enc"], tenant_id=ctx.tenant_id
            )
        cards[r["stage"]].append(
            {
                "trip_id": str(r["trip_id"]),
                "title": r["title"],
                "stage": r["stage"],
                "waiting_on": r["waiting_on"],
                "owner_member_id": _id(r["owner_member_id"]),
                "is_mine": r["owner_member_id"] == ctx.member_id,
                "lead_name": name,
                "companions": r["companions"],
                "party_adults": r["party_adults"],
                "children": r["children"],
                "month": _iso(r["month"]),
                "start_date": _iso(r["start_date"]),
                "nights": r["nights"],
                "budget_band": r["budget_band"],
                "lead_source": r["lead_source"],
                "next_due_at": _iso(r["next_due_at"]),
                "submissions": r["submissions"],
                "cancellation_pending": "cancellation_pending" in r.keys() and bool(r["cancellation_pending"]),
                "last_inquiry_at": _iso(r["last_inquiry_at"]),
                "stage_entered_at": _iso(r["stage_entered_at"]),
                "last_activity_at": _iso(r["last_activity_at"]),
                "quiet_days": r["quiet_days"],
                "quiet": r["quiet_days"] > quiet_after,
                "stage2_percent": r["s2"] if r["stage"] in ("inquiry", "qualifying") else None,
            }
        )
    # AA-1070 (crm-15): the passport check of the booked, pre-departure and travelling cards (computed, never stored).
    issues = await passport.issue_counts(
        ctx, vault, [uuid.UUID(c["trip_id"]) for s in passport.CHECK_STAGES for c in cards.get(s, [])]
    )
    for s in passport.CHECK_STAGES:
        for c in cards.get(s, []):
            c["passport_issues"] = issues.get(uuid.UUID(c["trip_id"]), 0)
    # AA-1070 (crm-13): the trips Adventure Asia's departure cancel left for the agent to settle.
    hit = await aa_cancel.flagged(ctx, [uuid.UUID(c["trip_id"]) for s in BOARD_STAGES for c in cards.get(s, [])])
    for s in BOARD_STAGES:
        for c in cards.get(s, []):
            c["aa_cancelled"] = uuid.UUID(c["trip_id"]) in hit
    # AA-1093 part 1: the trips that use an AA tour Adventure Asia no longer serves (crm-063, open flags).
    retired_hit = await tour_retired.flagged(
        ctx, [uuid.UUID(c["trip_id"]) for s in BOARD_STAGES for c in cards.get(s, [])]
    )
    for s in BOARD_STAGES:
        for c in cards.get(s, []):
            c["aa_tour_retired"] = uuid.UUID(c["trip_id"]) in retired_hit
    # AA-960 (R3 / R29): each card's tags (agency and system).
    tagged = await tag_service.of_many(ctx, "trip", [uuid.UUID(c["trip_id"]) for cs in cards.values() for c in cs])
    for cs in cards.values():
        for c in cs:
            c["tags"] = tagged.get(uuid.UUID(c["trip_id"]), [])
    if flt.issue == "passport":
        cards = {s: [c for c in cs if c.get("passport_issues")] for s, cs in cards.items()}
        stage_counts = {s: len(cs) for s, cs in cards.items()}
    elif flt.issue == "aa_cancelled":
        cards = {s: [c for c in cs if c.get("aa_cancelled")] for s, cs in cards.items()}
        stage_counts = {s: len(cs) for s, cs in cards.items()}
    elif flt.issue == "aa_tour_retired":
        cards = {s: [c for c in cs if c.get("aa_tour_retired")] for s, cs in cards.items()}
        stage_counts = {s: len(cs) for s, cs in cards.items()}
    if rows:
        # AA-937 (crm-006): the event names the travellers whose names the page showed (design §4.4).
        shown = tuple(dict.fromkeys(str(r["lead_traveler_id"]) for r in rows if r["lead_name_enc"] is not None))
        ctx.audit("list_view", "allowed", "pipeline", None, fields=("display_name",), reason="board", object_ids=shown)
    view = {
        "stages": [
            {
                "stage": s,
                "count": stage_counts.get(s, 0),
                "cards": cards[s],
                "truncated": stage_counts.get(s, 0) > len(cards[s]),
            }
            for s in BOARD_STAGES
        ],
        # Completed / lost / cancelled, newest activity first (the board's "Closed" group).
        "closed": {
            "count": sum(stage_counts.get(s, 0) for s in CLOSED_STAGES),
            "counts": {s: stage_counts.get(s, 0) for s in CLOSED_STAGES},
            "cards": sorted(
                (c for s in CLOSED_STAGES for c in cards[s]), key=lambda c: c["last_activity_at"] or "", reverse=True
            )[:PER_STAGE],
        },
        "waiting_on_counts": {w: waiting.get(w, 0) for w in WAITING_ON},
        "total": sum(waiting.values()),
        "filter": {"waiting_on": flt.waiting_on, "owner": flt.owner, "issue": flt.issue},
        # AA-1341: the numbers the page writes into its copy (crm-097 setting; the Stage 2 gate is crm-012's trigger).
        "quiet_after_days": quiet_after,
        "stage2_gate": STAGE2_GATE,
    }
    await pipeline_value.add_values(ctx, view, owner)  # AA-1331: USD values, owner and agent only
    return view


async def trip_detail(
    ctx: TenantContext, vault: Vault, trip_id: uuid.UUID, client_origin: str | None = None
) -> dict[str, Any]:
    """The trip page. ``client_origin``: the client host (the AA tour page link of ``aa_source``, AA-1089)."""
    trip = await ctx.conn.fetchrow(TRIP_SQL, trip_id)
    if trip is None:
        raise NotFound("trip_not_found")
    await ps.tenant_refresh(ctx.conn, ctx.tenant_id)  # AA-1341: the agency's own quiet days for _trip
    party = []
    for r in await ctx.conn.fetch(PARTY_SQL, trip_id):
        party.append(
            {
                "traveler_id": str(r["traveler_id"]),
                "role": r["role"],
                "display_name": await vault.decrypt(
                    "traveler", "display_name_enc", r["traveler_id"], r["display_name_enc"], tenant_id=ctx.tenant_id
                ),
                "preferred_channel": r["preferred_channel"],
                "has_email": r["has_email"],
                "has_phone": r["has_phone"],
            }
        )
    # AA-1070 (crm-15): each traveller's passport check against the trip (the status only, never the expiry).
    check = await passport.trip_view(ctx, vault, trip_id, trip["end_date"])
    statuses = {p["traveler_id"]: p["status"] for p in check["travellers"]}
    for p in party:
        p["passport"] = statuses.get(p["traveler_id"])
    notes = []
    for r in await ctx.conn.fetch(NOTES_SQL, trip_id):
        notes.append(
            {
                "note_id": str(r["note_id"]),
                "kind": r["kind"],
                "body": await vault.decrypt("note", "body_enc", r["note_id"], r["body_enc"]),
                "created_at": _iso(r["created_at"]),
                "created_by": r["created_by"],
            }
        )
    submissions = []
    for r in await ctx.conn.fetch(SUBMISSIONS_SQL, trip_id):
        answers: dict[str, Any] | None = None
        if r["payload_enc"] is not None:
            raw = json.loads(
                await vault.decrypt("form_submission", "payload_enc", r["submission_id"], r["payload_enc"])
            )
            answers = {k: raw.get(k) for k in SHOWN_ANSWERS}
        submissions.append(
            {
                "submission_id": str(r["submission_id"]),
                "outcome": r["outcome"],
                "status": r["status"],
                "created_at": _iso(r["created_at"]),
                "answers": answers,
            }
        )
    tasks = []
    for r in await ctx.conn.fetch(TASKS_SQL, trip_id):
        # AA-959: a custom task (a member's own, a workflow step's) carries its sealed title.
        blob = r.get("title_enc")
        title = await vault.decrypt("task", "title_enc", r["task_id"], blob) if blob else None
        tasks.append(_task(r, title))
    await _supplier_checklist(ctx, trip_id, tasks)
    link = await ctx.conn.fetchrow(STAGE2_LINK_SQL, trip_id)
    history = [
        {
            "from_stage": r["from_stage"],
            "to_stage": r["to_stage"],
            "reason_code": r["reason_code"],
            "at": _iso(r["at"]),
            "actor": r["created_by"],
            "history_id": str(r["history_id"]),
            "override_reason_code": r["override_reason_code"],
            "undo_of": _id(r["undo_of"]),
            "batch_id": _id(r["batch_id"]),
        }
        for r in await ctx.conn.fetch(HISTORY_SQL, trip_id)
    ]
    # Design §4.4: the party's names are shown, so the event names those travellers.
    ctx.audit(
        "view",
        "allowed",
        "trip",
        str(trip_id),
        fields=("display_name", "note_body", "submission_answers"),
        object_ids=tuple(dict.fromkeys(p["traveler_id"] for p in party))[:MAX_OBJECT_IDS],
    )
    return {
        "trip": _trip(trip, ctx),
        "party": party,
        "passport_check": {k: check[k] for k in ("valid_months", "valid_until_needed", "issues")},
        "tasks": tasks,
        "notes": notes,
        "history": history,
        "submissions": submissions,
        "allowed_moves": allowed_moves(trip["stage"]),
        "can_cancel": trip["stage"] in CANCELLABLE,
        # AA-1398 (crm-100): why Delete is refused (accounting records, a signature, an AA booking); the web offers
        # Cancel trip (or nothing, a closed trip stays) with the reason instead of a Delete that would answer 409.
        "delete_blockers": await trash.blockers(ctx, trip_id),
        "accounting_retention_years": accounting_years(),  # AA-1398: the period the reason names
        "cancellation": await cancellation.pending(ctx, trip_id),  # AA-957 (C12): pending until AA confirms
        "aa_cancel": await aa_cancel.trip_view(ctx, trip_id, trip["stage"]),  # AA-1070 (crm-13): the guided card
        "aa_tour_retired": await tour_retired.trip_view(ctx, trip_id),  # AA-1093: AA tours no longer served
        "aa_source": await trip_source.trip_view(ctx, trip_id, client_origin),  # AA-1089: the AA tour it came from
        "stage2_link": None
        if link is None
        else {
            "link_id": str(link["link_id"]),
            "status": link["status"],
            "sent_at": _iso(link["created_at"]),
            "expires_at": _iso(link["expires_at"]),
            "opened_at": _iso(link["first_opened_at"]),
            "submitted_at": _iso(link["submitted_at"]),
        },
    }


def _trip(r: Any, ctx: TenantContext) -> dict[str, Any]:
    return {
        "trip_id": str(r["trip_id"]),
        "title": r["title"],
        "stage": r["stage"],
        "stage_entered_at": _iso(r["stage_entered_at"]),
        "waiting_on": r["waiting_on"],
        "start_date": _iso(r["start_date"]),
        "end_date": _iso(r["end_date"]),
        "month": _iso(r["month"]),
        "date_flex_days": r["date_flex_days"],
        "nights": r["nights"],
        "destinations": list(r["destinations"] or ()),
        "party_adults": r["party_adults"],
        "party_child_ages": list(r["party_child_ages"] or ()),
        "party_type": r["party_type"],
        "budget_band": r["budget_band"],
        "trip_style": r["trip_style"],
        "owner_member_id": _id(r["owner_member_id"]),
        "is_mine": r["owner_member_id"] == ctx.member_id,
        "lead_source": r["lead_source"],
        "sales_partner_id": _id(r.get("sales_partner_id")),  # AA-1071 (crm-056)
        "lost_reason_code": r["lost_reason_code"],
        "last_inquiry_at": _iso(r["last_inquiry_at"]),
        "created_at": _iso(r["created_at"]),
        **_crm012(r, quiet_after_days(ctx.tenant_id)),
        "stage2_gate": STAGE2_GATE,  # AA-1341: the page reads the gate instead of its own copy
    }


def _crm012(r: Any, quiet_after: int) -> dict[str, Any]:
    """The crm-012 trip columns (AA-943); a row read before the S2 query change (``RETURNING *`` has them too)."""
    if "intake_completeness" not in r.keys():
        return {}
    raw = r["intake_completeness"]
    completeness = json.loads(raw) if isinstance(raw, str) else dict(raw or {})
    out: dict[str, Any] = {
        "intake_completeness": completeness,
        "cancel_reason_code": r["cancel_reason_code"],
        "last_activity_at": _iso(r["last_activity_at"]),
    }
    if "quiet_days" in r.keys():
        out["quiet_days"] = r["quiet_days"]
        out["quiet"] = r["quiet_days"] > quiet_after
        out["quiet_after_days"] = quiet_after
    if "cancellation_pending" in r.keys():  # AA-957: cancelled in the CRM, AA has not confirmed it yet
        out["cancellation_pending"] = bool(r["cancellation_pending"])
    return out


async def _supplier_checklist(ctx: TenantContext, trip_id: uuid.UUID, tasks: list[dict[str, Any]]) -> None:
    """AA-957 (C12 "agency suppliers get one task each"): ``crm.task`` keeps one open task per (trip, kind), so the
    cancel opens one ``cancel_with_suppliers`` task and the trip page lists each supplier on it as one checklist line
    (its confirmed lines still to cancel). The date rule closes the task once none is left."""
    from app.cancellation import SUPPLIER_LINES_SQL, SUPPLIER_TASK

    open_tasks = [k for k in tasks if k["kind"] == SUPPLIER_TASK and k["status"] == "open"]
    if not open_tasks:
        return
    suppliers: dict[str, dict[str, Any]] = {}
    for r in await ctx.conn.fetch(SUPPLIER_LINES_SQL, trip_id, 200):
        entry = suppliers.setdefault(
            str(r["agency_supplier_id"]),
            {"agency_supplier_id": str(r["agency_supplier_id"]), "supplier_name": r["supplier_name"], "lines": []},
        )
        entry["lines"].append(
            {"booking_line_id": str(r["booking_line_id"]), "title": r["title"], "confirmation_no": r["confirmation_no"]}
        )
    for k in open_tasks:
        k["checklist"] = list(suppliers.values())


def _task(r: Any, title: str | None = None) -> dict[str, Any]:
    keys = r.keys() if hasattr(r, "keys") else ()
    return {
        "task_id": str(r["task_id"]),
        "kind": r["kind"],
        "title": title,
        "workflow_run_id": _id(r["workflow_run_id"]) if "workflow_run_id" in keys else None,
        "due_anchor": r["due_anchor"] if "due_anchor" in keys else None,
        "due_offset_days": r["due_offset_days"] if "due_offset_days" in keys else None,
        "priority": r["priority"],
        "assignee_member_id": _id(r["assignee_member_id"]),
        "status": r["status"],
        "due_at": _iso(r["due_at"]),
        "done_at": _iso(r["done_at"]),
        "created_at": _iso(r["created_at"]),
    }


async def move_stage(
    ctx: TenantContext,
    trip_id: uuid.UUID,
    to: str,
    *,
    lost_reason: str | None,
    undo: bool = False,
    override_reason: str | None = None,
    vault: Vault | None = None,
) -> dict[str, Any]:
    """One move from the stage menu (:func:`app.stages.move`). ``undo``: the Slice 1 web's reopen flag (lost ->
    inquiry with reason ``undo``); a real Undo is ``POST /trips/{id}/stage/undo``."""
    return await stages.move(
        ctx, trip_id, to, lost_reason=lost_reason, override_reason=override_reason, vault=vault, reopen=undo
    )


async def trip_owner(ctx: TenantContext, trip_id: uuid.UUID) -> uuid.UUID | None:
    """The trip's owner (404 for an unknown trip): the assistant's ASSIGNED rule reads it."""
    row = await ctx.conn.fetchrow(OWNER_OF_SQL, trip_id)
    if row is None:
        raise NotFound("trip_not_found")
    return row["owner_member_id"]


async def assign(ctx: TenantContext, trip_id: uuid.UUID, member_id: uuid.UUID | None) -> dict[str, Any]:
    current = await ctx.conn.fetchrow(LOCK_TRIP_SQL, trip_id)
    if current is None:
        raise NotFound("trip_not_found")
    taking = member_id == ctx.member_id and current["owner_member_id"] is None
    if not taking:
        # Design §4.6 / R8: reassigning is the owner's; anyone may take an unassigned trip.
        require(ctx, Action.REASSIGN, object_kind="trip", object_id=str(trip_id))
    if member_id is not None and not await ctx.conn.fetchval(ACTIVE_MEMBER_SQL, member_id):
        raise Invalid("invalid_member", "an active member of this agency")
    await ctx.conn.execute(OWNER_SQL, trip_id, member_id)
    await ctx.conn.execute(TASK_OWNER_SQL, trip_id, member_id, current["owner_member_id"])
    ctx.audit("assign", "allowed", "trip", str(trip_id), fields=("owner_member_id",))
    return {"trip_id": str(trip_id), "owner_member_id": _id(member_id), "is_mine": member_id == ctx.member_id}


async def update_trip(
    ctx: TenantContext, trip_id: uuid.UUID, changes: dict[str, Any], vault: Vault | None = None
) -> dict[str, Any]:
    """Waiting on, title, and (AA-937) the start / end dates. A changed start date recomputes the party's age bands
    (R32, :mod:`app.travellers.age_bands`; needs ``vault``); any other change leaves them alone."""
    sets: list[str] = []
    args: list[Any] = [trip_id]
    before = None
    if "start_date" in changes or "end_date" in changes:
        before = await ctx.conn.fetchrow(TRIP_DATES_SQL, trip_id)
        if before is None:
            raise NotFound("trip_not_found")
        # S262 round 3 (C12 §2.7): the dates of a cancelled trip are history (the date rule, prep packs and reports
        # read them), so they no longer change.
        await cancellation.ensure_not_cancelled(ctx, trip_id, "its dates no longer change")
        for name in ("start_date", "end_date"):
            if name in changes:
                value = changes[name]
                if value is not None and not isinstance(value, dt.date):
                    raise Invalid(f"invalid_{name}", "an ISO date")
                args.append(value)
                sets.append(f"{name} = ${len(args)}")
        start = changes.get("start_date", before["start_date"])
        end = changes.get("end_date", before["end_date"])
        if start is not None and end is not None and end < start:
            raise Invalid("invalid_dates", "the end date is before the start date")
    if "waiting_on" in changes:
        if changes["waiting_on"] not in WAITING_ON:
            raise Invalid("invalid_waiting_on", "agency, client, aa, supplier or none")
        args.append(changes["waiting_on"])
        sets.append(f"waiting_on = ${len(args)}")
    if "title" in changes:
        title = stage1.clean_text(changes["title"], MAX_TITLE) if isinstance(changes["title"], str) else None
        if not title:
            raise Invalid("invalid_title", f"1 to {MAX_TITLE} characters")
        args.append(title)
        sets.append(f"title = ${len(args)}")
    if not sets:
        raise Invalid("nothing_to_change")
    row = await ctx.conn.fetchrow(
        f"UPDATE crm.trip SET {', '.join(sets)} WHERE trip_id = $1 AND deleted_at IS NULL RETURNING *",  # noqa: S608
        *args,
    )
    if row is None:
        raise NotFound("trip_not_found")
    ctx.audit(
        "update",
        "allowed",
        "trip",
        str(trip_id),
        fields=tuple(sorted(k for k in changes if k in TRIP_EDITABLE)),
    )
    if before is not None and "start_date" in changes and changes["start_date"] != before["start_date"]:
        if vault is None:
            raise RuntimeError("a start date change needs the vault (age bands)")
        await age_bands.recompute_for_trip(ctx, vault, trip_id, changes["start_date"])
    if before is not None:
        from app.workflows import tasks as workflow_tasks

        await workflow_tasks.redate(ctx)  # AA-959 (R20): tasks due relative to the trip's dates follow them
    await ps.tenant_refresh(ctx.conn, ctx.tenant_id)  # AA-1341: the agency's own quiet days for _trip
    return _trip(row, ctx)


async def add_note(ctx: TenantContext, vault: Vault, trip_id: uuid.UUID, body: str) -> dict[str, Any]:
    text = stage1.clean_text(body, MAX_NOTE) if isinstance(body, str) else None
    if not text:
        raise Invalid("invalid_note", f"1 to {MAX_NOTE} characters")
    if not await ctx.conn.fetchval(TRIP_EXISTS_SQL, trip_id):
        raise NotFound("trip_not_found")
    note_id = uuid.uuid4()
    row = await ctx.conn.fetchrow(
        NOTE_INSERT_SQL, note_id, trip_id, await vault.encrypt("note", "body_enc", note_id, text)
    )
    ctx.audit("create", "allowed", "note", str(note_id))
    await touch(ctx, trip_id)
    return {
        "note_id": str(note_id),
        "kind": "internal",
        "body": text,
        "created_at": _iso(row["created_at"]),
        "created_by": row["created_by"],
    }


async def set_task_status(ctx: TenantContext, task_id: uuid.UUID, status: str) -> dict[str, Any]:
    if status not in TASK_STATUSES:
        raise Invalid("invalid_status", "open, done or skipped")
    task = await ctx.conn.fetchrow(TASK_LOCK_SQL, task_id)
    if task is None:
        raise NotFound("task_not_found")
    current = task["status"]
    if current == status:
        raise Conflict("already_in_status")
    try:
        async with ctx.conn.transaction():
            row = await ctx.conn.fetchrow(TASK_STATUS_SQL, task_id, status, f"member:{ctx.member_id}")
    except asyncpg.CheckViolationError:
        raise Conflict("transition_not_allowed") from None
    ctx.audit("update", "allowed", "task", str(task_id), fields=("status",))
    if task["trip_id"] is not None:
        await touch(ctx, task["trip_id"])
    return _task(row)


def display_name(email: str | None) -> str | None:
    """A member's name in the agency's menus: the part of their invitation address before the "@" ("lan.nguyen"), never
    the full address (the owner's Team page shows that one)."""
    local = (email or "").partition("@")[0].strip()
    return local[:64] or None


async def members(ctx: TenantContext, vault: Vault) -> list[dict[str, Any]]:
    """The agency's members for the assign menus, filters and labels (every role, ``MEMBERS_LIST``). AA-1129 (P2, S283
    audit rows 8 and 15): each carries ``display_name`` (:func:`display_name` of the invitation address, opened by the
    vault; one ``list_view`` event naming the members whose address was opened) and ``seq``, its place among the
    members of its role, so a member with no invitation reads "Agent 2", never a bare id."""
    rows = await ctx.conn.fetch(MEMBERS_SQL)
    out, opened = [], []
    for r in rows:
        name = None
        if r["email_enc"] is not None:
            name = display_name(
                await vault.decrypt(
                    "member_invitation", "email_enc", r["invitation_id"], bytes(r["email_enc"]), tenant_id=ctx.tenant_id
                )
            )
            opened.append(str(r["member_id"]))
        out.append(
            {
                "member_id": str(r["member_id"]),
                "role": r["role"],
                "status": r["status"],
                "is_me": r["member_id"] == ctx.member_id,
                "display_name": name,
                "seq": int(r["seq"]),
            }
        )
    if opened:
        ctx.audit(
            "list_view",
            "allowed",
            "member",
            None,
            fields=("email_enc",),
            reason="members",
            object_ids=tuple(opened)[:MAX_OBJECT_IDS],
        )
    return out
