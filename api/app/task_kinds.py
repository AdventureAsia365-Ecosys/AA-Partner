"""The codes the trip page words (AA-957): every ``crm.task`` kind and every ``crm.trip_stage_history`` reason the API
writes.

The database keeps both as bare codes (crm-005 ``task_kind_chk``, crm-012 ``trip_stage_history_reason_chk``: no free
text), and the web turns each one into a sentence (``task.<kind>``, ``reason.<code>`` in ``web/lib/i18n*.ts``). A code
the web cannot word shows raw on the trip page ("stage3_due_t21", "deposit_paid -> Booked"). So this file is the list
both sides check against:

- ``tests/unit/test_task_kinds.py`` reads the API source and fails when a module writes a kind or a reason that is not
  listed here (or one listed here is no longer written);
- ``web/tests/tripCodes.test.ts`` reads this file and fails when a listed code has no EN or VI label.

Adding a task kind or a stage reason = one line here + its two labels in the web. AA-959: the workflow library's
kinds (``app/workflows/model.py``, ``*_TASK``) are listed here like every other module's.
"""

from __future__ import annotations

# Every kind a module inserts into crm.task.
TASK_KINDS: frozenset[str] = frozenset(
    {
        "aa_cancel_failed",
        "aa_confirm_failed",
        "aa_departure_cancelled",
        "aa_hold_expired",
        "aa_incident",
        "aa_line_declined",
        "aa_lines_failed",
        "aa_price_rose",
        "aa_tour_discontinued",
        "add_commission",
        "agency_flight_due",
        "agency_insurance_due",
        "agency_line_due",
        "agency_visa_due",
        "call_scheduled",
        "call_slot_taken",
        "cancel_refund_review",
        "cancel_with_suppliers",
        "client_birthday",
        "collect_deposit",
        "commission_overdue",
        "confirm_arrival_flight",
        "confirm_supplier_bookings",
        "date_rule_gate_unmet",
        "discount_approval",
        "follow_up_quiet_client",
        "get_planning_info",
        "invoice_overdue",
        "ops_release_incomplete",
        "passport_expiring",
        "passport_invalid_for_trip",
        "payment_review",
        "payment_unfulfillable",
        "proposal_change_request",
        "proposal_follow_up",
        "proposal_hold_problem",
        "reply_client_message",
        "reply_inquiry",
        "request_review",
        "return_date_missing",
        "send_pre_travel_pack",
        "stage3_due_t21",
        "trip_anniversary",
        "verify_transfer",
        "visa_deadline_overdue",
    }
)

# AA-959: the custom-task family (a member's own task, a workflow's create-task step): kind custom_<hex>, worded by
# its sealed title (crm-038 task_title_chk), never by a label.
TASK_KIND_PREFIXES: tuple[str, ...] = ("custom_",)

# Every whole reason code a stage move writes into crm.trip_stage_history.
STAGE_REASONS: frozenset[str] = frozenset(
    {
        "aa_rebook",
        "agent_created",  # AA-1262: a trip a member created (POST /trips)
        "agent_move",
        "bulk_move",
        "date_rule",
        "date_rule_gate_unmet",
        "deposit_paid",
        "import",
        "intake",
        "undo",
        "web_booking",
    }
)

# Reason families: ``lost_<lost reason>`` (app.pipeline.LOST_REASONS) and ``cancel_<cancel reason>``
# (app.stages.CANCEL_REASONS); the web words the family and labels the inner code (``cancel.<code>``).
STAGE_REASON_PREFIXES: tuple[str, ...] = ("lost_", "cancel_")
