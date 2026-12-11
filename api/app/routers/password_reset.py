"""The throttle of the CRM web's own "Forgot password" page (AA-1276, root ADR 0006f amendment A2).

The web (``web/lib/passwordReset.ts``) asks Cognito for a reset code (``ForgotPassword``) and sets the new password
(``ConfirmForgotPassword``) itself, with the ``partner-web`` client: the API never sees the address, the code or a
password and calls no Cognito action for this. Before each of those two steps the web asks here whether the step may
run:

- ``POST /crm/public/v1/password-reset/attempt`` ``{"step": "code" | "confirm", "address_key": <64 hex>}``: 200
  ``{"ok": true}`` when the step may run, 429 ``rate_limited`` (``Retry-After``) when the client address used its
  hour (setting ``crm.rate.password_reset_per_ip_per_hour``, both steps together) or the e-mail address used its hour
  for that step (``crm.rate.password_reset_per_address_per_hour``, a bucket per step). 0 turns a limit off.

``address_key`` is the SHA-256 (hex) of the lower-cased address, computed by the web: the API counts it in process
memory for an hour and never stores or logs it. The answer is the same whether or not the address has an account
(the API does not know and does not look), so the throttle reveals nothing about accounts. The client address is the
limiter's usual one (``CloudFront-Viewer-Address``, which the web forwards from the browser's request; see
:mod:`app.ratelimit`). Each API task counts on its own (a ceiling, like every limiter of :mod:`app.ratelimit`).

A refused client address does not use a slot of the e-mail address. One log line per refusal: the step and which
limit, never the key.
"""

from __future__ import annotations

import logging
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from app.ratelimit import FixedWindowLimiter, client_address

log = logging.getLogger(__name__)

router = APIRouter(prefix="/crm/public/v1", tags=["public"])

RESET_WINDOW_S = 3600.0  # technical-constant: the unit of the two per-hour settings (crm-106)
NO_STORE = {"Cache-Control": "no-store"}


class AttemptIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    step: Literal["code", "confirm"]
    address_key: str = Field(pattern=r"^[0-9a-f]{64}$")


def _refuse(step: str, limit: str, limiter: FixedWindowLimiter) -> HTTPException:
    log.info("crm_password_reset_throttled step=%s limit=%s", step, limit)
    return HTTPException(status_code=429, detail="rate_limited", headers={"Retry-After": str(int(limiter.window_s))})


@router.post("/password-reset/attempt")
async def post_attempt(request: Request, body: AttemptIn) -> JSONResponse:
    state = request.app.state
    by_ip: FixedWindowLimiter = state.password_reset_ip_limiter
    by_address: FixedWindowLimiter = state.password_reset_address_limiter
    if not by_ip.allow(client_address(request, state.settings.rate_limit_xff_hops)):
        raise _refuse(body.step, "ip", by_ip)
    if not by_address.allow(f"{body.step}:{body.address_key}"):
        raise _refuse(body.step, "address", by_address)
    return JSONResponse({"ok": True}, headers=NO_STORE)
