---
id: OPS-03-member-account-recovery
title: "Agency member sign-in: change, forgot password, new phone, lost phone"
description: How an agency member changes or resets their password and replaces or recovers their authenticator app, what the agency owner does for a member who lost their phone, and the AA support runbook for the cases the agency cannot solve.
type: how-to
status: draft
owner: nghiep
audience: [staff, agent, engineer]
applies_to: [aa-crm-api, aa-crm-web]
last_reviewed: 2026-12-10
review_every_days: 90
related: [SEC-01-crm-controls, OPS-01-crm-slo]
---

# Agency member sign-in: change, forgot password, new phone, lost phone

Every AA Partner account signs in with a password and an authenticator app (two-step sign-in is required). This page
says what a member, the agency owner and AA support do when one of the two is forgotten, changed or lost. The design
is root ADR 0006b amendment A2 and ADR 0006f; the build notes are `docs/implementation-notes/AA-1397*.md`.

## For every member

| Situation | What to do |
|---|---|
| You want a new password | Settings > Your password > **Confirm it's you** (password and authenticator code again), then type the current password and the new one twice. The old password stops working at once. |
| You forgot your password | On the sign-in page choose **Forgot your password?**. AA Partner e-mails a code to your address (valid one hour). Type it with a new password, then sign in with the new password and your authenticator app as usual. |
| New phone, old phone still in hand | Settings > Your password > **Confirm it's you** with the old app, then **Replace my authenticator app**. In the new app add an account with the setup key the page shows (or, on the phone, open the link), type the new app's 6-digit code and choose **Switch to the new app**. The old app keeps working until then and stops working after. You stay signed in. |
| Lost the phone with the authenticator app | Ask your agency owner to reset it (Settings > Team > **Reset authenticator**). If you are the only owner, ask Adventure Asia support. You then sign in with your own password and set up a new app from the QR code. Your password does not change. |
| You were invited again after leaving an agency, or you already work for another agency on AA Partner | Your account still exists: the invitation page shows no one-time password. Sign in with your own password and authenticator app; use **Forgot your password?** or ask for an authenticator reset if needed. |
| The invitation page says it was opened before | If you chose your own password, sign in with it. If you never saw or never used the one-time password, ask the agency owner for a new invitation: it shows a new one-time password. |

An e-mailed code never replaces the authenticator app: the password reset needs the app at the next sign-in, and a
lost app needs the owner or AA support.

## For the agency owner

- **Reset a member's lost authenticator**: Settings > Team, the member's row > **Reset authenticator** > confirm.
  Do it only when you are sure the member is the one asking (for example by phone). The member's old app stops
  working, every session of theirs ends, and they get an e-mail saying the owner reset it. At their next sign-in they
  set up a new app after their own password. The reset is in Settings > Access log ("reset the authenticator app
  of ...").
- You cannot reset your own authenticator on the Team page: use Settings > Your password (new phone), or ask Adventure
  Asia support (lost phone).
- The owner never sees or sets a member's password. A member who forgot it uses **Forgot your password?**.

## For AA support (runbook)

Use this when the agency cannot solve it: the only owner lost their phone, or the owner cannot be reached.

1. Confirm who is asking with the agency owner or, for the owner themself, through the contact on file in the CIS
   agency record. Open a support ticket; its reference goes on the audit row.
2. Find the member id: CIS admin > Agencies (CRM) > the agency > Members (ids and roles only).
3. Reset: `POST /crm/ops/v1/tenants/{tenant_id}/members/{member_id}/authenticator-reset` with
   `{"ticket_ref": "<TICKET>"}`, as a `crm-platform-admin` (crm.ops.v1 1.19). The answer is
   `{member_id, authenticator: "reset", signed_out, notified}`. The CIS admin Agencies (CRM) page does not have a
   button for it yet (a follow-up next to its Deactivate member action); until then the tech lead makes the call with
   a `crm-platform-admin` WORKFORCE token. No AWS console step.
4. Tell the person: sign in with your own password, then scan the new QR code. They also get the AA e-mail.
5. Check: the agency's access log has `member_mfa_reset` (`allowed`, reason "by Adventure Asia support", the ticket).

Refusals: 409 `member_not_active` (removed or not yet joined: invite again), 409 `not_partner_account`, 404
`account_not_found` (the Cognito account is gone: remove and invite again), 503 `reset_not_configured` (the Infra
grant is not applied yet), 502 `reset_failed` (try again; the call is idempotent).

Every owner or support reset pages (`aa-identity-<env>-partner-admin-bypass`, AdminDeleteSoftwareToken). An expected page has a
`member_mfa_reset` row in the agency's access log at the same minute. No such row: treat it as an incident (follow
the alert text: find the user, disable it, sign it out everywhere).

**Forgot password and authenticator lost together**: the member uses **Forgot your password?** first (e-mailed code),
then the owner or AA support resets the authenticator. No AWS console step is needed for either.

## What is logged

- `password_change` (Settings > Your password), `member_mfa_reset` (owner, AA support or the member's own
  replacement; refused attempts, a wrong code of the new app included, as `denied` with the reason): the agency's access log, ids and codes only.
- The web logs `crm_web_password_step_up` (with the step-up cookie sizes), `crm_web_password_change`,
  `crm_web_authenticator_replace` and `crm_web_forgot_password_started`; the API logs `crm_member_authenticator_reset`.
  Never a password, a code or a token.
- The forgot-password reset itself happens on Cognito's managed login, so the CRM does not see it and the agency's
  access log has no row for it. Its audit trail is in AWS: every forgot-password event of the partner pool (code
  requested, code confirmed, new password set; managed login or API) is copied from CloudTrail into the log group
  `/aws/events/aa-identity-<env>-partner-password-reset`, kept 365 days (AA-CIS-Infra `identity_partner.tf`, root ADR
  0006b A2). Each event has the time, the source IP, the browser and the person's Cognito `sub` (not the e-mail
  address). It does not page: a reset is a normal action.

### A member says "I did not reset my password" (AA support)

1. Read the trail (read-only, one line):
   `aws logs filter-log-events --log-group-name /aws/events/aa-identity-dev-partner-password-reset --start-time <epoch ms> --profile aa365-sso --region us-west-1`
   (CloudTrail adds a few minutes; the CloudTrail event history keeps the same events 90 days).
2. Match the person: their `sub` is in `detail.additionalEventData.sub`; `aws cognito-idp list-users` with the filter
   `sub = "<sub>"` on the partner pool names the account.
3. A reset the member did not ask for means someone could read their mailbox. The authenticator still protects the
   account, but treat it as an incident: the member changes the mailbox password and uses **Forgot your password?**
   again, and the owner or AA support resets the authenticator after confirming the person (the reset also signs them
   out everywhere).
