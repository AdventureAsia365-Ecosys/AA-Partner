# AA-1467 (lane l7, S320): the Dev-only E2E owner with crm-platform-admin (Partner part)

## Decisions
- Tech lead decision S320 (root ADR 0006a A10h-2): on Dev the E2E owner may also hold WORKFORCE `crm-platform-admin`
  so the agent can run the pilot onboarding runbook's CRM steps end to end on a synthetic agency. The guard accepts
  exactly two sets (`e2e_staff.E2E_OWNER_GROUP_SETS`): `cis-admin` + `booking-admin`, or the same plus
  `crm-platform-admin`. Any other set (another CRM group, a fourth group, a partial set), a non-ASCII address or an
  environment other than dev / test / local stays 403 `e2e_read_only` at the guard.
- `Caller.e2e_owner` marks the session. `require_group` keeps its order (`missing_group` first, so the two-group set
  answers exactly as before) and then refuses the E2E owner with 403 `e2e_read_only` on every write of the group,
  unless the route opts in with `require_group(..., e2e_owner_synthetic=True)`. Only two routes do
  (`e2e_staff.E2E_OWNER_PLATFORM_WRITES`, pinned by a test that walks every router): `POST /tenants` (create an
  agency) and `POST /tenants/{id}/owner-invite` (first-owner invite), the routes CIS relays from
  `POST /admin/platform/crm/agencies`, `.../owner-invite` and `POST /admin/tenants/{id}/crm-onboarding`.
- Synthetic only (the A10b-1 / A10c rule; the pilot is never synthetic): create refuses `is_synthetic` other than
  true (403 `e2e_synthetic_only`, before any write); the invite reads `tenancy.synthetic_agency` (`is_synthetic` true,
  not `is_pilot`, not trashed; a missing agency answers the same 403 `e2e_synthetic_only`) before any write or mail.
- Orchestrator choice (T3) beyond the brief: the first owner the E2E owner invites must be an E2E mailbox address
  (`is_e2e_mailbox_address`, 403 `e2e_read_only`), the A10b-1 invitee rule: a synthetic agency never gets a real
  person, and the agent can read the invitation mail to finish the chain.

## Changed
- `api/app/auth/e2e_staff.py`: `E2E_OWNER_CRM_ADMIN_GROUPS`, `E2E_OWNER_GROUP_SETS`, `E2E_OWNER_PLATFORM_WRITES`,
  `e2e_owner_allowed` reads the sets; docstring.
- `api/app/auth/route_guard.py`: `Caller.e2e_owner`, `require_group(group, *, e2e_owner_synthetic=False)`.
- `api/app/ops/e2e_owner_writes.py` (new): `E2EPlatformAdmin`, `check_create`, `check_owner_invite`.
- `api/app/routers/ops.py`: `E2EPlatformAdmin` on `create_tenant` and `owner_invite`, which call the two checks; the
  module docstring's E2E paragraph is shorter and points to the new module (the file stays at its code-health line
  baseline).
- `docs/context/route-classes-and-tenancy.md`: the `/crm/ops/v1` row.
- Tests: `api/tests/unit/test_aa1467_e2e_owner_crm_admin.py` (role x route: every other `/crm/ops/v1` write refuses the
  A10h-2 owner, the two-group set has no write group, create / invite on synthetic vs real agencies, E2E mailbox
  only, a real platform admin unchanged with no synthetic read, the set on other E2E addresses, outside dev);
  `api/tests/unit/test_aa1176_e2e_owner.py` (the accepted and refused sets).

## Tradeoffs
- `/console` `can_write` is true for the A10h-2 owner (it holds the group and two writes are open to it); the other
  buttons answer 403 `e2e_read_only`. Kept simple: the console is a hint, the routes decide.
- Withdraw the invite and delete a test agency stay refused: not in the brief; add them to the list only on a new
  decision (both would be synthetic-only the same way).
- The workqueue guard builds its own `Caller` without `e2e_owner`; no workqueue route uses `require_group`, so nothing
  opens there. A future workqueue route with `require_group` would treat the E2E owner like a real admin: set the flag
  there first.

## Should know
- Deploy this before the AA-CIS-Infra trigger adds the group to the account, or the E2E owner is locked out of the CRM.
- A rehearsal agency must be synthetic end to end: on Dev create the CIS tenant as `kind` demo (no `kind`, no
  `pilot_weeks`); a `kind` agency tenant is the pilot, and `crm_entitlement_pull` then clears `is_synthetic` of its
  CRM agency for good (audit `tenant_real_marker`), after which these routes refuse the E2E owner.
