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
is root ADR 0006b amendment A2 and ADR 0006f; the build notes are `docs/implementation-notes/AA-1397*.md` and
`AA-1399*.md` (a reset ends every session; the forgot-password trail; removed members).

## For every member

| Situation | What to do |
|---|---|
| You want a new password | Settings > Your password > **Confirm it's you** (password and authenticator code again), then type the current password and the new one twice. The old password stops working at once. |
| You forgot your password | Choose **Forgot your password?** (on the signed-out page, the invitation page, or the sign-in page). On AA Partner's own reset page type your e-mail address; AA Partner e-mails a code to it (valid one hour). Type the code and a new password twice (at least 14 characters; very common passwords are refused; the meter shows how strong it is), then choose **Sign in** and use the new password and your authenticator app as usual. The page says the same whether or not an account uses the address. No e-mail? Check the spam folder or choose **Send a new code**. Too many tries: wait up to an hour. |
| New phone, old phone still in hand | Settings > Your password > **Confirm it's you** with the old app, then **Replace my authenticator app**. In the new app add an account with the setup key the page shows (or, on the phone, open the link), type the new app's 6-digit code and choose **Switch to the new app**. The old app keeps working until then and stops working after. You stay signed in. |
| Lost the phone with the authenticator app | Ask your agency owner to reset it (Settings > Team > **Reset authenticator**). If you are the only owner, or the agency removed you, ask Adventure Asia support. Every AA Partner session of yours ends at once: each browser where you were signed in shows the sign-in page at its next step. Sign in with your own password (the e-mail address is filled in) and set up a new app from the QR code. Your password does not change. |
| You were invited again after leaving an agency, or you already work for another agency on AA Partner | Your account still exists: the invitation page shows no one-time password. Sign in with your own password and authenticator app; use **Forgot your password?** or ask for an authenticator reset if needed. |
| The invitation page says it was opened before | If you chose your own password, sign in with it. If you never chose one, ask the agency owner for a new invitation: its link opens the invitation page again, where you choose your password (AA Partner never e-mails you a temporary password). |
| The invitation page says the one-time sign-in has expired when you choose your password | The invitation's one-time sign-in lasts one day. If you already chose your password (for example in another tab), choose **Continue to sign in** and use it. Otherwise ask the agency owner for a new invitation. |

An e-mailed code never replaces the authenticator app: the password reset needs the app at the next sign-in, and a
lost app needs the owner or AA support.

## For the agency owner

- **Reset a member's lost authenticator**: Settings > Team, the member's row > **Reset authenticator** > confirm.
  Do it only when you are sure the member is the one asking (for example by phone). What happens:
  - the member's old app stops working at once;
  - every AA Partner session of theirs ends, in every agency they belong to: AA Partner refuses the sign-ins made
    before the reset, and each browser where they were signed in goes to the sign-in page at its next step, which asks
    for their password and then a new app (even if the browser still remembers the sign-in page);
  - they get an e-mail saying the owner reset it;
  - Settings > Access log shows two lines: "reset the authenticator app of ..." and "ended every session of ...
    (signed out everywhere)". "AA Partner refuses the old sessions; the sign-in service did not answer" means the
    sessions still end in AA Partner, but the sign-in service could not be told: nothing to do, it is still safe.
- You cannot reset your own authenticator on the Team page: use Settings > Your password (new phone), or ask Adventure
  Asia support (lost phone).
- The owner never sees or sets a member's password. A member who forgot it uses **Forgot your password?**.

## For AA support (runbook)

Use this when the agency cannot solve it: the only owner lost their phone, or the owner cannot be reached.

1. Confirm who is asking with the agency owner or, for the owner themself, through the contact on file in the CIS
   agency record. Open a support ticket; its reference goes on the audit row.
2. Find the member id: CIS admin > Agencies (CRM) > the agency > Members (ids and roles only).
   A member the agency removed (status `disabled`) can be reset too, for a person who lost the phone and is invited
   back: accepting a new invitation needs a sign-in, which needs the authenticator. Use the agency that removed them
   (its member row still names the person). The agency owner cannot do this one.
3. Reset: `POST /crm/ops/v1/tenants/{tenant_id}/members/{member_id}/authenticator-reset` with
   `{"ticket_ref": "<TICKET>"}`, as a `crm-platform-admin` (crm.ops.v1 1.19). The answer is
   `{member_id, authenticator: "reset", signed_out, notified}`. The CIS admin Agencies (CRM) page does not have a
   button for it yet (a follow-up next to its Deactivate member action); until then the tech lead makes the call with
   a `crm-platform-admin` WORKFORCE token. No AWS console step.
4. Tell the person: every open session of yours has ended; sign in with your own password, then scan the new QR code.
   They also get the AA e-mail. A removed member then accepts the new invitation the agency sends.
5. Check: the agency's access log has `member_mfa_reset` (`allowed`, reason "by Adventure Asia support", the ticket)
   and `member_sessions_end` (`signed_out_everywhere`, or `crm_sessions_only` when Cognito's sign-out failed: the
   CRM still refuses the old sessions; the person's Cognito refresh tokens then end at their own expiry, 7 days).

Refusals: 409 `member_not_active` (never joined: there is no account to reset; invite again), 409
`not_partner_account`, 404 `member_not_found` (the member row was deleted: use another agency where the person has a
row, or invite again), 404 `account_not_found` (the Cognito account is gone: remove and invite again), 503
`reset_not_configured` (the Infra grant is not applied yet), 502 `reset_failed` (try again; the call is idempotent).

Every owner or support reset pages (`aa-identity-<env>-partner-admin-bypass`, AdminDeleteSoftwareToken). An expected page has a
`member_mfa_reset` row in the agency's access log at the same minute. No such row: treat it as an incident (follow
the alert text: find the user, disable it, sign it out everywhere).

**Forgot password and authenticator lost together**: the member uses **Forgot your password?** first (e-mailed code),
then the owner or AA support resets the authenticator. No AWS console step is needed for either.

## What is logged

- `password_change` (Settings > Your password), `member_mfa_reset` (owner, AA support or the member's own
  replacement; refused attempts, a wrong code of the new app included, as `denied` with the reason) and, after an
  owner or AA support reset, `member_sessions_end` (how the sessions ended): the agency's access log, ids and codes
  only.
- The web logs `crm_web_password_step_up` (with the step-up cookie sizes), `crm_web_password_change`,
  `crm_web_authenticator_replace`, `crm_web_forgot_password_started` (managed login's page, setting off),
  `crm_web_password_reset` (the own page: step and outcome) and `crm_web_session_revoked` (a browser whose
  session was ended: where, why); the API logs `crm_member_authenticator_reset` and `crm_session_revoked`. Never a
  password, a code or a token.
- The forgot-password reset runs on AA Partner's own page (AA-1276, `WEB_OWN_PASSWORD_RESET` on) or, when that is off
  or someone uses managed login's own link, on Cognito's managed login. Either way the agency's access log has no row
  for it (the person is not signed in to an agency). The web logs `crm_web_password_reset` per step (outcome only);
  the web logs `crm_web_password_reset_throttled` when its per-visitor limit refuses a step, and the API logs
  `crm_password_reset_throttled` when its per-address limit does. Its audit trail is in AWS, in two places, both kept 365 days (AA-CIS-Infra
  `identity_partner.tf`, root ADR 0006b A2):
  - **the code request**: CloudTrail records the `ForgotPassword` API call of the own page, or managed login's
    `forgotPassword_POST`, and the rule copies it into the
    log group `/aws/events/aa-identity-<env>-partner-password-reset`. The event has the time, the source IP, the
    browser and the app client, but **not who** (no `sub`, no address: the person is not known yet);
  - **the new password set (the confirm step)**: managed login records **no** CloudTrail event for it (checked on
    Dev, S310: nothing between the code request and the next sign-in). Cognito's post-confirmation trigger runs for
    it, and the partner pool's trigger writes one line `{"event": "password_reset_completed", "sub": ..., "client":
    ..., "source": "PostConfirmation_ConfirmForgotPassword"}` into `/aws/lambda/aa-identity-<env>-partner-post-confirmation`.
    That is the record of who reset a password and when.
  Neither pages: a reset is a normal action.

### A member says "I did not reset my password" (AA support)

1. Find the person's `sub`: `aws cognito-idp list-users` on the partner pool with the filter `email = "<address>"`
   (read-only; ListUsers is not a monthly active user).
2. Read the confirm-step records (read-only, one line):
   `aws logs filter-log-events --log-group-name /aws/lambda/aa-identity-dev-partner-post-confirmation --filter-pattern '"password_reset_completed"' --start-time <epoch ms> --profile aa365-sso --region us-west-1`
   and keep the lines with that `sub`. The code requests around that time (IP, browser) are in
   `/aws/events/aa-identity-dev-partner-password-reset` (CloudTrail adds a few minutes; they name no person, so
   match them by time).
3. A reset the member did not ask for means someone could read their mailbox. The authenticator still protects the
   account, but treat it as an incident: the member changes the mailbox password and uses **Forgot your password?**
   again, and the owner or AA support resets the authenticator after confirming the person (the reset also signs them
   out everywhere).
