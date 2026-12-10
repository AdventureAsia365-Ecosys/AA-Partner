"""Authenticator reset for agency members (AA-1397, root ADR 0006b amendment A2).

A member who lost the phone with the authenticator app was stuck at the managed login's authenticator step: removing
and inviting them again does not help (the ``CONFIRMED`` account comes back with the old authenticator). Now:

- the **agency owner** resets the authenticator of an active member of their own agency (Team page,
  ``POST /crm/v1/team/members/{id}/authenticator-reset``, confirm step in the web; never their own: 403
  ``self_reset``, a member replaces their own from Settings with the step-up of root ADR 0006f);
- **AA support** does it from the L1 console (``POST /crm/ops/v1/tenants/{tid}/members/{id}/authenticator-reset``,
  ``crm-platform-admin``, ticket reference required), for an owner who lost their own phone or an agency without
  another owner.

The reset (:meth:`app.members.directory.PartnerDirectory.reset_authenticator`) deletes the person's registered
authenticator (Cognito ``AdminDeleteSoftwareToken``); the pool requires MFA, so their next sign-in (own password first)
enrols a new one (``MFA_SETUP``). Then every session of the person ends (AA-1399), in two parts:

- the CRM records the revocation (``crm.session_revocation``, per person, crm-102): from then on ``tenant_tx()`` and the
  memberships lookup refuse every token signed in before it (401 ``session_revoked``) in every agency, and the web
  clears its cookies and asks for a full sign-in (``prompt=login``: password, then the new authenticator), so neither
  an access token already issued nor the managed-login session cookie gets the person back in;
- Cognito ``AdminUserGlobalSignOut`` revokes the person's refresh tokens (best effort: when it fails, the CRM refusal
  above still holds).

One ``member_sessions_end`` row records the outcome (reason ``signed_out_everywhere``, or ``crm_sessions_only`` when
the Cognito sign-out failed). Then the person gets an AA system mail saying who reset it and what to do next (best
effort: the reset is done either way). The password is never touched.

AA-1399: AA support may also reset the authenticator of a member the agency **removed** (status ``disabled``), for a
person who lost the phone and is invited back (accepting a new invitation needs a sign-in, which needs the
authenticator). The agency owner may not: a removed member is no longer on their team. A member who never joined
(``invited``) has no account to reset.

Audit: one ``member_mfa_reset`` row on the member per decided attempt, in the agency's access log: ``allowed`` with
the reason ``by_owner`` / ``by_aa_support`` / ``self`` (the web records a member's own replacement from Settings
through ``POST /crm/v1/audit/authenticator-reset``), or ``denied`` with one of :data:`REFUSALS`. Codes and ids only.

Tenant isolation: the member row is read inside the agency's own transaction (``tenant_tx`` / ``platform_tx`` set
``app.tenant_id``, row-level security), so an owner can never reach a member of another agency: 404
``member_not_found``.
"""

from __future__ import annotations

import logging
import uuid
from typing import Any

from app.errors import Conflict, Forbidden, NotFound, ServiceError, Unavailable
from app.members.directory import GONE, PartnerDirectory
from app.members.mail import Mailer, authenticator_reset_message
from app.permissions import Action, require
from app.tenancy import AnyContext

log = logging.getLogger(__name__)

MEMBER_SQL = """
SELECT member_id, status, cognito_iss, cognito_sub FROM crm.member
 WHERE member_id = $1 AND deleted_at IS NULL FOR UPDATE
"""
TENANT_LABEL_SQL = "SELECT display_name FROM crm.tenant WHERE tenant_id = $1"
# AA-1399 (crm-102): the person's sessions end now (clock time: after the Cognito call, not the transaction start).
# A later revocation replaces an earlier one; the actor comes from app.actor (member:<id> or platform:<staff sub>).
REVOKE_SQL = """
INSERT INTO crm.session_revocation (cognito_iss, cognito_sub, revoked_at, reason)
VALUES ($1, $2, clock_timestamp(), 'authenticator_reset')
ON CONFLICT (cognito_iss, cognito_sub) DO UPDATE
   SET revoked_at = greatest(crm.session_revocation.revoked_at, EXCLUDED.revoked_at),
       reason = EXCLUDED.reason, created_by = EXCLUDED.created_by
"""
# The member statuses a reset accepts, by who resets: the owner only an active member; AA support a removed one too.
RESETTABLE = {"by_owner": frozenset({"active"}), "by_aa_support": frozenset({"active", "disabled"})}

# Who reset it: the reason of an ``allowed`` row (and the wording of the notice mail).
RESET_REASONS = ("by_owner", "by_aa_support", "self")
# Why a reset was refused: the reason of a ``denied`` row.
REFUSALS = (
    "self_reset",
    "member_not_active",
    "not_partner_account",
    "account_gone",
    "directory_not_configured",
    "reset_not_configured",
    "reset_failed",
)
# What a member's own replacement from Settings ended with (web/lib/authenticatorReset.ts AuthenticatorResetOutcome).
SELF_REFUSALS = ("wrong_code", "confirm_again", "try_later", "reset_failed", "unavailable")
SELF_OUTCOMES = frozenset({"reset", *SELF_REFUSALS})


def _refused(ctx: AnyContext, member_id: uuid.UUID, reason: str, error: ServiceError) -> ServiceError:
    if reason not in REFUSALS:  # pragma: no cover — every caller passes a listed code
        reason = "reset_failed"
    ctx.audit("member_mfa_reset", "denied", "member", str(member_id), reason=reason)
    return error


async def reset(
    ctx: AnyContext,
    directory: PartnerDirectory | None,
    mailer: Mailer | None,
    member_id: uuid.UUID,
    *,
    by: str,
    actor_member_id: uuid.UUID | None = None,
    object_ids: tuple[str, ...] = (),
) -> dict[str, Any]:
    """Reset the authenticator of ``member_id`` in the context's agency. ``by`` is ``by_owner`` (with the owner's own
    ``actor_member_id``, which may not be the target) or ``by_aa_support``. Refusals raise after a ``denied`` row."""
    if by not in RESETTABLE:  # "self" is the member's own replacement (Settings), never this call
        raise ValueError("unknown reset origin")
    if by == "by_owner":  # the matrix again inside the helper (tenant_tx checked it too): owner only
        require(ctx, Action.TEAM_MANAGE, object_kind="member", object_id=str(member_id))
    if actor_member_id is not None and actor_member_id == member_id:
        refusal = Forbidden("self_reset", "replace your own authenticator in Settings")
        raise _refused(ctx, member_id, "self_reset", refusal)
    directory, sub = await _partner_account(ctx, directory, member_id, RESETTABLE[by])
    try:
        outcome = await directory.reset_authenticator(sub)
    except ServiceError as exc:
        reason = exc.code if exc.code in REFUSALS else "reset_failed"
        raise _refused(ctx, member_id, reason, exc) from None
    if outcome == GONE:
        raise _refused(ctx, member_id, "account_gone", NotFound("account_not_found", "the sign-in account is gone"))
    ctx.audit("member_mfa_reset", "allowed", "member", str(member_id), reason=by, object_ids=object_ids)
    signed_out = await end_sessions(ctx, directory, sub, member_id, object_ids=object_ids)
    agency = await ctx.conn.fetchval(TENANT_LABEL_SQL, ctx.tenant_id) or "AA Partner"
    notified = await _notify(directory, mailer, sub, agency=str(agency), by=by, member_id=member_id)
    log.info(
        "crm_member_authenticator_reset member=%s by=%s signed_out=%s notified=%s", member_id, by, signed_out, notified
    )
    return {"member_id": str(member_id), "authenticator": "reset", "signed_out": signed_out, "notified": notified}


async def end_sessions(
    ctx: AnyContext, directory: PartnerDirectory, sub: str, member_id: uuid.UUID, *, object_ids: tuple[str, ...] = ()
) -> bool:
    """AA-1399: end every session of the person: the CRM revocation first (it always holds, whatever Cognito
    answers), then Cognito's global sign-out (refresh tokens; best effort). One ``member_sessions_end`` row with the
    outcome. True when Cognito signed the person out too."""
    await ctx.conn.execute(REVOKE_SQL, directory.issuer, sub)
    signed_out = False
    try:
        await directory.global_sign_out(sub)
        signed_out = True
    except Exception as exc:  # noqa: BLE001 — the CRM refusal holds; Cognito refresh tokens end at their expiry
        log.warning("crm_member_sign_out_failed member=%s error=%s", member_id, type(exc).__name__)
    ctx.audit(
        "member_sessions_end",
        "allowed",
        "member",
        str(member_id),
        reason="signed_out_everywhere" if signed_out else "crm_sessions_only",
        object_ids=object_ids,
    )
    return signed_out


async def _partner_account(
    ctx: AnyContext, directory: PartnerDirectory | None, member_id: uuid.UUID, statuses: frozenset[str]
) -> tuple[PartnerDirectory, str]:
    """The partner pool and the ``sub`` of a member of the context's agency whose status is one of ``statuses``;
    refusals raise (after a ``denied`` row once the member is known)."""
    row = await ctx.conn.fetchrow(MEMBER_SQL, member_id)
    if row is None:
        raise NotFound("member_not_found")
    if row["status"] not in statuses:
        raise _refused(ctx, member_id, "member_not_active", Conflict("member_not_active", "the member is not active"))
    if directory is None:
        raise _refused(
            ctx, member_id, "directory_not_configured", Unavailable("directory_not_configured", "no partner pool")
        )
    if row["cognito_iss"] != directory.issuer or not row["cognito_sub"]:
        raise _refused(
            ctx,
            member_id,
            "not_partner_account",
            Conflict("not_partner_account", "this member does not sign in with an AA Partner account"),
        )
    return directory, str(row["cognito_sub"])


async def _notify(
    directory: PartnerDirectory, mailer: Mailer | None, sub: str, *, agency: str, by: str, member_id: uuid.UUID
) -> bool:
    """The AA system mail to the person (best effort: the reset is done whatever happens here)."""
    if mailer is None:
        return False
    try:
        email = await directory.email_for(sub)
        if not email:
            return False
        await mailer.send(authenticator_reset_message(email, agency=agency, by=by))
        return True
    except Exception as exc:  # noqa: BLE001 — never fail a done reset on its notice
        log.warning("crm_member_authenticator_notice_failed member=%s error=%s", member_id, type(exc).__name__)
        return False
