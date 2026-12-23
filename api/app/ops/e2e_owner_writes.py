"""AA-1467 (S320, root ADR 0006a A10h-2): the two ``crm-platform-admin`` writes the Dev-only E2E owner may reach.

With the A10h-2 group set (:data:`app.auth.e2e_staff.E2E_OWNER_CRM_ADMIN_GROUPS`) the E2E owner holds
``crm-platform-admin``, and :func:`app.auth.route_guard.require_group` refuses it on every write of that group
(403 ``e2e_read_only``) except the routes declared with :data:`E2EPlatformAdmin`, exactly
:data:`app.auth.e2e_staff.E2E_OWNER_PLATFORM_WRITES`: create an agency (``POST /tenants``) and invite its first owner
(``POST /tenants/{tenant_id}/owner-invite``). Each of them asks this module before any write or mail:

- :func:`check_create`: the new agency must be synthetic (``is_synthetic`` true), else 403 ``e2e_synthetic_only``;
- :func:`check_owner_invite`: the agency must be synthetic and not the pilot (:func:`app.tenancy.synthetic_agency`;
  a missing agency answers the same 403 ``e2e_synthetic_only``), and the first owner an E2E mailbox address
  (:func:`app.auth.e2e_staff.is_e2e_mailbox_address`), else 403 ``e2e_read_only`` (the A10b-1 invitee rule).

Both are no-ops for every caller that is not the E2E owner (no DB read). Removed with A10 / A10a at go-live.
"""

from __future__ import annotations

import logging
import uuid
from typing import Annotated, Any

from fastapi import Depends, HTTPException

from app import tenancy
from app.auth import e2e_staff
from app.auth.identity_config import GROUP_CRM_PLATFORM_ADMIN
from app.auth.route_guard import Caller, require_group

log = logging.getLogger(__name__)

# The route dependency of the two writes above: crm-platform-admin, and the E2E owner too (on these terms only).
E2EPlatformAdmin = Annotated[Caller, Depends(require_group(GROUP_CRM_PLATFORM_ADMIN, e2e_owner_synthetic=True))]


def _refused(reason: str, detail: str) -> HTTPException:
    log.warning("ops_e2e_owner_refused reason=%s", reason)
    return HTTPException(status_code=403, detail=detail)


def check_create(caller: Caller, is_synthetic: Any) -> None:
    """403 ``e2e_synthetic_only`` when the E2E owner creates an agency that is not synthetic."""
    if caller.e2e_owner and is_synthetic is not True:
        raise _refused("not_synthetic", e2e_staff.E2E_SYNTHETIC_ONLY)


async def check_owner_invite(pool: Any, caller: Caller, tenant_id: uuid.UUID, owner_email: Any) -> None:
    """403 ``e2e_synthetic_only`` / ``e2e_read_only`` when the E2E owner invites the first owner of an agency that is
    not synthetic (or the pilot, or missing) or names an address outside the E2E mailbox."""
    if not caller.e2e_owner:
        return
    if not await tenancy.synthetic_agency(pool, tenant_id):
        raise _refused("not_synthetic", e2e_staff.E2E_SYNTHETIC_ONLY)
    if not e2e_staff.is_e2e_mailbox_address(owner_email):
        raise _refused("not_e2e_mailbox", e2e_staff.E2E_READ_ONLY)
