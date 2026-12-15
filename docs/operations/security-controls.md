---
id: SEC-01-crm-controls
title: "AA-Partner input validation and sign-in protections"
description: Where each kind of input the CRM accepts is checked and how, what protects the agency sign-in against password guessing and automated sign-in attempts, how a member changes their own password, and how a forgotten password or a lost authenticator is recovered.
type: reference
status: draft
owner: nghiep
audience: [engineer, agent, cio]
applies_to: [aa-crm-api, aa-crm-web]
last_reviewed: 2026-12-08
review_every_days: 90
related: [SEC-01, OPS-01-crm-slo, ARCH-06-partner]
---

# AA-Partner input validation and sign-in protections

One page that lists, per kind of data, where the CRM checks its input, and what protects the agency sign-in. It
summarises rules that live in code, in `CONTEXT.md` and its pages under `docs/context/`; when they differ, the code wins and this page is fixed in the
same PR. The ecosystem security baseline is the root `docs/security/baseline.md` (SEC-01).

## Input validation per data item

Rule of the house: every request body is a Pydantic v2 model (most with `extra="forbid"`), every path id is typed,
and a value that fails its check is refused with 422 and a stable error code before any database work. The database
then repeats the important rules as `CHECK` constraints, so a bug in one layer is caught by the other.

| Data item | Where it enters | Check | Enforced in |
|---|---|---|---|
| Request body size | every route | 1 MiB by default, the upload routes their own cap; a slow large body is cut off | `api/app/bodylimit.py` (413 `body_too_large`, 408 `body_too_slow`) |
| Record ids | path and body of the agency routes | UUID type; the row must belong to the caller's agency (row level security) | FastAPI path types; `tenant_tx()` |
| Signed client and partner links | `/c/*` landings, public routes | shape check, signature, purpose, expiry; any unusable link answers 404 `link_not_found` | `app/routers/client_pages.py`, `app/partners/public.py` |
| E-mail address | travellers, members, intake forms | trimmed and lower-cased before it is indexed; stored encrypted | `app/vault/blind_index.py` |
| Phone number | travellers, text messaging | parsed and normalised to E.164 (libphonenumber); a number that does not parse is stored but never matched | `app/vault/blind_index.py`, `app/messaging/webhook.py` |
| Free text (names, notes, messages) | agency routes, client pages, intake | `max_length` on each model field; no HTML is rendered from it (React escapes on output, invoices escape every value) | the route models; `api/app/invoices/render.py` |
| Money and currency | proposals, ledger, payments | decimal amounts, ISO 4217 currency codes, database `CHECK` constraints on kinds and signs | the route models; the `crm-0NN` migrations |
| Dates and times | trips, tasks, schedules | ISO 8601 types; agency-local day rules in the service layer | the route models |
| Uploaded documents | document upload, passport scan | allowed types only (PDF, JPEG, PNG, WebP, HEIC), the type is read from the file's own bytes (magic numbers) and must match the declared one, size cap per route | `app/documents/service.py` |
| Inbound mail HTML | mail import | kept as received and shown only inside a sandboxed frame with no script, no same-origin access and its own content security policy | `web/lib/mail.ts` (`htmlFrame`) |
| Webhook calls (text messaging, payments) | vendor webhooks | the vendor's request signature is verified before the body is read for meaning | `app/messaging/signature.py`, `app/payments/` |
| Query and paging parameters | list routes | typed, bounded page sizes | the route signatures |

## Sign-in protections

Agency members sign in through the Cognito managed login of the partner pool; the CRM never sees a sign-in password.
This section is the written statement of the controls against credential stuffing and password guessing (OWASP ASVS
5.0 V6.1.1); each line says where the control is configured.

| Control | What it does | Configured in |
|---|---|---|
| Second factor required | password, then an authenticator app code, for every member (pool MFA `ON`, TOTP, no SMS). A guessed or stuffed password alone never signs in. | AA-CIS-Infra `accounts/aa365/identity_partner.tf` (`mfa_configuration`) |
| Password rules | at least 14 characters, any characters (no composition rules); temporary passwords from an invitation live one day and are replaced by the member's own on the invitation page (at the first sign-in when `WEB_FIRST_PASSWORD_CHECK` is off) | same file, `password_policy` |
| Lockout on repeated failures | Cognito counts failed sign-ins per user: after 5 failures each further failure locks the user out for 2^(n−5) seconds, capped at about 15 minutes; attempts during a lockout are refused and do not lengthen it; the count resets after a successful sign-in or 15 minutes without attempts. Built into every Cognito user pool whatever its tier, with no setting to change it; AWS notes the behaviour "is subject to change". | AWS (inherited); AWS Cognito developer guide, "Authentication flow things to know" |
| No permanent lockout | the lockout is temporary and capped, so a third party who knows an e-mail address can delay that member's sign-in by at most about 15 minutes at a time, never disable the account. The second factor means the attacker gains nothing by trying. | AWS (inherited) |
| No account discovery | the app client answers the same way for an unknown user and a wrong password | `prevent_user_existence_errors` on the `partner-web` client |
| No self sign-up; recovery keeps the second factor | people are created only by the invitation flow. A forgotten password is reset with a one-hour code sent to the verified e-mail address (the CRM's own "Forgot password" page, AA-1276; managed login's link remains as a fallback), but the authenticator is still asked at the next sign-in, the code request is kept 365 days in the AWS log group `/aws/events/aa-identity-<env>-partner-password-reset` (CloudTrail copy, without the person), and the finished reset is logged with the person's sub by the partner pool's post-confirmation trigger (`password_reset_completed`, 365 days; the CRM does not see the reset); a lost authenticator is reset only by the agency owner (never their own) or AA support with a ticket, each reset audited, paged and mailed to the member (AA-1397, `OPS-03-member-account-recovery`) | `allow_admin_create_user_only`, `account_recovery_setting` `verified_email`, EventBridge rule `identity_partner_password_reset` and the `partner-post-confirmation` trigger (AA-CIS-Infra); CRM `app/members/authenticator.py` |
| Request rate limits per address | a web ACL in front of the pool blocks an address that sends more than 100 sign-in calls or managed-login form posts, or 1,000 requests of any kind, in 5 minutes (Dev values); Cognito's own API quotas throttle on top (`TooManyRequestsException`) | AA-CIS-Infra `identity.tf` web ACL `<prefix>-pools` (`identity_waf_enabled`, `identity_waf_signup_rate_limit`, `identity_waf_global_rate_limit`), associated with the partner pool in `identity_partner.tf` |
| The CRM's own public routes | invitation claim, client e-mail codes and intake forms have per-address limits; values are settings (`crm.rate.*`) or the `RATE_LIMIT_*` values listed in `CONTEXT.md`; a refused call answers 429 `rate_limited` with `Retry-After` | `api/app/ratelimit.py` and the settings |
| Logged failures | failed sign-in callbacks are logged by the CRM web (`crm_web_sign_in_failed`, code and status only); changes to the pool outside Terraform and admin password or MFA calls raise an alert | CRM web logs; AA-CIS-Infra `identity_partner.tf` alerts |

## Changing your own password

Every member can change their own password on Settings > Your password (ASVS V6.2.2, V6.2.3):

1. **Confirm it's you.** The page starts a fresh sign-in (password and authenticator code again) that alone asks
   Cognito for the self-service permission. The web keeps its tokens only on the server side, sealed, for at most 15
   minutes, and refuses one that belongs to another person or comes from a sign-in made before "Confirm it's you" was
   clicked. A refused or cancelled confirmation goes back to the page with the member still signed in.
2. **Current and new password.** Both are needed. The web refuses a new password equal to the current one and one of
   the 3,000 most common passwords that meet the 14-character rule (ASVS V6.2.4 for the change), then Cognito checks
   the current password and the policy and throttles repeated attempts.
3. **After.** A successful change ends the confirmation. AA-1397: the step-up tokens are sealed in two cookies (access
   and refresh token) so neither passes the browser's 4 KB cookie limit; the callback refuses a step-up whose cookie
   would (`cookie_too_large`, logged with the sizes) instead of logging "ok" for a cookie the browser drops. The same
   confirmation lets a member with a new phone replace their authenticator app (Settings > Your password: a new
   setup key, verified with a code of the new app before the old one stops working). Each attempt that reached a decision is one access-log row
   (`password_change`, with the outcome only), also on a lapsed plan; a session with no agency picked yet cannot
   change the password. No password is stored or logged by the CRM.

## The first password of an invited member

AA-1276, root ADR 0006f amendment A1 (S311): the invitation page asks the new member to choose their first password
(twice) instead of showing the one-time password. The web refuses a password under 14 characters and one of the same
3,000 most common passwords before Cognito sees it (ASVS V6.2.4 for invitations), then sets it through the public
Cognito sign-in API with the one-time password (no `Admin*` call). Cognito then asks for the authenticator app; the
web drops that half-finished sign-in and holds no token. "Continue to sign in" opens managed login with the address
filled in, where the member types the chosen password and sets up the authenticator app. Passwords are never stored or
logged; one log line `crm_web_first_password` carries the outcome code only. The switch is the web setting
`WEB_FIRST_PASSWORD_CHECK` (on unless `false`; off = the page shows the one-time password, as before).

AA-1276 slice 2, root ADR 0006f amendment A2 (S311): **Forgot your password?** opens the CRM's own reset page
(`/auth/forgot`, web setting `WEB_OWN_PASSWORD_RESET`, on unless `false`): the e-mail address, then the one-hour code
from the e-mail and the new password twice (the same 14-character and common-password checks before Cognito sees it,
a strength meter), then **Sign in** with the new password and the authenticator app. The page answers the same whether
or not an account uses the address (no account discovery), and each step is throttled per visitor address (counted by
the CRM web on the address CloudFront saw for the browser, because behind the web's NAT the API sees one address for
every visitor; CRM setting `crm.rate.password_reset_per_ip_per_hour`, 30) and per e-mail address (counted by the API;
`crm.rate.password_reset_per_address_per_hour`, 5; the API sees only a one-way digest of the address). A new
invitation to an account that never finished its first sign-in no longer makes Cognito e-mail a temporary password
when nothing else needs that account: the claim deletes it and creates it again without any Cognito e-mail, and the
invitation page has the person choose the first password. When another live invitation of the same person is bound
to the account (opened before the first sign-in), the claim keeps the account so both invitations stay acceptable,
and Cognito e-mails its temporary password as before.

Not covered by the list, accepted in the ADR: managed login's own **Forgot your password?** link, which managed login
cannot hide or point elsewhere (disabling self-service recovery would also stop the CRM's own page).

## Tokens in URLs

Some links carry a random capability token in their path because the client opening them has no session yet: the
client link landings (`/c/p`, `/c/t`, `/c/a`), the calendar feed and the unsubscribe link. Each token is random, made
for one purpose, stored only as a hash and can be revoked. The landings exchange the token for a host-only cookie at
once and redirect to a URL without it, and those pages send `Referrer-Policy: no-referrer`.
