# AA-1397 — Member account recovery, part 4: authenticator reset and the guides

A member who lost the phone with the authenticator app was stuck at the managed login's authenticator step (S309
first-sign-up run on Dev): the CRM API had no MFA call, and removing and inviting the member again brought back the
old `CONFIRMED` account with the old authenticator. Only deleting the Cognito user by hand worked. Part 1 (step-up
cookie) is in `AA-1397.md`, part 2 (invite texts) in `AA-1397-invite-texts.md`. The pool side (forgot password by
verified e-mail, the IAM grant) is AA-CIS-Infra; the decision is root ADR 0006b amendment A2.

## Decisions

- **Lost phone: the API deletes the software token (`AdminDeleteSoftwareToken`).** With MFA required and no other
  factor, Cognito answers the next sign-in (own password first) with `MFA_SETUP` and managed login shows the QR code
  of a new app. The password is never touched. No token registered (`ResourceNotFoundException`: never enrolled, or
  already reset) counts as a done reset: the next sign-in enrols one anyway.
- **Rejected: `AdminSetUserMFAPreference` with TOTP off** (the first draft of this lane). AWS documents that TOTP
  cannot be turned off for a user while the pool requires MFA (`SoftwareTokenMfaSettingsType`), and that the call does
  not reset an existing TOTP. The Infra grant, the ADR and this repo name `AdminDeleteSoftwareToken` instead.
- **boto3 / botocore 1.43.49 -> 1.43.82**: 1.43.82 is the first release whose cognito-idp model has
  `AdminDeleteSoftwareToken` (checked by reading each release's `service-2.json`). Patch-level bump inside 1.43.
- **Who may reset a lost authenticator**: the agency owner from the Team page (own agency, never oneself: 403
  `self_reset`, with a confirm step that asks to call the member first) and AA support from the L1 API
  (`crm-platform-admin`, ticket required, crm.ops.v1 1.19) for an only owner who lost the phone. Both run
  `app/members/authenticator.reset`: the member row is read inside the agency's own transaction (row-level security),
  so another agency's member is 404 `member_not_found`; inactive -> 409; another pool -> 409 `not_partner_account`.
  Then global sign-out (best effort) and an AA system mail to the person (`authenticator_reset_notice`, best effort).
- **New phone, old phone in hand (Settings > Your password)**: after the existing step-up ("Confirm it's you" with
  the old app), `POST /auth/password/authenticator {action: "start"}` calls `AssociateSoftwareToken` with the step-up
  token and shows the setup key and an `otpauth://` link; `{action: "verify", code}` calls `VerifySoftwareToken`
  (Cognito replaces the old token on SUCCESS) and `SetUserMFAPreference` TOTP enabled + preferred. The old app works
  until the new one is verified, so a mistake never locks the member out. No sign-out: the session stays.
- **No QR image on the Settings page yet**: the web has no QR library; adding one is a dependency decision. The setup
  key and the `otpauth://` link cover the case (every authenticator app accepts a setup key). Follow-up.
- **Audit**: one `member_mfa_reset` row per decided attempt on the member: `allowed` with `by_owner` /
  `by_aa_support` / `self`, or `denied` with the refusal (`self_reset`, `member_not_active`, `not_partner_account`,
  `account_gone`, `directory_not_configured`, `reset_not_configured`, `reset_failed`; for a member's own replacement
  `wrong_code`, `confirm_again`, `try_later`, `reset_failed`, `unavailable`). The member's own row goes through the
  server-only `POST /crm/v1/audit/authenticator-reset` (like `password_change`); the "start" step writes no row (it
  changes nothing). Both routes stay open on a lapsed plan (security upkeep, `app.plan_lapse.EXEMPT_ROUTES`).
- `authenticator.reset` reads the member through `_partner_account` (complexity limit 10).
- **Forgot-password audit (review fix):** the reset happens on managed login, so the CRM cannot write an access-log
  row for it. The audit trail is AWS-side (AA-CIS-Infra AA-1397 branch): every forgot-password CloudTrail event of the
  partner pool goes to the log group `/aws/events/aa-identity-<env>-partner-password-reset` (365 days, no page). The
  runbook's "What is logged" names it and adds the AA support steps for "I did not reset my password". The web's
  `crm_web_forgot_password_started` log line stays a usage signal only (it sees just the join-page link).
- No new threshold or setting: the only constant is the web's Cognito call timeout (technical-constant, as in
  `lib/passwordChange.ts`).

## Changed

- API: `app/members/authenticator.py` (new), `app/members/directory.py` (`reset_authenticator`, `ResetFailed`),
  `app/members/recovery.py` (`reset_member_authenticator`), `app/members/mail.py` (`authenticator_reset_message`),
  `app/mail/senders.py`, `app/mail_roles.py`, `app/audit_log.py` (`record_authenticator_reset`),
  `app/routers/team.py`, `app/routers/ops_member_mfa.py` (new: the support route; `ops.py` is at its code-health size
  baseline), `app/main.py`, `app/routers/audit.py`, `app/ops/serializer.py`, `app/plan_lapse.py`,
  `scripts/audit_codes.py`, `requirements.txt` (boto3 / botocore pin).
- Web: `app/auth/password/authenticator/route.ts` (new), `lib/authenticatorReset.ts` (new),
  `components/settings/AuthenticatorResetPanel.tsx` (new), `app/(crm)/settings/password/page.tsx`,
  `components/team/TeamAdmin.tsx` (Reset authenticator with confirm step), `lib/bff.ts`, `lib/crmApi.ts`,
  `lib/team.ts`, `lib/i18nAuthenticator.ts` (new), `lib/i18n.ts`, `lib/i18nAuditLog*.ts`, `lib/auditCodes.json`.
- Tests: `api/tests/unit/test_aa1397_authenticator_reset.py`, `api/tests/integration/test_aa1397_authenticator_reset.py`
  (tenant isolation and audit rows on PostgreSQL), `api/tests/unit/test_{audit_log,ops_contract,team_routes}.py`,
  `web/tests/aa1397AuthenticatorReset.test.ts`.
- Docs: `docs/operations/member-account-recovery.md` + `.vi.md` (member guide, owner steps, AA support runbook,
  the forgot-password audit trail and the "I did not reset my password" steps),
  `docs/operations/security-controls.md`, `CONTEXT.md`.

## Tradeoffs

- An owner can reset a member's authenticator on the owner's word alone (no maker-checker). The member is mailed and
  signed out, the reset pages AA (CloudTrail alert) and is in the access log; a takeover still needs the member's
  password. Revisit before prod (amendment A2 review).
- AA support resets through the API only: the CIS admin's Agencies (CRM) page has no button yet (follow-up next to its
  Deactivate member action).

## Should know

- Order on Dev: Infra apply (grant + `verified_email`) before the owner reset works; before it the reset answers 503
  `reset_not_configured` and writes a `denied` row. The member's own replacement needs no Infra change.
- Live check: owner resets the synthetic member, the member signs in with the password and sees managed login's QR
  page; access log shows "reset the authenticator app of ..." with "by the agency owner".
