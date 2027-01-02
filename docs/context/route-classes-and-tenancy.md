# Route classes, tenancy and data rules

> Detail page of [CONTEXT.md](../../CONTEXT.md): the three route classes and their token guards, `tenant_tx()`, row level security and the data rules.
> Moved from CONTEXT.md on 15/12/2026 (AA-1353), unchanged except that relative links now start from this
> folder; edit it here and keep CONTEXT.md short.

## Route classes (ADR 0006b decision 6)

| Prefix | Accepts | Then |
|---|---|---|
| `/crm/health`, `/crm/health/ready` | no token (rate limited per `CloudFront-Viewer-Address`, IPv6 per /64) | liveness / readiness |
| `/crm/public/v1` | no token: the inquiry form only (AA-936), served on the **client host** too (ALB rule `/crm/public/*`) | `GET forms/{key}`, `POST forms/{key}/submissions`; the form key decides the agency inside `intake_tx()`; Origin check, honeypot, consent, per-address limit (before any read) and per-form quota (charged only after every check), body streamed and capped at 32 KiB (413) |
| `/crm/ci/deploy-gate` | the Deploy Dev workflow's GitHub OIDC token only (`app/auth/ci.py`) | the deploy guard: unsafe only while a `DEPLOY_BLOCKING_KINDS` row runs or is queued due within 15 min (AA-993 G5; the set is empty since G4b); job counts as information |
| `/crm/public/v1/invitations/claim` | no token (AA-939): the invitation token in the body only; rate limited per address (`RATE_LIMIT_CLAIM_PER_MINUTE`) | `invitation_tx()`; creates or finds the partner-pool account |
| `/crm/public/v1/s/{token}` | no token (AA-943): the signed client link in the path only (43-character token, SHA-256 stored); served on the client host | `client_link_tx()`; GET the Stage 2 planning form (pages, branches, F2 prefill), POST the answers (Origin check, per-address limit, 32 KiB cap); 404 `link_not_found` for any unusable token |
| `/crm/public/v1/p/{token}`, `/crm/public/v1/portal/{token}` | no token (AA-946): the signed link in the path (purpose `proposal` / `portal`), plus in the portal the session cookie `__Secure-aa_portal_s` a verified e-mail code set (httpOnly, Secure, SameSite=Strict, Path = that portal's own path, 12 h; SHA-256 stored); served on the client host | `client_link_tx()` of the purpose; the proposal page and accept (409 `price_changed` / `terms_changed`), the portal home, codes, session, Stage 3 (403 `stage3_locked` before the deposit), e-sign v1 (AA-955: the envelope, guardian signing, the terms re-accept); writes: Origin check, per-address limit, 32 KiB cap; 404 `link_not_found` for any unusable link. Two per-address buckets (429 `rate_limited` + `Retry-After`): anonymous / pre-sign-in writes (proposal writes, sign-in code, code check) use `RATE_LIMIT_INTAKE_PER_MINUTE` (5); writes only a signed-in traveller can make (Stage 3, flights, passport scan, signing code, sign, companion invite, switch, sign-out) use `RATE_LIMIT_PORTAL_WRITE_PER_MINUTE` (30) when a session cookie is sent, else the intake bucket; a sent cookie also holds a slot of a third bucket (`RATE_LIMIT_INTAKE_PER_MINUTE`, 5) until the session check passes, so forged or stale cookies stay at 5 refused writes per address per minute (AA-953 follow-up; list in `docs/implementation-notes/AA-953-write-limit.md`) |
| `/crm/public/v1/traveller` | no token in the URL (AA-953, CRM-24a; §2.9 rule 1 for the portal): the web landing `/c/t/<token>` exchanges the link for the host-only cookie `__Secure-aa_portal_link` (httpOnly, Secure, SameSite=Strict, Path `/crm/public/v1/traveller`) and redirects to `/c/t`; the session cookie `__Secure-aa_portal_s` sits on the same path | `client_link_tx()` purpose `portal` (the cookie's token); the same home / code / session / Stage 3 / sign as the token routes, plus the "Who are you?" picker on `POST /session` (200 `pick` until a `traveler_id` is chosen; Fix E4), `POST /switch` (inside the address's group), `PUT /flights`, `POST /passport-scan` (write-only, 10 MiB body cap, five live scans), `GET /documents/{id}` (403 `document_write_only` / `document_not_shared` / `document_not_yours`), `POST /companions` (lead only); no cookie or a bad one: 404 `link_not_found`; the same two write buckets as the token routes |
| `/crm/public/v1/proposal[/pick\|/hold\|/accept\|/change-request]` | no token in the URL (AA-950, Fix B11): the host-only cookie `__Secure-aa_proposal_link` the web set when the client opened `/c/p/<token>` (httpOnly, Secure, SameSite=Strict, Path `/crm/public/v1/proposal`); served on the client host | `client_link_tx()` of purpose `proposal` (`app/proposals/public.py`); C-03 / C-04 / C-12 of a builder version (Keep / Swap, Choose later, the hold set, accept 409 `hold_expired`, Ask for a change); writes: Origin check, per-address limit, 32 KiB cap; no cookie or an unusable link: 404 `link_not_found` |
| `/crm/public/v1/r/{token}`, `/crm/public/v1/partner[/code\|/session\|/sign-out]` | no token (AA-1071): a sales partner's signed link: the intake link in the path (purpose `intake`), the view link by the host-only cookie `__Secure-aa_partner_link` the web set at `/c/a/<token>` (Path `/crm/public/v1/partner`), plus the session cookie `__Secure-aa_partner_s` an e-mail code set (12 h, SHA-256 stored); served on the client host | `partner_link_tx()` of the purpose (`app/partners/public.py`); the intake form (the public form's checks and answer) and its submission stamped with the partner; the view: code, session, the partner's trips and commissions (no traveller name or contact), sign-out; writes take the intake limiter per address; 404 `link_not_found` for any unusable link |
| `/crm/public/v1/calendar/{token}.ics` | no token header (AA-961): the 43-character feed token in the path only (SHA-256 stored), fetched by the member's calendar app; served on the partner host | `calendar_feed_tx()` (`app/calendar/public.py`); `text/calendar`, no names, titles or money; 404 `feed_not_found` for an unknown, revoked or expired token, an inactive member or a locked agency (subscribed calendars stop updating); public rate limit |
| `/crm/public/v1/unsubscribe/{token}` | no token header (AA-968): the 43-character token of one campaign mail in the path only (SHA-256 stored); served on the client host | `campaign_unsubscribe_tx()` (`app/campaigns/link_tx.py`); GET the agency name and whether the client is subscribed (per-address public limit), POST unsubscribe (the page and the RFC 8058 one-click POST; no per-address limit), POST `/resubscribe` (per-address limit); 404 `link_not_found` for any unusable token |
| `/crm/v1` | PARTNER x {AA-Partner web} only (AA-1036: `GET /me` also answers `crm_entitled` for the app switcher and `ai_paused` for the CRM banner; AA-1189 D6: `plan_lapse`, and 403 `crm_not_entitled` on every other route but a few once the CRM plan ended past its grace period, see "CRM plan lapse"; R3: `GET /add-ons` and `POST /add-on-requests`, owner only, relayed to CIS `tenant.addons.v1`) (the Dev EXTERNAL x {`cis-portal`} bridge was removed at AA-979 P2b: its tokens are 401) | `X-AA-Tenant-Id` + `tenant_tx(action=...)` (membership in `crm.member`, then the permission matrix); `GET /crm/v1/memberships` and `POST /crm/v1/invitations/accept` need no header |
| `/crm/ops/v1` | WORKFORCE x {`cis-admin`} | group `cis-admin` or `crm-platform-admin` reads, `crm-platform-admin` writes (AA-939: member deactivation, owner recovery; AA-941: the L1 console, section "L1 console" below). Every response passes the L1 key allow-list (`app/ops/serializer.py`). AA-979: `POST /tenants/{id}/studio-invitations` (the CIS staff relay of a Content studio invitation) takes any OPS caller, `cis-admin` included (section "Content studio invitations"). The Dev-only E2E CIS admin (root ADR 0006a A10b; a `cis-admin` token whose `email` claim is its address, `Caller.e2e_read_only`, `app/auth/e2e_staff.py`) is read-only: every `crm-platform-admin` write answers it 403 `e2e_read_only`. AA-1035 (crm.ops.v1 1.12, root ADR 0019 d4): the CIS desk groups `cis-customer_success` / `cis-support` read only the agencies CIS reports in their scope (`tenant.membership.v1` 1.3 `getStaffTenantScope`, M2M, cached 30 s; an answer about another identity or role than asked is refused; `app/ops/staff_scope.py`): 403 `tenant_outside_scope` outside it, the list filtered before any agency is opened, never a platform-wide read or a write (403 `missing_group`), support never the agency account (`/usage`, `/entitlements`: 403 `missing_group`, as CIS `tenant.book.account.read`), 503 `cis_unavailable` when CIS cannot answer; the studio invitation relay is scoped too, support sends again to the kept address only (crm-045), and a desk caller delivers only an invitation CIS (getTenantMembers of that tenant) reports as an invited `viewer` / `editor` membership (403 `owner_invitation_not_allowed` / `invitation_not_invited`; the owner seat stays with `cis-admin` / `crm-platform-admin`). AA-1035 (root ADR 0006a A10d): the Dev-only CIS customer_success E2E identity (`email` claim `e2e-cis-cs@`, groups exactly `cis-customer_success`, `Caller.e2e_no_write`, never `e2e_read_only`, which would open the A10b-1 invitation path) is refused outside dev / test / local (403 `e2e_read_only`), its desk reads are scoped by CIS like any customer_success member, and it writes nothing: `require_group` and the studio invitation relay refuse it with 403 `e2e_read_only` before any check. AA-1176 (root ADR 0006a A10h): the Dev-only E2E owner (`email` claim `e2e-owner@`, groups exactly `cis-admin` + `booking-admin`) is a plain `cis-admin` reader here (CIS relays its token for the Compliance Refresh evidence; no `crm-platform-admin`, so CRM writes answer `missing_group`), refused outside dev / test / local, with any other group set or a non-ASCII address (403 `e2e_read_only`), exempt from the administrator MFA switch, never a studio invitee. AA-1467 (root ADR 0006a A10h-2): the one other accepted set adds `crm-platform-admin` (`Caller.e2e_owner`); `require_group` still refuses it on every `crm-platform-admin` write (403 `e2e_read_only`) except `POST /tenants` and `POST /tenants/{id}/owner-invite` (`e2e_staff.E2E_OWNER_PLATFORM_WRITES`), which take it only for a synthetic agency (`is_synthetic` true on create; `tenancy.synthetic_agency` on the invite, the pilot excluded: 403 `e2e_synthetic_only`) and an E2E mailbox first owner (403 `e2e_read_only`). AA-1110 (root ADR 0006a A10j): the Dev-only E2E business owner (`email` claim `e2e-business-owner@`, groups exactly `cis-admin`, `Caller.e2e_no_write`) reads what a `cis-admin` reads and writes nothing: the class guard refuses an `e2e_no_write` identity (this one and A10d) on every method but GET / HEAD / OPTIONS (403 `e2e_read_only`), the studio invitation relay included; refused outside dev / test / local, with any other group set or a non-ASCII address (403 `e2e_read_only`), exempt from the administrator MFA switch, never a studio invitee. The one list of the E2E staff addresses is `e2e_staff.E2E_STAFF_IDENTITIES` |
| `/crm/staff/v1` | WORKFORCE x {`crm-staff`} | group `crm-ops` or `crm-support`; AA-971 (CRM-13b): support needs the owner's live grant, break-glass group `crm-ops`; every agency read through `support_tx()` as `crm_support_reader` (section "AA support access" below). AA-1019: the Dev-only CRM staff E2E identity (root ADR 0006a A10c, `email` claim `e2e-crm-staff@`, `Caller.e2e_synthetic_only`) is refused outside dev / test / local (403 `e2e_read_only`) and reaches synthetic agencies only, never the pilot agency, current or former (`crm.tenant.is_pilot`; the feed clears `is_synthetic` for good once it sees the marker, AA-1086 G9) (`ops_tx` / `staff_tx` / `support_tx`: 403 `e2e_synthetic_only`; the lists skip others). AA-1390: `GET /today/peers` relays the person's own token to the CIS and Booking counts routes (the guard keeps the verified principal and its token on `request.state.workforce`, this class only). The web console is section "AA staff console" below |
| `/crm/workqueue/v1` | WORKFORCE x {`cis-admin`, `booking-staff`} (AA-1389, root ADR 0025 decision 6: the CIS and Booking Today relays forward the person's own token; `booking-staff` is accepted by this class only, 403 `wrong_audience` on every other) | own guard (`app/auth/workqueue_guard.py`, set by `class_router`): 400 `no_params` for a query string, 503 `workqueue_disabled` when the admin setting `crm.ops.workqueue.serve_enabled` is off (crm-098; single approval, `crm-platform-admin` only, audited; unreadable = off) and in any environment but dev / test / local until root ADR 0025 Phase B (`PHASE_B_LIVE`), 503 `auth_unavailable` without a verifier, 403 `view_as_refused`, 403 `scope_refused` for the self-service scope `aws.cognito.signin.user.admin`, 429 `rate_limited` (`crm.ops.workqueue.serve_per_minute` 1-120, default 30, per person and `.serve_per_client_per_minute` 10-3000, default 300, per peer client; in memory per task, both windows checked before either is counted). The body limit charges a large body on any class path only to a pair that class accepts (403 `wrong_audience` otherwise). No group needed: no Partner group, a refused E2E identity or the pilot fence answer 200 `access: none`, the administrator MFA rule 200 `access: mfa_required`. `GET /counts` (contract `workqueue.counts.v1`, registry byte copy `docs/contracts/rules/`): counts only, `queues` empty until the CRM staff Today (its queues and counters, per group as in ADR 0025 6.4) adds the CRM keys; no database read but the settings snapshot refresh, no write, no outbound call (only the pilot fence's cached M2M read of CIS's fence switch for an E2E mailbox address, ADR 0025 T2) |

- One verifier (`app/auth/identity_verifier.py`, **byte copy** of AA-CIS-App `api/core/identity_verifier.py`, checked
  by CI job "Vendored CIS copies") holds every configured `(issuer, client)` pair; the class guard
  (`app/auth/route_guard.py`) then checks the pair against the class: no token or a bad token = 401, a good token of
  another class (`cis-admin`, `breakglass`, a partner token on ops, ...) = **403**. `breakglass` is accepted by no
  class. The guard sits on the router (`class_router()`), and a unit test calls every served path of each class with
  foreign tokens.
- **Operations staff MFA (AA-1111 S2, root ADR 0006c, crm-082; `app/auth/admin_mfa.py`).** After the class and group
  checks, a WORKFORCE session holding `crm-platform-admin`, `crm-ops` or `cis-admin` must show an authenticator code:
  the verified access token's Cognito `amr` claim holds `otp` (password + TOTP gives `["pwd", "otp", "mfa"]`, an
  e-mail code `["email_otp"]`). While the CRM setting `crm.platform.admin_mfa_required` (area platform, bool,
  maker-checker, no env override, default off) is on, a session without it is refused 403 `mfa_required` on every
  class; off, it is served and logged `staff_admin_mfa_check outcome=would_refuse` (`satisfied` when the code was used;
  one line per identity and outcome per 10 minutes). The desk groups (`crm-support`, `cis-customer_success`,
  `cis-support`), agency members (PARTNER pool: MFA always required, ADR 0006b) and the Dev-only E2E identities
  (A10b / A10c / A10d / A10h / A10j) are never checked. The claim is read from the verified token string, so the byte-copied
  verifier is unchanged. Enrolment and the switch-on order: AA-CIS-Infra `docs/runbooks/staff-admin-mfa.md`.
- Issuers and client ids come **only from the environment** (Terraform task definition); there are no code constants
  (public repo, DM-6.10). An unconfigured class accepts nothing. The EXTERNAL pool is configured nowhere since AA-979
  P2b (the Dev `cis-portal` bridge is gone; `COGNITO_EXTERNAL_ISSUER` / `COGNITO_CIS_PORTAL_CLIENT_ID` are no longer
  read), so an EXTERNAL token is unknown to the verifier: 401 on every class.
- Responses carry ids and roles only, never e-mail or names from the token.

## Tenancy and data rules

- **Fair share and body ceiling** (AA-969, CRM-37a security review; `docs/operations/slo.md`): every request-path
  transaction first takes a slot of `app/tenant_gate.py`: at most 2 of the pool's 3 connections for the whole request
  path (the third stays for the crm.job worker), at most `CRM_TENANT_MAX_CONCURRENCY` (default 2) per key and never
  every request slot to one key (ordinary holds capped at total - 1 = 1), handed out fairly (the waiting key holding
  the fewest slots first, so a calm agency gets the next free slot ahead of the busy agencies' queues). Work that
  holds its slot across a slow external call asks for a **long** slot (`tenant_tx(..., long=True)`: the AI draft, the
  document upload and download); at most total - 1 = 1 long slot is held at once, so one slot always serves short
  transactions. Keys: `tenant_tx()` the agency once the caller's membership was verified in this task, else the
  caller; `caller_memberships()` the caller; the anonymous contexts (intake, invitations, client links, calendar feed)
  one shared public key; Twilio webhooks `class:hook` for a hook id this task already resolved, else
  `class:hook-unknown`. 429 `tenant_busy` (503 `db_busy` for the anonymous keys) after `CRM_TENANT_SLOT_WAIT_MS` (4x for
  a long slot), then at most 10 s for a connection (503 `db_busy`). The agency class guard adds a
  per-member-per-agency ceiling (setting `crm.rate.member_per_minute`, 429 `rate_limited`) keyed by the canonical agency
  uuid only once the membership was verified in this task, else one `unverified` bucket per caller. An ASGI
  middleware (`app/bodylimit.py`) caps every request body before any route code runs (FastAPI parses JSON before the
  class guard): 1 MiB, the four upload routes their own cap + 64 KiB; 413 `body_too_large`. A body past 64 KiB on a
  class route is read only once its bearer token verifies (else 401 before more is buffered) and is charged to the
  verified budget (32 MiB, one identity at most one mail import); anonymous routes have their own 12 MiB budget, one
  passport scan per client address (503 `server_busy` when full); and a body past 64 KiB must keep 16 KiB/s after 20 s
  of grace, else 408 `body_too_slow`. `POST /crm/v1/documents` reads its JSON body after the class guard.
- **`tenant_tx(pool, caller, tenant_id, reader_role=None)`** (`app/tenancy.py`) is the only way request code reaches
  tenant data: one transaction; `SET LOCAL app.tenant_id`; the agency must exist and be `active`; the membership check
  by the token's `(iss, sub)` (never an e-mail lookup); `SET LOCAL app.member_role` and `app.actor`; optionally
  `SET LOCAL ROLE` to one allow-listed reader. A static test (`api/tests/unit/test_code_rules.py`) allows, outside
  `app/db.py`, `app/tenancy.py` and the `app/jobs/` queue modules, only asyncpg calls on `ctx.conn` written inside
  `async with tenant_tx(...) as ctx`; a pool, `request_pool()`, `acquire()`, an alias of `ctx.conn` or a call after
  the block fails.
- **`tenant_tx(..., action=Action.X)`** (AA-939): right after the membership check the permission matrix
  (`app/permissions.py`) refuses a role whose rule is DENY: 403 `role_forbidden` and a committed `denied` event. Every
  `tenant_tx(` call in `app/routers/` must pass `action=` (`test_code_rules.py`). It also records the member role for
  the margin serializer (`app/margin.py`).
- **`caller_memberships(pool, caller)`** (`app/tenancy.py`, AA-935) lists the caller's agencies before any tenant is
  chosen: one transaction that sets `app.caller_iss` / `app.caller_sub` from the verified token (never
  `app.tenant_id`), read by the crm-004 SELECT-only policies `member_self_lookup` and `tenant_member_lookup` (TO
  `crm_app` only). Inside `tenant_tx()` those settings are unset, so `tenant_isolation` alone decides.
- **`provisioning_tx(pool, tenant_id, actor=...)`** is the platform context that creates an agency and its first
  members (no membership exists yet): `app.tenant_id` = the new agency, `app.actor` = `seed:*` / `platform:*`. Only
  `app/agencies.py` and the seeder may use it (`test_provisioning_tx_is_used_only_by_the_provisioning_modules`);
  `/crm/v1` request code never does.
- **`intake_tx(pool, public_key)`** (AA-936) is the public form's context: it sets `app.intake_key` from the URL key,
  read by the crm-005 SELECT-only policy `intake_form_public_lookup` (TO `crm_app`), then `app.tenant_id` = the
  form's agency (which must be active) and `app.actor` = `intake_form:<id>`. Unknown, disabled or locked = 404
  `form_not_found` (keys cannot be probed). Only `app/intake/public.py` may open it.
- **`invitation_tx(pool, token_hash_hex)`** (AA-939) is the invitation claim / accept context: it sets
  `app.invite_token_hash`, read by the crm-008 SELECT-only policy `invitation_token_lookup` (TO `crm_app`); the
  invitation found decides the agency (must be active), `app.actor` = `invitation:<id>` (audit actor kind `user`).
  Unknown token or locked agency = 404 `invitation_not_found`. The row is then re-read `FOR UPDATE`, so two claims
  or two accepts of one invitation run one after the other. Only `app/members/invitations.py` may open it.
- **`client_link_tx(pool, token_hash_hex)`** (AA-943) is a client page opened from a signed link (the Stage 2
  planning form C-02): it sets `app.client_link_hash`, read by the crm-012 SELECT-only policy
  `client_link_token_lookup` (TO `crm_app`, live links only: not expired, revoked or trashed); the link decides the
  agency (must be active) and `app.actor` = `client_link:<id>` (audit actor kind `traveler`); the row is re-read
  `FOR UPDATE`. Any unusable token is 404 `link_not_found`. Only `app/intake/stage2_public.py` may open it; AA-946
  adds the purposes `proposal` (`app/proposals/public.py`) and `portal` (`app/portal/public.py`), each module opening
  only its own purpose.
- **`calendar_feed_tx(pool, token_hash_hex)`** (AA-961) is a member's ICS feed fetched by a calendar app: the token's
  SHA-256 sets `app.calendar_feed_hash`, read by the crm-027 SELECT-only policy `calendar_feed_token_lookup` (TO
  `crm_app`, active and unexpired feeds only); the feed decides the agency (must be active) and the member (must be
  active), `app.actor` = `calendar_feed:<id>` (audit actor kind `user`; the crm-027 guard lets it touch only that
  feed's fetch counters). Any unusable token is 404 `feed_not_found`. Only `app/calendar/public.py` may open it.
- **`payment_session_tx(pool, txn_ref)`** (AA-1072) is a payment gateway's webhook (the VNPay IPN, the Dev stub
  gateway): the merchant transaction reference the gateway names sets `app.payment_txn_ref`, read by the crm-057
  SELECT-only policy `payment_session_ref_lookup` (TO `crm_app`, live sessions only); the session decides the agency
  (must be active), `app.actor` = `job:crm_payment_hook`. Any unusable reference is 404 `session_not_found` (the route
  answers VNPay's `01`). The gateway signature is checked with the agency's own secret before anything is written.
  Only `app/payments/gateway.py` may open it (`test_code_rules.py`).
- **`ingest_tx(pool, local_part)`** (AA-945) is the forward-in mail's context: the recipient's local part (an
  unauthenticated sender chose it) sets `app.ingest_local_part`, read by the crm-015 SELECT-only policy
  `ingest_address_lookup` (TO `crm_app`, active and live addresses only); the address decides the agency (must be
  active), `app.actor` = `job:crm_mail_ingest`. Unknown, inactive or a locked agency = 404 `address_not_found` (the mail
  is discarded, card R). Only `app/mail/ingest.py` may open it.
- **`staff_tx(pool, tenant_id, actor="support:<sub>" | "breakglass:<sub>", statuses=...)`** (AA-971) is AA staff
  opening, ending or looking up their **own** support / break-glass session in one agency (audit kinds `support` /
  `breakglass`, login role `crm_app`, the session rows only; crm-033 `crm.guard_support_access` binds each row to its
  actor). Only `app/support/sessions.py` may open it.
- **`support_tx(pool, caller, tenant_id)`** (AA-971) is AA staff **reading** one agency: the caller's newest session
  there (by WORKFORCE `(iss, sub)`) must be active, unexpired and, for support, inside the owner's live grant, on every
  request; then `app.actor` = `support:<sub>` / `breakglass:<sub>` and `SET LOCAL ROLE crm_support_reader` (named
  columns of four non-F1 tables, no write privilege). Refusals are 403 (`no_support_session`,
  `support_session_ended`, `support_access_expired`, `tenant_locked`) with a committed `denied` event.
  **`as_login_role(ctx)`** steps out of the reader for one block (the party's display names, only when the session
  shows identity). Only `app/support/reads.py` opens / calls them (`test_code_rules.py`).
- **`system_tx(pool, tenant_id, actor="job:<kind>")`** (AA-936) is a job's context in one agency (no member):
  `app.tenant_id` from the job payload, the agency must be active, the same audit queue as `tenant_tx()` with
  `actor_kind = system`. Actors `job:` / `seed:` only. Only the job handler modules (`app/intake/process.py`) and the
  seeder may open it. S291 (AA-838, `app/tenant_status.py`): inside one Booking sync run of one agency (a `memo`
  scope, `BookingSync.__call__`) the job contexts reuse the first `active` status read; any other answer is never
  kept, and every writer that moves an agency away from `active` (CIS feed locks, AA lock / trash in
  `app/ops/console.py`, offboarding, tenant erase) calls `tenant_status.leaving()` in its transaction, which drops the
  agency from every open scope of the process at once (a unit test refuses a writer without it). A change made in
  another process reaches a run at its end at the latest. Every other job (intake, campaigns, imports, dispatch, mail
  import), `tenant_tx()`, `platform_tx()`, the feeds and the public contexts read the status every time.
- **`platform_tx(pool, tenant_id, actor="platform:<staff sub>", statuses={"active"})`** (AA-939, AA-941) is AA staff
  in one agency (L1 console, `/crm/ops/v1`, audit kind `aa_ops`): the crm-008 guards let this actor remove the last
  owner, open / complete an owner recovery and write entitlements. `statuses` = the agency statuses the call may meet
  (default active only; reads all four; lock / unlock and entitlements active + locked; a job retry active +
  offboarding); a missing agency is 404 `tenant_not_found`, a refused status 409 `tenant_locked` / `tenant_status`.
  Only `app/members/recovery.py` and `app/ops/console.py` may open it, and only `app/routers/ops.py` (writes need the
  WORKFORCE group `crm-platform-admin`) calls their platform functions; the helpers a platform context is handed
  (`offboarding.raise_request`, `team.create_invitation`, `queue.retry_failed`) are called only from their module
  and the console (code-rules tests). AA-978: an owner recovery (open / complete) also meets an agency the CIS feed
  locked for want of an owner (`lock_source = cis_membership`), and completing it unlocks the agency; any other lock
  stays 409 `tenant_locked`.
- **`membership_feed_tx(pool, tenant_id)`** (AA-978) is one CIS `tenant.membership.v1` event in one agency: actor
  `platform:feed-tenant-membership` (audit kind `aa_ops`), opened for an agency in any status and also for a CIS
  tenant the CRM has no agency for (`ctx.status` None; the event is still recorded in `crm.membership_inbox`). Only
  `app/cis/membership_feed.py` may open it (code-rules test).
- **crm-008 membership rules** (DB, whatever the API code does): inside a member request only an owner writes
  `crm.member` / `crm.member_invitation` (CRM02); a member's identity (`tenant_id`, `cognito_iss`, `cognito_sub`) is
  fixed outside platform contexts; no crm_app session deletes a member; an invitation moves only itself, pending ->
  claimed -> accepted (or expires); the last active owner stays unless a platform context acts (CRM01); a crm_app
  session without `app.actor` writes none of these tables.
- **`lifecycle_tx(pool, tenant_id, actor=..., statuses=...)`** (AA-942) is a lifecycle job's context in one agency
  (`job:crm_lifecycle`, `job:crm_offboard`): the audit queue of `system_tx()`, and the agency statuses the caller names
  (default active / locked: a locked agency still has retention; the erase step opens an `offboarding` one). Only
  `app/lifecycle/{job,offboarding}.py` may open it (`test_lifecycle_tx_is_used_only_by_the_lifecycle_jobs`).
  **`as_eraser(ctx)`** switches an open context to `crm_eraser` for one call of the crm-010 deletion functions inside a
  savepoint (a failed call rolls the role back too); only `app/lifecycle/erase.py` calls those functions
  (`test_only_the_erase_module_calls_the_deletion_functions`).
- The DB lint also accepts `<param>.conn` in a function whose parameter is annotated with a context type
  (`TenantContext`, `SystemContext`, `ProvisioningContext`, `AnyContext`, `LifecycleContext`): helpers such as `app/pipeline.py` take the
  open context, they never open one.
- **Agency provisioning** (`app/agencies.py`): on `dev` / `test` / `local` an agency with `is_synthetic = false` is
  refused with **422** `synthetic_required` (card CRM-07 R test); on `prod` a synthetic one with 422
  `synthetic_not_allowed`. Names are NFC-normalised (a Vietnamese name round-trips byte for byte). Creating the same
  agency again converges (label, locale, roles), never flips `is_synthetic`, never re-activates a disabled member.
- **Base table template** (`api/db/templates/tenant_table.sql`, design v3 §3.2): `tenant_id`, `created_at`,
  `created_by`, `updated_at`; trash columns `deleted_at`, `deleted_by`, `purge_after` from the first migration (set
  together); ENABLE + FORCE RLS with one `tenant_isolation` policy `TO` the six CRM roles (`crm_owner`, `crm_app`,
  the four readers; never PUBLIC, ecosystem catalogue rule b); the `updated_at` trigger; a status column as
  `TEXT + CHECK` plus rows in `crm.status_transition` and its trigger. The integration test
  `test_every_crm_table_follows_the_base_template` checks every table in schema `crm` except the listed platform
  tables (`job`, `status_transition`).
- **Dev holds synthetic agencies only** (`crm.tenant.is_synthetic`, ADR 0010 decision 3); real agencies only after the
  Go-real gate (AA-980).
- **Field encryption** (`app/vault/`, design v3 §4.1–4.2, AA-934): one data key (DEK) per agency per purpose
  (`vault`, `docs`, `integration`, `scrub`, `ops_release`, `export`, `mail`), generated by KMS (`alias/crm-<env>/data`,
  encryption context exactly `{tenant_id, purpose}`) and stored only wrapped in `crm.tenant_key` (the Dev DEK store;
  S3 at Go-real), unwrapped DEKs cached about 5 minutes per process. Every personal field is a `*_enc` value
  `key_version ‖ nonce ‖ ciphertext ‖ tag` (AES-256-GCM, AAD = tenant ‖ table ‖ column ‖ row id); exact search and
  dedupe use `*_bidx` blind indexes (HKDF of the tenant's oldest live vault DEK, truncated HMAC). Request code uses
  `Vault(keys, ctx)` inside `tenant_tx()`; a value that does not open (another tenant's, moved, tampered) raises 403
  `decrypt_denied` and leaves an `audit_event` with outcome `denied` that survives the request's rollback.
  `KeyProvider.rotate` adds a DEK version, `rewrap` moves every DEK to another KEK without touching ciphertext (BYOK
  path), `destroy` crypto-shreds an agency. Integration secrets (`crm.integration_credential.secret_enc`) open only
  through `Vault.decrypt_secret`, allowed by lint in the dispatcher, webhook and health-check modules and the mail
  sender `app/mail/sender.py` (AA-945; the mailbox health check opens credentials through it), the text-message sender
  `app/messaging/sender.py` (AA-958) and the agency's own payment gateway `app/payments/gateway.py` (AA-1072: the pay
  URL signer, the IPN check and the Dev stub); no route
  response model may carry a `*_enc`, `*_bidx`, `secret*` or `wrapped_dek` field (`tests/unit/test_vault_rules.py`).
- **Audit** (`crm.audit_event`, append-only, codes and random ids only): `ctx.audit(...)` queues an event; `tenant_tx()`
  writes all of them on success and only the `denied` ones (committed) when the block raises. Partitions, export,
  retention and the access log: section "F5 audit" below (AA-940).
- **`audit_export_tx(pool, tenant_id)`** (AA-940) is the audit export's read context in one agency: `app.tenant_id`,
  `app.actor` = `job:crm_audit_export`, no audit queue; unlike `system_tx()` it accepts a locked or trashed agency (an
  offboarded agency is exported until its partitions drop). Only `app/audit_export/{export,verify,retention}.py` may
  open it (`test_audit_export_tx_is_used_only_by_the_audit_export_jobs`); the crm-007 platform functions (agency list,
  partition maker, drop) are called from `app/audit_export/registry.py` only.
- Personal data never goes into `crm.job` (payloads and results are ids only, `app/jobs/payload_guard.py`, checked at
  enqueue, on every result and by a static scan of `enqueue(...)` calls), into logs (JSON renderer scrubs, with the F3
  pass-2 detectors since AA-938, ids only by rule), into Sentry (`send_default_pii=False`, scrubbing) or into an LLM
  prompt unscrubbed (F3, AA-938).
