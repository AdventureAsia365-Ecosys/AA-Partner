"""AA-947 test doubles: an in-memory AA-Booking ``booking.b2b.v1`` and a CIS ``catalog.http.v1`` behind the
:mod:`app.cis.http` transport shape, plus the aa-m2m token endpoint. Synthetic data only (no real product, price or
person). Shared by the unit and the integration tests."""

from __future__ import annotations

import json
import urllib.parse
import uuid
from collections import Counter
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

from app.auth.pilot_fence import PilotFence
from app.booking.client import BookingClient, BookingConfig
from app.catalog.client import CatalogConfig
from app.catalog.currencies import EnabledCurrencies
from app.cis.http import HttpError, HttpResponse
from app.cis.m2m import M2mCredentials, TokenProvider


def _in_two_days() -> str:
    """A quote / hold expiry relative to now: a fixed date made every AA item stale once it passed (S252)."""
    return (datetime.now(UTC) + timedelta(days=2)).replace(microsecond=0).isoformat()


TOKEN_URL = "https://m2m.local.test/oauth2/token"
BOOKING_URL = "https://booking.local.test"
CIS_URL = "https://cis.local.test"
HASH = "a" * 64


def _seats(line: dict[str, Any]) -> int:
    pax = line.get("pax") or {}
    return int(pax.get("adult", 0)) + int(pax.get("child", 0))  # infants take no seat (Booking's rule)


def _resp(status: int, body: Any = None, headers: Mapping[str, str] | None = None) -> HttpResponse:
    raw = b"" if body is None else json.dumps(body).encode()
    return HttpResponse(status, raw, dict(headers or {}))


@dataclass
class FakeBooking:
    """Booking as the CRM sees it. ``down``: every call fails (no HTTP answer). ``lose_next_answer``: the next write
    is done in Booking but its answer is lost (a timeout after the commit), so the CRM must retry with the same
    Idempotency-Key and get the same hold / booking back. ``on_hold``: awaited once while a new hold call is on its
    way (after Booking made the hold, before the CRM gets the answer), to race another sync run against it. Calls
    made while ``down`` count under ``calls["down"]``."""

    down: bool = False
    lose_next_answer: bool = False
    b2b_price: str = "1000.00"
    currency_rate: str = "1"
    from_price: str | None = "800.00"
    availability: str = "available"
    per_night: bool = False  # b2b_price is a night's price: a quote line costs it times its nights (1 when absent)
    hold_refusal: str | None = None
    # AA-950: a quote answers every line (the hold set of a proposal version quotes all its AA items at once);
    # ``line_availability`` overrides ``availability`` per line_ref; ``hold_expires_in`` sets a new hold's expiry.
    line_availability: dict[str, str] = field(default_factory=dict)
    hold_expires_in: timedelta | None = None
    # AA-950 fix round 2: Booking's own rules for one proposal version (``strict_version_set``): a used
    # Idempotency-Key with another quote is 422 ``invalid``; one active set per (proposal_ref, version): the same quote
    # returns it, another quote is 422 ``invalid`` until it is released. ``lose_next_hold_answer``: the next
    # ``POST /holds`` is made but its answer is lost (a timeout after Booking's commit).
    strict_version_set: bool = False
    lose_next_hold_answer: bool = False
    hold_meta: dict[str, tuple[str, str, Any]] = field(default_factory=dict)
    # AA-1359: hold_id -> the provisional hash a final quote replaced (Booking still confirms with it, D4b = C).
    replaced_hash: dict[str, str] = field(default_factory=dict)
    # AA-950 fix round 3: ``lose_next_release_answer``: the next ``DELETE /holds/{id}`` is done but its answer is lost;
    # ``fail_next_release``: the next one fails before Booking released anything (a 5xx). ``seat_capacity``: seats
    # per line_ref (a departure's capacity, simplified to one line): a quote answers ``sold_out`` when the seats asked
    # do not fit beside the live holds (``quote_excludes_own_hold``: the version's own live hold is left out, as
    # AA-Booking's quote does since AA-950), a hold refuses ``sold_out`` counting every live hold. ``on_quote``:
    # awaited once after a quote was made, before the CRM gets it.
    lose_next_release_answer: bool = False
    fail_next_release: bool = False
    seat_capacity: dict[str, int] = field(default_factory=dict)
    quote_excludes_own_hold: bool = True
    quote_seats: dict[str, dict[str, int]] = field(default_factory=dict)
    on_quote: Callable[[], Awaitable[None]] | None = None
    # AA-950 fix round 5: ``on_release``: awaited once after a ``DELETE /holds/{id}`` was done, before the CRM gets
    # the answer (e.g. the process dies between the release and ``POST /holds``).
    on_release: Callable[[], Awaitable[None]] | None = None
    confirm_line_status: str = "on_request"
    # AA-952 (contract 1.2): a hold answer carries the quote it holds (``price_hash``, ``currency``, ``fx``, each line's
    # ``b2b_price``) unless ``hold_quote_fields`` is False (a Booking still on 1.1). ``confirm_refusal``: the next
    # confirms answer this contract error. A confirm checks the hold (expired / released: 410 ``hold_expired``) and
    # the presented hash, and answers every line of the hold.
    hold_quote_fields: bool = True
    confirm_refusal: str | None = None
    quote_answers: dict[str, dict[str, Any]] = field(default_factory=dict)
    confirm_keys: list[str] = field(default_factory=list)  # the Idempotency-Key of every confirm call
    # AA-952 slice 4: ``POST /holds/{id}/extend`` adds ``extend_by`` once per hold; the keys of every extend call.
    extend_by: timedelta = timedelta(hours=72)
    extend_keys: list[str] = field(default_factory=list)
    # AA-1355 (contract 1.20): a final quote keeps the hold at the new price until this time (and moves expires_at).
    kept_until: str = field(default_factory=lambda: (datetime.now(UTC) + timedelta(hours=48)).replace(microsecond=0)
                            .isoformat())  # fmt: skip
    # AA-957 (C12): ``POST /bookings/{id}/cancel``: the fee is ``cancel_fee_pct`` of the held lines' b2b total (the
    # quote currency); ``cancel_refusal`` answers that contract error instead; a repeat returns the stored cancellation
    # (Booking's rule, any key); a dry run changes nothing. ``cancel_keys``: the Idempotency-Key of every cancel call.
    cancel_fee_pct: str = "25"
    cancel_refusal: str | None = None
    cancellations: dict[str, dict[str, Any]] = field(default_factory=dict)
    cancel_keys: list[str] = field(default_factory=list)
    # AA-1030 (contract 1.4): ``GET /tariff`` answers :func:`tariff_body` (or ``format=csv`` a two-line file) unless
    # ``tariff_refusal`` names a contract error to answer instead (``unknown_partner``: no partner row or suspended).
    tariff_refusal: str | None = None
    tier_code: str = "silver"
    # S270: ``GET /fx-rates`` answers an approved rate for each of ``fx_currencies`` (no AUD, like Dev on 05/11/2026).
    fx_currencies: tuple[str, ...] = ("EUR", "GBP", "SGD", "VND", "THB")
    # AA-1068 (contract 1.5): ``GET /invoices`` pages ``agency_invoices`` (summaries), ``GET /invoices/{number}``
    # answers ``invoice_details[number]`` (404 ``invoice_not_found`` otherwise), ``GET /billing-status`` answers
    # ``billing`` (an ``ok`` agency by default).
    agency_invoices: list[dict[str, Any]] = field(default_factory=list)
    invoice_details: dict[str, dict[str, Any]] = field(default_factory=dict)
    billing: dict[str, Any] = field(
        default_factory=lambda: {"status": "ok", "holds_paused": False, "overdue_invoices": 0,
                                 "oldest_overdue_days": 0, "overdue_amount": [], "warn_after_days": 7,
                                 "suspend_after_days": 30, "paid_through": None}
    )  # fmt: skip
    # AA-1072: the one product ``GET /products`` lists and the start of the one departure ``GET /departures`` lists.
    product_source_id: str = "T-100"
    # AA-1456 (1.24): the product's price_options (None = the key is absent, as from a 1.23 Booking).
    price_options: list[dict[str, Any]] | None = None
    # AA-1471 (1.25): the simulated_label of the product and of every quote line (None = the key is absent, 1.24).
    simulated_label: str | None = None
    departure_start: str = "2026-12-01"
    calls: Counter[str] = field(default_factory=Counter)
    holds: dict[str, dict[str, Any]] = field(default_factory=dict)
    hold_keys: dict[str, str] = field(default_factory=dict)
    bookings: dict[str, dict[str, Any]] = field(default_factory=dict)
    events: list[dict[str, Any]] = field(default_factory=list)
    tenants: list[str] = field(default_factory=list)
    quotes: int = 0
    on_hold: Callable[[], Awaitable[None]] | None = None
    # AA-1357 (1.15): the supplier_request each quoted line carries when the request asks request_suppliers.
    supplier_request: dict[str, Any] | None = None
    quote_requests: list[dict[str, Any]] = field(default_factory=list)
    # AA-1358: how a new hold holds a line, overriding the quote's answer (a room the quote answered available that
    # Booking holds on request because its allotment was used up in between).
    hold_line_status: dict[str, str] = field(default_factory=dict)

    async def __call__(
        self, method: str, url: str, headers: Mapping[str, str], body: bytes | None, timeout_s: float
    ) -> HttpResponse:
        if url == TOKEN_URL:
            return _resp(200, {"access_token": "tok", "token_type": "Bearer", "expires_in": 3600})
        if self.down:
            self.calls["down"] += 1
            raise HttpError("timeout")
        parsed = urllib.parse.urlsplit(url)
        path = parsed.path.removeprefix("/booking/b2b/v1")
        query = dict(urllib.parse.parse_qsl(parsed.query))
        data = json.loads(body) if body else None
        self.tenants.append(headers.get("X-AA-Tenant-Id", ""))
        key = f"{method} {path.split('/')[1] if '/' in path else path}"
        self.calls[key] += 1
        if self.fail_next_release and method == "DELETE":
            self.fail_next_release = False
            raise HttpError("timeout")  # Booking released nothing
        answer = self._route(method, path, query, data, headers.get("Idempotency-Key"))
        if self.on_quote is not None and method == "POST" and path == "/quotes":
            hook, self.on_quote = self.on_quote, None
            await hook()
        if self.on_release is not None and method == "DELETE":
            hook, self.on_release = self.on_release, None
            await hook()
        if self.lose_next_release_answer and method == "DELETE":
            self.lose_next_release_answer = False
            raise HttpError("timeout")  # released, the answer lost
        if self.on_hold is not None and method == "POST" and path == "/holds":
            hook, self.on_hold = self.on_hold, None
            await hook()
        if self.lose_next_hold_answer and method == "POST" and path == "/holds":
            self.lose_next_hold_answer = False
            raise HttpError("timeout")
        if self.lose_next_answer and method != "GET":
            self.lose_next_answer = False
            raise HttpError("timeout")
        return answer

    def _live(self, hold_id: str) -> bool:
        h = self.holds[hold_id]
        return h["status"] == "active" and datetime.fromisoformat(h["expires_at"]) > datetime.now(UTC)

    def held_seats(self, line_ref: str, *, exclude: tuple[str, Any] | None = None) -> int:
        """Seats of ``line_ref`` taken by live holds, leaving out the holds of ``exclude`` (proposal_ref, version)."""
        return sum(
            self.quote_seats.get(meta[0], {}).get(line_ref, 0)
            for hid, meta in self.hold_meta.items()
            if self._live(hid) and (exclude is None or (meta[1], meta[2]) != exclude)
        )

    def _quote_availability(self, data: Any, line: dict[str, Any]) -> str:
        ref = line["line_ref"]
        answer = self.line_availability.get(ref, self.availability)
        cap = self.seat_capacity.get(ref)
        if cap is not None:
            own = (data["proposal_ref"], data.get("proposal_version")) if self.quote_excludes_own_hold else None
            if _seats(line) > cap - self.held_seats(ref, exclude=own):
                return "sold_out"
        return answer

    def _route(self, method: str, path: str, query: dict[str, str], data: Any, key: str | None) -> HttpResponse:
        if method == "POST" and path == "/quotes":
            self.quotes += 1
            self.quote_requests.append(data)
            answered = []
            for line in data["lines"]:
                price = self.b2b_price
                if self.per_night:
                    price = str(Decimal(self.b2b_price) * int(line.get("nights") or 1))
                answered.append({"line_ref": line["line_ref"],
                                 "b2b_price": {"amount": price, "currency": data["currency"]}, "unit": "per_line",
                                 "availability": self._quote_availability(data, line),
                                 "departure_id": None})  # fmt: skip
                if data.get("request_suppliers") and self.supplier_request is not None:
                    answered[-1]["supplier_request"] = self.supplier_request
                if self.simulated_label is not None:
                    answered[-1]["simulated_label"] = self.simulated_label
            self.quote_seats[f"q{self.quotes}"] = {line["line_ref"]: _seats(line) for line in data["lines"]}
            total = str(sum(Decimal(a["b2b_price"]["amount"]) for a in answered))
            self.quote_answers[f"q{self.quotes}"] = answer = {
                "quote_id": f"q{self.quotes}",
                "currency": data["currency"],
                "fx": {"base_currency": "USD", "quote_currency": data["currency"], "rate_per_usd": self.currency_rate,
                       "rate_date": "2026-10-25", "source": "test"},
                "valid_until": _in_two_days(),
                "price_hash": HASH[:-1] + str(self.quotes % 10),
                "lines": answered,
                "total_b2b_price": {"amount": total, "currency": data["currency"]},
                "x_future_field": True,
            }  # fmt: skip
            return _resp(201, answer)
        if method == "GET" and path == "/tariff":
            if self.tariff_refusal:
                status = {"unknown_partner": 403, "forbidden": 403, "invalid": 422}.get(self.tariff_refusal, 409)
                return _resp(status, {"error": self.tariff_refusal, "message": "booking-side detail"})
            currency = query.get("currency", "USD")
            if query.get("format") == "csv":
                name = f"aa-tariff-invented-agency-{currency.lower()}-2031-01-05.csv"
                return HttpResponse(200, tariff_csv(currency),
                                    {"content-type": "text/csv; charset=utf-8",
                                     "content-disposition": f'attachment; filename="{name}"'})  # fmt: skip
            return _resp(200, tariff_body(currency, tier=self.tier_code, source_id=query.get("source_id")))
        if method == "GET" and path == "/terms":  # AA-1188 (contract 1.3 + 1.12 quote_rules)
            if self.tariff_refusal:
                status = {"unknown_partner": 403, "forbidden": 403}.get(self.tariff_refusal, 409)
                return _resp(status, {"error": self.tariff_refusal, "message": "booking-side detail"})
            return _resp(200, terms_body())
        if method == "GET" and path == "/invoices":
            limit, offset = int(query.get("limit", "50")), int(query.get("offset", "0"))
            items = self.agency_invoices[offset : offset + limit]
            return _resp(200, {"items": items, "total": len(self.agency_invoices), "limit": limit, "offset": offset})
        if method == "GET" and path.startswith("/invoices/"):
            detail = self.invoice_details.get(urllib.parse.unquote(path.removeprefix("/invoices/")))
            if detail is None:
                return _resp(404, {"error": "invoice_not_found", "message": "booking-side detail"})
            return _resp(200, detail)
        if method == "GET" and path == "/billing-status":
            return _resp(200, self.billing)
        if method == "GET" and path == "/fx-rates":
            rates = [{"currency": c, "rate_per_usd": "1.5", "as_of": "2031-01-01", "source": "invented"}
                     for c in self.fx_currencies]  # fmt: skip
            return _resp(200, {"date": query["date"], "base_currency": "USD", "rates": rates})
        if method == "GET" and path == "/price-parity":
            amount = {"amount": self.from_price, "currency": query["currency"]} if self.from_price else None
            return _resp(200, {"tour": {"source_system": "cis", "source_id": query["source_id"]},
                               "currency": query["currency"], "from_price": amount,
                               "basis": "per_person_2pax_low_season"})  # fmt: skip
        if method == "POST" and path == "/holds":
            if self.hold_refusal:
                return _resp(409 if self.hold_refusal == "price_changed" else 422,
                             {"error": self.hold_refusal, "message": "refused"})  # fmt: skip
            if key in self.hold_keys:
                used = self.hold_keys[key]
                if self.strict_version_set and self.hold_meta[used][0] != data["quote_id"]:
                    return _resp(422, {"error": "invalid", "message": "Idempotency-Key used for another request"})
                return _resp(201, self.holds[used])
            if self.strict_version_set:
                for hid, (quote_id, ref, version) in self.hold_meta.items():
                    h = self.holds[hid]
                    live = h["status"] == "confirmed" or (
                        h["status"] == "active" and datetime.fromisoformat(h["expires_at"]) > datetime.now(UTC)
                    )
                    if live and (ref, version) == (data["proposal_ref"], data.get("proposal_version")):
                        if quote_id != data["quote_id"]:
                            return _resp(422, {"error": "invalid", "message": "release the version's hold first"})
                        self.hold_keys[key or ""] = hid
                        return _resp(201, h)
            for ref, seats in self.quote_seats.get(data["quote_id"], {}).items():
                cap = self.seat_capacity.get(ref)
                if cap is not None and seats > cap - self.held_seats(ref):
                    return _resp(422, {"error": "sold_out", "message": f"line {ref}: not enough seats"})
            hold_id = f"h{len(self.holds) + 1}"
            self.hold_keys[key or ""] = hold_id
            self.hold_meta[hold_id] = (data["quote_id"], data["proposal_ref"], data.get("proposal_version"))
            self.holds[hold_id] = {
                "hold_id": hold_id, "quote_id": data["quote_id"], "status": "active",
                "expires_at": _in_two_days() if self.hold_expires_in is None else (
                    datetime.now(UTC) + self.hold_expires_in).replace(microsecond=0).isoformat(),
                "extended_count": 0,
                "lines": [{"line_ref": data["proposal_ref"].removeprefix("crm-line:"), "line_status": "available"}],
            }  # fmt: skip
            quoted = self.quote_answers.get(data["quote_id"])
            if quoted is not None:
                # The hold holds every line of its quote (one line for an AA line's own quote, crm-line:<id>).
                self.holds[hold_id]["lines"] = [
                    {"line_ref": q["line_ref"], "line_status": self.hold_line_status.get(q["line_ref"], "on_request"
                     if q["availability"] == "on_request" else "available"), "b2b_price": q["b2b_price"]}
                    for q in quoted["lines"]
                ]  # fmt: skip
                if self.hold_quote_fields:
                    self.holds[hold_id].update(price_hash=quoted["price_hash"], currency=quoted["currency"],
                                               fx=quoted["fx"])  # fmt: skip
            if not self.hold_quote_fields:
                for line in self.holds[hold_id]["lines"]:
                    line.pop("b2b_price", None)
            return _resp(201, self.holds[hold_id])
        if path.startswith("/holds/"):
            parts = path.split("/")
            hold = self.holds.get(parts[2])
            if hold is None:
                return _resp(404, {"error": "not_found", "message": "unknown hold"})
            if method == "GET":
                if hold.get("status") == "active" and datetime.fromisoformat(hold["expires_at"]) <= datetime.now(UTC):
                    return _resp(200, {**hold, "status": "expired"})  # as Booking reads it
                return _resp(200, hold)
            if method == "DELETE":
                if hold["status"] == "confirmed":
                    return _resp(422, {"error": "invalid", "message": "confirmed"})
                hold["status"] = "released"
                return _resp(204)
            if method == "POST" and parts[-1] == "extend":
                # AA-952 slice 4 (contract: once per hold; the same key returns the hold; expired / released 410).
                self.extend_keys.append(key or "")
                if hold.get("extend_key") == key and hold.get("extended_count"):
                    return _resp(200, hold)
                if hold["status"] == "confirmed":
                    return _resp(422, {"error": "invalid", "message": "confirmed"})
                if not self._live(hold["hold_id"]):
                    return _resp(410, {"error": "hold_expired", "message": "place a new hold"})
                if hold.get("extended_count"):
                    return _resp(409, {"error": "extend_limit", "message": "extended once already"})
                new = datetime.fromisoformat(hold["expires_at"]) + self.extend_by
                hold.update(expires_at=new.isoformat(), extended_count=1, extend_key=key)
                return _resp(200, hold)
            if method == "POST" and parts[-1] == "confirm":
                self.confirm_keys.append(key or "")
                booking = self.bookings.get(hold["hold_id"])
                if booking is None:
                    if self.confirm_refusal:
                        status = {"hold_expired": 410, "price_changed": 409}.get(self.confirm_refusal, 422)
                        return _resp(status, {"error": self.confirm_refusal, "message": "refused"})
                    gone = hold["status"] in ("expired", "released") or (
                        hold["status"] == "active" and datetime.fromisoformat(hold["expires_at"]) <= datetime.now(UTC)
                    )
                    if gone:
                        return _resp(410, {"error": "hold_expired", "message": "place a new hold"})
                    replaced = self.replaced_hash.get(hold["hold_id"])  # AA-1359: the provisional hash still books
                    if "price_hash" in hold and data.get("price_hash") not in (hold["price_hash"], replaced):
                        return _resp(409, {"error": "price_changed", "message": "not the quote's hash"})
                    final = hold.get("final_quote") or {}
                    if data.get("price_hash") == replaced and final.get("direction") == "higher":
                        # 1.20 (AA-1355): after a rise the replaced hash is refused with the current price.
                        return _resp(409, {"error": "final_quote_changed", "message": "AA's final price rose",
                                           "price_hash": hold["price_hash"], "final_quote": final})  # fmt: skip
                    hold["status"] = "confirmed"
                    booking = {
                        "booking_id": f"b-{hold['hold_id']}", "hold_id": hold["hold_id"],
                        "trip_case_code": f"TC-{len(self.bookings) + 1:04d}",
                        "lines": [{"line_ref": x["line_ref"], "status": self.confirm_line_status}
                                  for x in hold["lines"]],
                    }  # fmt: skip
                    self.bookings[hold["hold_id"]] = booking
                return _resp(201, booking)
        if method == "POST" and path.startswith("/bookings/") and path.endswith("/cancel"):
            return self._cancel(path.split("/")[2], query.get("dry_run") == "true", key)
        if method == "GET" and path == "/events":
            after = int(query.get("after", "0") or 0)
            items = [e for e in self.events if int(e["cursor"]) > after][: int(query.get("limit", "200"))]
            return _resp(200, {"items": items, "next_cursor": items[-1]["cursor"] if items else str(after)})
        if method == "GET" and path == "/products":
            product = {
                "tour": {"source_system": "cis", "source_id": self.product_source_id}, "trip_plan_id": "p1",
                "sellable": True,
                "has_fixed_departures": True, "updated_at": "2026-10-20T00:00:00+00:00",
                "components": [{"component_id": "tp:1", "kind": "trip_plan", "day_no": None},
                               {"component_id": "rt:2", "kind": "hotel_room", "day_no": 1}],
            }  # fmt: skip
            if self.price_options is not None:
                product["price_options"] = self.price_options
            if self.simulated_label is not None:
                product["simulated_label"] = self.simulated_label
            return _resp(200, {"items": [product], "next_cursor": None})
        if method == "GET" and path == "/departures":
            return _resp(200, {"items": [{
                "departure_id": "d1", "tour": {"source_system": "cis", "source_id": query["source_id"]},
                "start_date": self.departure_start, "capacity": 10, "held": 0, "sold": 0, "available": 10,
                "status": "scheduled", "auto_confirm": True,
            }]})  # fmt: skip
        return _resp(404, {"error": "not_found", "message": "no route"})

    def _cancel(self, booking_id: str, dry_run: bool, key: str | None) -> HttpResponse:
        self.cancel_keys.append(key or "")
        if booking_id in self.cancellations:
            return _resp(200, self.cancellations[booking_id])
        if self.cancel_refusal:
            status = {"not_found": 404, "invalid": 422}.get(self.cancel_refusal, 403)
            return _resp(status, {"error": self.cancel_refusal, "message": "refused"})
        found = [(hid, b) for hid, b in self.bookings.items() if b["booking_id"] == booking_id]
        if not found:
            return _resp(404, {"error": "not_found", "message": "unknown booking"})
        hold_id, _booking = found[0]
        hold = self.holds.get(hold_id, {})
        currency = hold.get("currency", "USD")
        total = sum((Decimal(x["b2b_price"]["amount"]) for x in hold.get("lines", []) if "b2b_price" in x),
                    Decimal(0)) or Decimal(self.b2b_price)  # fmt: skip
        fee = (total * Decimal(self.cancel_fee_pct) / 100).quantize(Decimal("0.01"))
        body = {
            "booking_id": booking_id, "dry_run": dry_run,
            "fee": {"amount": str(fee), "currency": currency},
            "refundable_b2b_amount": {"amount": str(total - fee), "currency": currency},
            "fee_basis": {"policy_id": "pol-1", "days_before_departure": 40, "fee_pct": self.cancel_fee_pct},
            "cancelled_at": None if dry_run else datetime.now(UTC).replace(microsecond=0).isoformat(),
        }  # fmt: skip
        if not dry_run:
            self.cancellations[booking_id] = body
            if hold:
                hold["status"] = "cancelled"
        return _resp(200, body)

    def price_again(self, hold_id: str, price: str) -> str:
        """AA-1359 (1.19): Booking priced the hold again from its suppliers' confirmed nets (one-line holds) and applied
        it at once (business owner decision D4b = C): its ``final_quote`` (a new hash, each line's final and
        provisional price, the total the agency held at and the change) and the hold now holds the final quote. No
        free-cancel field (S305). Returns the final hash."""
        hold = self.holds[hold_id]
        line = hold["lines"][0]
        currency = line["b2b_price"]["currency"]
        before = dict(line["b2b_price"])
        direction = "higher" if Decimal(price) > Decimal(before["amount"]) else "lower"
        digest = f"{len(self.holds) + 7:x}".rjust(64, "f")
        hold["final_quote"] = {
            "status": "applied", "direction": direction, "provisional_quote_id": hold["quote_id"],
            "quote_id": f"fq-{hold_id}", "price_hash": digest,
            "provisional_total": before, "total_b2b_price": {"amount": price, "currency": currency},
            "lines": [{"line_ref": line["line_ref"], "b2b_price": {"amount": price, "currency": currency},
                       "provisional_b2b_price": before}],
            "stage": "after_hold", "held_total": before,
            "increase_pct": format(((Decimal(price) / Decimal(before["amount"]) - 1) * 100).normalize(), "f"),
            "hold_kept_until": self.kept_until,  # 1.20 (AA-1355): the hold kept at the new price until then
        }  # fmt: skip
        hold["expires_at"] = self.kept_until
        if hold.get("price_hash"):
            self.replaced_hash[hold_id] = hold["price_hash"]
        hold.update(quote_id=f"fq-{hold_id}", price_hash=digest)
        line["b2b_price"] = {"amount": price, "currency": currency}
        return digest

    def add_event(self, type_: str, **fields: Any) -> dict[str, Any]:
        event = {"event_id": f"e{len(self.events) + 1}", "cursor": str(len(self.events) + 1), "type": type_,
                 "occurred_at": "2026-10-25T00:00:00+00:00", **fields}  # fmt: skip
        self.events.append(event)
        return event


def tour_body(source_id: str = "T-100", title: str = "Mekong Delta 3 days", digest: str = "sha256:1") -> dict:
    return {
        "source_system": "cis", "source_id": source_id, "title": title, "summary": None, "country_code": "VN",
        "duration_days": 3, "content_hash": digest, "days": [], "inclusions": [], "exclusions": [],
        "facets": {"activities": []}, "photos": [],
    }  # fmt: skip


@dataclass
class FakeCis:
    """CIS catalog.http.v1: ``tours`` = source_id -> body; ``retired`` / ``paused`` keys answer 410 / 404. AA-951:
    ``content`` = content_id -> the AaContent body of its latest published version (listed by ``kind``)."""

    tours: dict[str, dict[str, Any]] = field(default_factory=dict)
    content: dict[str, dict[str, Any]] = field(default_factory=dict)
    retired: set[str] = field(default_factory=set)
    paused: set[str] = field(default_factory=set)
    down: bool = False
    calls: Counter[str] = field(default_factory=Counter)
    # AA-1191 (contract 1.5): the body of GET /currencies (enabled, base, cache_s)
    currencies: dict[str, Any] = field(default_factory=lambda: {"enabled": ["USD"], "base": "USD", "cache_s": 60})
    # AA-1054 (contract 1.6): the body of GET /pilot-fence (state, cache_s)
    pilot_fence: dict[str, Any] = field(default_factory=lambda: {"state": "off", "cache_s": 30})

    # AA-1486 (contract 1.8): (tenant id, source_id) -> the TenantTourText body; no entry = 404 no_agency_text
    tenant_texts: dict[tuple[str, str], dict[str, Any]] = field(default_factory=dict)

    async def __call__(
        self, method: str, url: str, headers: Mapping[str, str], body: bytes | None, timeout_s: float
    ) -> HttpResponse:
        if url == TOKEN_URL:
            return _resp(200, {"access_token": "tok", "token_type": "Bearer", "expires_in": 3600})
        if self.down:
            return _resp(503, {"error": "unavailable", "message": "down"})
        parsed = urllib.parse.urlsplit(url)
        path = parsed.path.removeprefix("/catalog/v1")
        if path.startswith("/tenants/"):
            self.calls["tenant_text"] += 1
            tenant, _, rest = path.removeprefix("/tenants/").partition("/tours/")
            text = self.tenant_texts.get((tenant, urllib.parse.unquote(rest.removesuffix("/text"))))
            if text is None:
                return _resp(404, {"error": "not_found", "message": "none", "reason": "no_agency_text"})
            return _resp(200, text)
        query = dict(urllib.parse.parse_qsl(parsed.query))
        if path == "/currencies":
            self.calls["currencies"] += 1
            return _resp(200, self.currencies)
        if path == "/pilot-fence":
            self.calls["pilot_fence"] += 1
            return _resp(200, self.pilot_fence)
        if path == "/aa-content":
            self.calls["content_list"] += 1
            keys = sorted(k for k, v in self.content.items() if v["kind"] == query.get("kind"))
            start = int(query.get("cursor", "0") or 0)
            page = keys[start : start + int(query.get("limit", "50"))]
            nxt = str(start + len(page)) if start + len(page) < len(keys) else None
            keep = ("content_id", "kind", "version", "locale", "group_key", "title", "published_at", "content_hash")
            return _resp(200, {"items": [{k: self.content[c][k] for k in keep} for c in page], "next_cursor": nxt})
        if path.startswith("/aa-content/"):
            self.calls["content_get"] += 1
            content_id, _, version = path.removeprefix("/aa-content/").partition("/versions/")
            body = self.content.get(content_id)
            if body is None or str(body["version"]) != version:
                return _resp(404, {"error": "not_found", "message": "unknown"})
            return _resp(200, body, {"ETag": f'"{body["content_hash"]}"'})
        if path == "/tours":
            self.calls["list"] += 1
            keys = sorted(self.tours)
            start = int(query.get("cursor", "0") or 0)
            page = keys[start : start + int(query.get("limit", "50"))]
            nxt = str(start + len(page)) if start + len(page) < len(keys) else None
            keep = ("source_system", "source_id", "title", "country_code", "duration_days", "content_hash")
            items = [{k: self.tours[s][k] for k in keep} | {"updated_at": "2026-10-20T00:00:00+00:00"} for s in page]
            return _resp(200, {"items": items, "next_cursor": nxt})
        source_id = urllib.parse.unquote(path.removeprefix("/tours/cis/"))
        self.calls["get"] += 1
        if source_id in self.retired:
            return _resp(410, {"error": "gone", "message": "retired", "reason": "source_deleted"})
        if source_id in self.paused:
            return _resp(404, {"error": "not_found", "message": "paused", "reason": "master_inactive"})
        tour = self.tours.get(source_id)
        if tour is None:
            return _resp(404, {"error": "not_found", "message": "unknown"})
        if headers.get("If-None-Match") == f'"{tour["content_hash"]}"':
            return _resp(304)
        return _resp(200, tour, {"ETag": f'"{tour["content_hash"]}"'})


def tokens(transport: Any) -> TokenProvider:
    return TokenProvider(M2mCredentials("crmclient1", "secret", TOKEN_URL), transport=transport)


TARIFF_TOUR = "e1000000-0000-4000-8000-0000000c1030"


def tariff_item(**over: Any) -> dict[str, Any]:
    """One ``TariffItem`` of an invented tour (contract 1.4)."""
    item = {
        "tour": {"source_system": "cis", "source_id": TARIFF_TOUR},
        "title": "Invented River Ramble", "country": "Invented Land", "duration_days": 3, "season": "Dry",
        "valid_from": "2031-01-05", "valid_to": "2031-03-31", "pax_min": 2, "pax_max": 4, "priced_for_pax": 2,
        "priced_for_date": "2031-01-05", "price": {"amount": "776.00", "currency": "USD"},
        "price_per_person": {"amount": "388.00", "currency": "USD"}, "agency_discount_pct": "0.0300",
        "rrp_per_person": {"amount": "500.00", "currency": "USD"},
    }  # fmt: skip
    item.update(over)
    return item


def tariff_body(currency: str = "USD", *, tier: str = "silver", source_id: str | None = None) -> dict[str, Any]:
    """A ``Tariff`` answer: two pax bands of one window (the open band without an RRP), in ``currency``."""

    def money(amount: str) -> dict[str, str]:
        return {"amount": amount, "currency": currency}

    items = [
        tariff_item(price=money("776.00"), price_per_person=money("388.00")),
        tariff_item(
            pax_min=5,
            pax_max=None,
            priced_for_pax=5,
            price=money("1550.00"),
            price_per_person=money("310.00"),
            rrp_per_person=None,
        ),  # fmt: skip
    ]
    if source_id and source_id != TARIFF_TOUR:
        items = []
    return {
        "currency": currency, "priced_on": "2031-01-05", "basis": "per_person_band_min_twin_share", "tier_code": tier,
        "fx": {"base_currency": "USD", "quote_currency": currency, "rate_per_usd": "1", "rate_date": "2031-01-05",
               "source": "test"},
        "items": items, "truncated": False, "x_future_field": True,
    }  # fmt: skip


def tariff_csv(currency: str = "USD") -> bytes:
    """Booking's CSV of :func:`tariff_body` (its columns, two rows)."""
    head = ("tour_key,title,country,duration_days,season,valid_from,valid_to,pax_min,pax_max,priced_for_pax,currency,"
            "price_per_person,price_for_party,agency_discount_pct,rrp_per_person,rrp_currency")  # fmt: skip
    rows = [
        f"{TARIFF_TOUR},Invented River Ramble,Invented Land,3,Dry,2031-01-05,2031-03-31,2,4,2,{currency},388.00,"
        f"776.00,0.0300,500.00,USD",
        f"{TARIFF_TOUR},Invented River Ramble,Invented Land,3,Dry,2031-01-05,2031-03-31,5,,5,{currency},310.00,"
        f"1550.00,0.0300,,",
    ]
    return ("\r\n".join([head, *rows]) + "\r\n").encode()


def booking_client(fake: FakeBooking) -> BookingClient:
    return BookingClient(BookingConfig(base_url=BOOKING_URL, tokens=tokens(fake), transport=fake))


def tenant_text(tenant_id: Any, source_id: str, title: str, **over: Any) -> dict[str, Any]:
    """A ``TenantTourText`` body (catalog.http.v1 1.8), invented words only."""
    return {
        "tenant_id": str(tenant_id),
        "source_id": source_id,
        "tour_id": "e1000000-0000-4000-8000-000000001486",
        "title": title,
        "subtitle": None,
        "summary": f"{title}: summary.",
        "highlights": [f"{title}: highlight"],
        "itinerary_text": "Day 1 — Arrival\nA slow walk.",
        "seo_title": None,
        "seo_meta": None,
        "country": "Vietnam",
        "duration": "2 days",
        "text_updated_at": "2026-12-20T00:00:00Z",
        "ai": {
            "ai_generated": True,
            "generator": "Example generator",
            "model": None,
            "generated_at": None,
            "human_edited": True,
        },
        **over,
    }


def catalog_config(fake: FakeCis) -> CatalogConfig:
    return CatalogConfig(base_url=CIS_URL, tokens=tokens(fake), transport=fake)


def platform_enables(app: Any, *codes: str) -> FakeCis:
    """AA-1191: the CIS setting ``cis.billing.enabled_currencies`` allows ``codes`` (USD always) for this test's app.

    The app reads it the way it does in prod: its real :class:`EnabledCurrencies` reader over ``catalog.http.v1``
    (``GET /catalog/v1/currencies``), here answered by a :class:`FakeCis`. Without this call the app has no
    ``CIS_API_URL`` and serves USD only, the setting's default. Returns the fake (its ``calls`` count the reads)."""
    cis = FakeCis(currencies={"enabled": ["USD", *codes], "base": "USD", "cache_s": 600})
    app.state.enabled_currencies = EnabledCurrencies(catalog_config(cis))
    return cis


def new_id() -> uuid.UUID:
    return uuid.uuid4()


def dec(value: str) -> Decimal:
    return Decimal(value)


def content_body(content_id: str, kind: str = "prep_pack", locale: str = "en", **over: Any) -> dict[str, Any]:
    """One AaContent body (catalog.http.v1 1.2), as the root sample prep-pack-valid.json."""
    body: dict[str, Any] = {
        "content_id": content_id,
        "kind": kind,
        "version": 3,
        "locale": locale,
        "group_key": "prep-ha-giang",
        "title": "Before you go: Ha Giang",
        "body_markdown": "Visa: apply only on the official e-visa portal (https://evisa.gov.vn).",
        "applies_to": {"country_codes": ["VN"]},
        "published_at": "2026-12-01T00:00:00Z",
        "content_hash": "sha256:9a0364b9e99bb480",
    }
    body.update(over)
    return body


def agency_invoice(number: str, kind: str = "settlement", **over: Any) -> dict[str, Any]:
    """AA-1068: one ``AgencyInvoiceSummary`` of contract 1.5 (synthetic)."""
    body = {"number": number, "invoice_kind": kind, "status": "issued", "period_start": "2031-01-01",
            "period_end": "2031-01-31", "currency": "USD", "subtotal": "1000.00", "tax_amount": "0.00",
            "total": "1000.00", "paid": "0.00", "balance": "1000.00", "issued_on": "2031-02-01",
            "due_date": "2031-02-15", "overdue_days": 0, "e_invoice_no": None}  # fmt: skip
    body.update(over)
    return body


def agency_invoice_detail(number: str, lines: list[dict[str, Any]], **over: Any) -> dict[str, Any]:
    """AA-1068: an ``AgencyInvoice`` of contract 1.5 with its lines (``invoice_line`` items) and no payment."""
    return {**agency_invoice(number, **over), "tax_rate": "0.0000", "footer_wording": None,
            "issuer": {"code": "AA", "legal_entity": "Invented Travel Co", "tax_code": None,
                       "registered_office": None, "country_iso2": "VN", "invoice_inbox": "billing@invented.example",
                       "payment_instructions": "Bank transfer to the invented account", "tax_line": None},
            "lines": lines, "payments": []}  # fmt: skip


def invoice_line(n: int, role: str, amount: str, booking_id: str | None, voided: bool = False) -> dict[str, Any]:
    return {"line_no": n, "line_role": role, "description": f"{role} of {booking_id}", "quantity": "1.00",
            "unit_price": amount, "amount": amount, "hold_id": None, "booking_id": booking_id,
            "voided": voided}  # fmt: skip


def terms_body(**over: Any) -> dict[str, Any]:
    """A ``PartnerTerms`` answer (contract 1.3, 1.7 scope, 1.12 quote_rules) with an invented clause."""
    body: dict[str, Any] = {
        "as_of": "2031-01-05",
        "payment": {"deposit_pct": "30.00", "balance_days_before_departure": 45, "settlement_due_days": 14,
                    "scope": "default"},
        "credit": {"status": "ok", "holds_paused": False, "overdue_invoices": 0, "oldest_overdue_days": 0,
                   "overdue_amount": [], "warn_after_days": 7, "suspend_after_days": 30},
        "cancellation_policy": {"policy_id": "pol-1", "basis": "in_force_today",
                                "tiers": [{"min_days": 30, "fee_pct": "50.00"}, {"min_days": 60, "fee_pct": "10.00"},
                                          {"min_days": 0, "fee_pct": "100.00"}]},
        "clauses": [{"code": "price_error", "title": "Invented price correction",
                     "body": "AA corrects an invented price.", "free_cancel_days": 3, "version": 2,
                     "approved_at": "2031-01-01T00:00:00Z"}],
        "quote_rules": {"quote_validity_days": 14, "group_on_request_min_pax": 9,
                        "age_bands": {"child_age_max": 11, "infant_age_max": 1}},
    }  # fmt: skip
    body.update(over)
    return body


def pilot_fence_off(environment: str) -> PilotFence:
    """S298: the CIS pilot fence confirmed off (``GET /catalog/v1/pilot-fence`` answered by a :class:`FakeCis`), for a
    hand-built app that lets the Dev-only E2E identities through on ``dev`` as before the fence existed."""
    return PilotFence(catalog_config(FakeCis()), environment=environment)
