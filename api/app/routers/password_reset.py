"""The throttle of the CRM web's own "Forgot password" page (AA-1276, root ADR 0006f amendment A2).

The web (``web/lib/passwordReset.ts``) asks Cognito for a reset code (``ForgotPassword``) and sets the new password
(``ConfirmForgotPassword``) itself, with the ``partner-web`` client: the API never sees the address, the code or a
password and calls no Cognito action for this. Before each of those two steps the web asks here whether the step may
run:

- ``POST /crm/public/v1/password-reset/attempt`` ``{"step": "code" | "confirm", "address_key": <64 hex>}``: 200
  ``{"ok": true}`` when the step may run, 429 ``rate_limited`` (``Retry-After``) when the e-mail address used its hour
  for that step (setting ``crm.rate.password_reset_per_address_per_hour``, a bucket per step). 0 turns it off.

``address_key`` is the SHA-256 (hex) of the lower-cased address, computed by the web: the API counts it in process
memory for an hour and never stores or logs it. The answer is the same whether or not the address has an account
(the API does not know and does not look), so the throttle reveals nothing about accounts. Each API task counts on its
own (a ceiling, like every limiter of :mod:`app.ratelimit`).

The per-visitor limit (setting ``crm.rate.password_reset_per_ip_per_hour``, both steps together) is counted by the
**web**, not here (AA-1276 review): the web calls this route server to server through CloudFront, so every visitor
reaches the API from the web's one NAT address, and ``CloudFront-Viewer-Address`` here is that address, never the
browser's (CloudFront sets the header itself; a forwarded copy is not kept). The web keys each visitor on the
``CloudFront-Viewer-Address`` of the browser's own request, which CloudFront set on the way in. This route only states
the setting's value in the ``X-CRM-Reset-Visitor-Limit`` header of every answer (200 and 429), so an administrator's
change reaches the web on its next call (the pattern of the academy verify page, ``web/lib/academyVerify.ts``). It
counts no client address itself: a per-address count here would be one bucket for every visitor of the web.

One log line per refusal: the step and which limit, never the key.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from app.ratelimit import FixedWindowLimiter

log = logging.getLogger(__name__)

router = APIRouter(prefix="/crm/public/v1", tags=["public"])

RESET_WINDOW_S = 3600.0  # technical-constant: the unit of the two per-hour settings (crm-106)
NO_STORE = {"Cache-Control": "no-store"}
# The web reads the per-visitor limit from this header of every answer (web/lib/passwordReset.ts).
VISITOR_LIMIT_HEADER = "X-CRM-Reset-Visitor-Limit"


class AttemptIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    step: Literal["code", "confirm"]
    address_key: str = Field(pattern=r"^[0-9a-f]{64}$")


def _visitor_limit(request: Request) -> dict[str, str]:
    """The web's per-visitor limit (setting ``crm.rate.password_reset_per_ip_per_hour``, read now; 0 = off)."""
    read: Callable[[], int] = request.app.state.password_reset_visitor_limit
    return {VISITOR_LIMIT_HEADER: str(max(0, int(read())))}


@router.post("/password-reset/attempt")
async def post_attempt(request: Request, body: AttemptIn) -> JSONResponse:
    by_address: FixedWindowLimiter = request.app.state.password_reset_address_limiter
    stated = _visitor_limit(request)
    if not by_address.allow(f"{body.step}:{body.address_key}"):
        log.info("crm_password_reset_throttled step=%s limit=address", body.step)
        raise HTTPException(
            status_code=429,
            detail="rate_limited",
            headers={"Retry-After": str(int(by_address.window_s)), **stated, **NO_STORE},
        )
    return JSONResponse({"ok": True}, headers={**NO_STORE, **stated})
