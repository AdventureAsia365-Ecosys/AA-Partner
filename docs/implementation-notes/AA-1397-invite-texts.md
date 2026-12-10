# AA-1397 — Member account recovery, part 2: invite and join texts tell the truth

The S309 first-sign-up run on Dev found that the invitation mail always promised "a one-time sign-in password on that
page", although an address that already has an account (a member of another agency, or anyone ever removed from an
agency: removal keeps the Cognito account `CONFIRMED`) gets no password and must sign in with their own. The join page
said an already-claimed invitation's account "is set up" when the person had never chosen a password, and neither
join page named the agency or the role. Part 1 (the step-up cookie) is in `AA-1397.md`; part 4 (authenticator reset)
in `AA-1397-authenticator.md`.

## Decisions

- **The mail words both cases instead of looking the address up.** At invite time the API could ask Cognito whether
  the address has an account, but the state can change before the claim (another invitation claimed in between), and
  one more Cognito call per invitation buys little. The mail says: new to AA Partner -> a one-time password on the
  page; already have an account (another agency, or an earlier time with this one) -> no password, sign in as usual;
  then the two ways back in (Forgot your password? on the sign-in page; the owner or AA support resets a lost
  authenticator). EN then VI in one mail, as before.
- **The join page words the exact case**, because the claim knows it: `created` (one-time password),
  `existing`, and for `already_claimed` the account state read with `ListUsers` by the claimed sub (`set_up` once the
  first sign-in finished, `not_set_up` while `FORCE_CHANGE_PASSWORD`). A directory failure never fails the claim: the
  answer leaves `account` out and the page words both cases ("If you already chose your own password ... If you never
  saw or never used the one-time password ..."). `ListUsers` is already on the API's IAM allow-list.
- **The claim answer names the agency and the role** (`agency` = `crm.tenant.display_name`, the label the mail
  uses; `role` = the invited role). The token holder already got both in the mail, so this reveals nothing new. A
  Content studio claim has neither, and the page then shows no "invites you" line.
- **Forgot your password goes through the web's sign-in route** (`/auth/sign-in?forgot=1&next=/join/accept`), which
  starts a normal code + PKCE attempt and sends the browser to managed login's `/forgotPassword` page with the same
  parameters as `/oauth2/authorize` (AWS: "Direct link with same parameters as /oauth2/authorize"). After the reset,
  managed login signs the person in and returns to `/auth/callback` like any sign-in; the step-up scope is never asked
  for. One PII-free log line `crm_web_forgot_password_started`. The reset itself happens in Cognito; the web and the
  API never see it, so there is no audit row for it here (see Should know).
- **Kit tokens** for every new style (`TEXT.*`, `SPACE.xs`): the kit lint's bulk suppressions only cover the old lines.
- The one-time password's one-day life (pool `temporary_password_validity_days`) is now said on the page (Problem 5:
  the link lives 7 days, the password 1 day).

## Changed

- API: `app/members/invitations.py` (`Claimed.agency/role/account`, `_account_set_up`, `TENANT_LABEL_SQL`),
  `app/members/mail.py` (invitation text). Tests: `tests/unit/test_aa1397_invite_texts.py` (new; `test_members.py`
  is at its code-health size baseline, so the new cases live in their own file).
- Web: `lib/invite.ts` (claim answer fields, sealed in the answer cookies; `claimHelp`, `invitedLine`,
  `FORGOT_PASSWORD_HREF`), `lib/oauth.ts` (`forgot` -> `/forgotPassword`), `app/auth/sign-in/route.ts` (`?forgot=1`),
  `app/join/invite/page.tsx`, `app/join/accept/page.tsx`, `lib/i18n.ts` (EN + VI; keys added, three values
  corrected: `join.temporaryHelp`, `join.existingHelp`, `join.alreadyClaimedHelp`). Tests:
  `tests/aa1397JoinTexts.test.ts`, `tests/team.test.ts`, `tests/joinInvitePage.test.ts`.
- `CONTEXT.md` section "Invitations" / "Web".
- The two join pages are split into small components (`ClaimedPanel`, `RecoveryLinks`, `StudioAccepted`, `acceptAs`)
  to stay within the code-health complexity limit of 10; `web/eslint-suppressions.json` pruned by one (a raw font size
  the kit tokens replaced).

## Tradeoffs

- The accept page names the agency only while the claim answer cookie lives (15 minutes). A first sign-in with
  authenticator enrolment can take longer; the page then keeps the generic text.
- "Forgot your password?" works only once the partner pool's account recovery is `verified_email` (AA-CIS-Infra part
  of this issue). Until that Infra change is applied, managed login answers the reset page with an error; Dev only,
  same wave.

## Should know

- Live check on Dev: invite the E2E mailbox address to the synthetic agency twice (a new address, then an address
  with an account), open each link and check the texts; then "Forgot your password?" from the join page with the
  e-mailed code.
- An audit row for a forgot-password reset would need a Cognito trigger (post-confirmation
  `PostConfirmation_ConfirmForgotPassword`) calling the CRM API; not built. Cognito's own user events are the record.
