"""Reading ``booking.b2b.v1`` ``GET /terms`` (AA-1188; contract 1.3, 1.7 ``PaymentTerms.scope``, 1.12 ``quote_rules``),
split out of :mod:`app.booking.contract` (file size) like :mod:`app.booking.invoice_contract`; the same tolerant
reader rules."""

from __future__ import annotations

import re
from typing import Any

from app.booking.contract import ContractError, _count_or_none, _day, _obj, _str

# ── AA-1188: GET /terms (contract 1.3, 1.7 PaymentTerms.scope, 1.12 quote_rules) ─────────────────────────────────────
_PCT_TEXT = re.compile(r"^\d+(\.\d{1,2})?$")
_CLAUSE_CODE = re.compile(r"^[a-z][a-z0-9_]{0,39}$")
TERMS_SCOPES = frozenset({"agency_tour", "tour", "agency", "default"})
MAX_CLAUSES = 50  # technical-constant: a bound on what the reader accepts from Booking, not a business rule
MAX_TIERS = 20  # technical-constant: booking.b2b.v1 CancellationPolicy.tiers maxItems


def _int_in(data: dict[str, Any], key: str, low: int, high: int) -> int:
    value = data.get(key)
    if not isinstance(value, int) or isinstance(value, bool) or not low <= value <= high:
        raise ContractError(f"{key} is missing or malformed")
    return value


def _payment(value: Any) -> dict[str, Any] | None:
    if value is None:
        return None
    pay = _obj(value, "payment")
    scope = pay.get("scope")
    if scope is not None and scope not in TERMS_SCOPES:
        raise ContractError("payment.scope is unknown")
    return {
        "deposit_pct": _str(pay, "deposit_pct", _PCT_TEXT),
        "balance_days_before_departure": _int_in(pay, "balance_days_before_departure", 0, 3650),
        "settlement_due_days": _int_in(pay, "settlement_due_days", 0, 3650),
        "scope": scope,
    }


def _cancellation(value: Any) -> list[dict[str, Any]] | None:
    """The default policy's fee tiers, the largest ``min_days`` first (None: no approved policy in force)."""
    if value is None:
        return None
    tiers = _obj(value, "cancellation_policy").get("tiers")
    if not isinstance(tiers, list) or not 1 <= len(tiers) <= MAX_TIERS:
        raise ContractError("cancellation_policy.tiers is malformed")
    out = [
        {"min_days": _int_in(t, "min_days", 0, 730), "fee_pct": _str(t, "fee_pct", _PCT_TEXT)}
        for t in (_obj(x, "tier") for x in tiers)
    ]
    return sorted(out, key=lambda t: t["min_days"], reverse=True)


def _clause(value: Any) -> dict[str, Any]:
    clause = _obj(value, "clause")
    title, body = clause.get("title"), clause.get("body")
    if not isinstance(title, str) or not 1 <= len(title) <= 120:
        raise ContractError("clause.title is malformed")
    if not isinstance(body, str) or not 1 <= len(body) <= 4000:
        raise ContractError("clause.body is malformed")
    free = clause.get("free_cancel_days")
    if free is not None:
        free = _int_in(clause, "free_cancel_days", 0, 3650)
    return {
        "code": _str(clause, "code", _CLAUSE_CODE),
        "title": title,
        "body": body,
        "free_cancel_days": free,
        "version": _int_in(clause, "version", 1, 10_000),
    }


def _quote_rules(value: Any) -> dict[str, Any] | None:
    """1.12: None when absent (a 1.11 Booking) or null (a policy value without an approved version). 1.14 (AA-1356,
    PR-33 R1: AA tours are private, FIT): ``group_on_request_min_pax`` is null (no party size is quoted on request);
    a 1.12 / 1.13 Booking may still send a number, read the same way."""
    if value is None:
        return None
    rules = _obj(value, "quote_rules")
    bands = _obj(rules.get("age_bands"), "quote_rules.age_bands")
    child, infant = _int_in(bands, "child_age_max", 2, 17), _int_in(bands, "infant_age_max", 0, 4)
    if infant >= child:
        raise ContractError("quote_rules.age_bands: infant_age_max is not below child_age_max")
    return {
        "quote_validity_days": _int_in(rules, "quote_validity_days", 1, 365),
        "group_on_request_min_pax": _count_or_none(rules, "group_on_request_min_pax"),
        "age_bands": {"child_age_max": child, "infant_age_max": infant},
    }


def partner_terms(data: Any) -> dict[str, Any]:
    """The agency's terms with AA (``PartnerTerms``) as the CRM shows them: payment terms, the default cancellation
    fee tiers, AA's approved clauses, the quote rules (1.12) and whether holds are paused for overdue invoices. The
    credit amounts are not read (the CRM's AA invoices page shows them). A field the CRM shows that breaks the
    contract fails the whole answer (nothing half-shown)."""
    body = _obj(data, "terms")
    credit = _obj(body.get("credit"), "credit")
    paused = credit.get("holds_paused")
    if not isinstance(paused, bool):
        raise ContractError("credit.holds_paused is not a boolean")
    clauses = body.get("clauses")
    if not isinstance(clauses, list) or len(clauses) > MAX_CLAUSES:
        raise ContractError("clauses is malformed")
    return {
        "as_of": _day(body.get("as_of"), "as_of").isoformat(),
        "payment": _payment(body.get("payment")),
        "cancellation_tiers": _cancellation(body.get("cancellation_policy")),
        "clauses": [_clause(c) for c in clauses],
        "quote_rules": _quote_rules(body.get("quote_rules")),
        "holds_paused": paused,
    }
