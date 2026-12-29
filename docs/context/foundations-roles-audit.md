# Foundations, audit, roles and the L1 console

> Detail page of [CONTEXT.md](../../CONTEXT.md): F1 / F2, the F5 audit, F4 roles and team, and the L1 console.
> Moved from CONTEXT.md on 15/12/2026 (AA-1353), unchanged except that relative links now start from this
> folder; edit it here and keep CONTEXT.md short.

## F1 / F2 complete (AA-937, CRM-09)

- **Reveal** (`app/travellers/reveal.py`): `reveal(ctx, vault, traveler_id, field, reason)` is the only agency path to
  an F1 field beyond the display name (names, e-mail, phone, DOB, nationality, passport, emergency contact, health
  codes). A reason code is required (`contact_client`, `prepare_booking`, `verify_identity`, `client_request`,
  `fill_forms`, `ops_handoff`, `other`); one `reveal` event per field in the same transaction. Every role may reveal
  (design §4.6). Health codes come back only while the traveller's latest `health_data` consent is true (else 409
  `health_consent_withdrawn` and a denied event). **No public route may reach it**: `tests/unit/test_reveal_boundary.py`
  walks the import graph of every router under `/crm/public` or `/crm/client` (found by `APIRouter(prefix=)`, by
  `class_router(<RouteClass>)` and by the live routes). **Reveals per member per hour** (design §4.4):
  `app/observability/reveal_meter.py` counts committed allowed reveals (fields and document downloads) per agency and
  member over a sliding hour; the job sampler logs the peak (`reveal_peak`), and 60 in an hour logs `crm_bulk_reveal`
  and raises the ops check `bulk_reveal` (one AA ops e-mail per member and hour; S263, was an Infra alarm). A traveller sees their own record only through
  `app/travellers/self_reveal.py` `traveller_self_reveal(session)` (masked passport, own trip only).
- **List views** (design §4.4): the board, the client directory (`GET /crm/v1/travelers`; exact search by e-mail /
  phone blind index or name tokens confirmed after decrypting is `POST /crm/v1/travelers/search`, the term in the body,
  and `GET ?q=` answers 422 `search_by_post`; the web keeps the term in a sealed 15-minute cookie on `/clients`, never
  in a URL) and a trip's document list decrypt display names (file
  names) only and write one `list_view` event per load with the ids shown (`audit_event.object_ids`). No contact data
  and no partial digits in any list; the profile shows which fields are filled, not their value. A view that shows
  more ids than one event holds (the CHECK: 200) is written as several events of the same action and request id
  (`app.audit.queue_event` + `id_parts`, used by every context's `audit()`; AA-1270: the board of an agency with more
  than 200 named cards answered 500).
- **Client profile** (`GET /crm/v1/travelers/{id}`, one `view` event naming the related travellers and documents
  shown in `object_ids`; the trip page's `view` names its party the same way): masked F1, consent (latest per purpose), the F2
  profile (bands and codes, reached through `traveler.profile_token_enc`), relationships, trips with the age band at
  departure, documents. Edits: F1 fields (encrypted, blind indexes in step, 409 `duplicate_traveler` on a known e-mail
  or phone), the F2 profile, health codes (`PUT .../health`, consent required, dietary / mobility mirrored to F2),
  relationships (the DB writes the inverse; an explicit referrer relation overwrites the intake's
  `referrer_traveler_id`), the party of a trip (`trip_traveler` + `trip_party` together; a
  companion needs a name only).
- **Age band at departure** (R32): recomputed only when a DOB or a trip's start date really changes, or for the one
  new row when someone joins a trip; one `age_band_recompute` event per run (`app/travellers/age_bands.py`).
- **Documents** (`app/documents/`): the API seals each file with the tenant `docs` DEK (AAD = tenant, `document`,
  `content`, document id) before it reaches the documents bucket (`DOCUMENTS_BUCKET`, SSE-KMS as the second layer);
  key `tenants/<tenant>/documents/<document>`, SHA-256 of the stored object checked before decrypting, the file name
  encrypted, at most 7 MiB (base64 JSON through the BFF), passport scans write-only. Download is a reveal (reason
  required). Without `DOCUMENTS_BUCKET` on dev the document routes answer 503 `documents_not_configured`; a missing
  object (S3 `NoSuchKey`, or `AccessDenied` since the role has no `ListBucket`) answers 503 `document_missing`.
- **Same-agency keys** (crm-006): every new reference to a traveller, trip or profile is a `(tenant_id, id)` foreign
  key (referential checks bypass FORCE RLS), and `document.s3_key` must equal `tenants/<its tenant>/documents/<its id>`.
  The crm-003 / crm-005 single-column references (`trip_traveler`, `trip_party`, ...) get the same in a later file.
- **Readers** (design §4.3, Fix A1): `crm_ai_reader` reads `v_ai_traveler_profile`, `v_ai_trip_party`,
  `v_ai_trip_context`; `crm_insights` reads `v_insight_fact` (no token, no trip id). The views run with `crm_owner`'s
  rights under FORCE RLS (one agency, the one of `app.tenant_id`); neither role has any base table. No reader reaches
  an F1 table (`traveler`, `traveler_health`, `traveler_relation`, `document`, `trip_traveler`, `note`, `consent`,
  `form_submission`, `tenant_key`, `integration_credential`, `member`): 42501, checked by the crm-006 guard and the
  integration tests. `crm_support_reader` (AA-971, crm-033) reads named columns of four non-F1 tables only (`tenant`,
  `tenant_settings`, `trip` without its title, `trip_stage_history`) and writes nothing. `v_insight_fact` shows one
  agency at a time (FORCE RLS on `app.tenant_id`), so CRM-34's cross-agency aggregate (n >= 10, >= 3 agencies) needs
  its own path (for example a `SECURITY DEFINER` aggregate owned by `crm_owner`), not this view. **Threat model**: the split
  protects against the readers, not against `crm_app` or the RDS master (the lead of a trip joins F2 to identity
  through `trip_id`); the DPA draft says so.

## F5 audit (AA-940, CRM-12)

- **What is logged** (design §4.9): sign-ins (`POST /crm/v1/audit/sign-in`, sent server side by the web's
  `/auth/agency`: a GET auto-pick only right after a Cognito sign-in (one-shot `si` session flag), a chooser POST
  always; not on the browser BFF list), role changes (`provision_agency`: `agency_create`, `member_add`,
  `member_role_change`, actor `aa_ops` for `platform:` / `system` for `seed:`), one `audit_retention` event per run per
  active agency (the daily job; the hourly export's per-run record is its manifest row), every F1 reveal (same transaction), list views, views, creates / changes / deletes, refused owner-only
  actions (`denied`; since AA-939 the permission matrix's action and reason, e.g. `reassign` / `role_forbidden`), decrypt denials, key operations (`key_create`,
  `key_rotate`, `key_rewrap`, `key_destroy`, `app/vault/provider.py`), AI context builds (`ai_context_build`, actor
  `ai_agent` / `ai:<stage>`, one per LLM gateway call), intake job events, the access log's own views and downloads.
  Later cards add their actors (L1 writes, support reads, break-glass Decrypts) with the same table.
- **Quiet by default** (AA-1336): Settings > Access log leaves out the allowed everyday reads of the agency's own people
  and clients (`audit_log.ROUTINE_READS`; `GET /audit/events?quiet=true`). Refusals, reveals, changes, every read by AA,
  support or AI, and an opened record with a sensitive field in clear (`SENSITIVE_VIEW_FIELDS`: visa number, voucher,
  invoice document) always show. Lists stay routine, also a trip's voucher list, which shows the details but loads with
  the trip's travel panel. The rows stay recorded, "Show routine views" lists them, and the download always has them.
- **Partitions and retention** (crm-007): one partition per UTC month; the hourly job keeps three months ahead (no
  DEFAULT partition: an insert with no partition fails, which fails the request; ops check `audit_partitions`
  when next month has no partition). A partition is dropped only when it ends at or before the start of the UTC month twelve months ago **and**
  every agency is verified past it; `DROP TABLE` fires no row trigger, so every kept row stays append-only.
  `verified_until` moves only through `crm.audit_mark_verified()` (forward, never past `exported_until`; `crm_app`
  updates only `exported_until` / `last_seq`). Accepted risk: the database cannot re-read the buckets, so a
  compromised `crm_app` could still mark and drop expired partitions; the Object Lock archive stays.
  The partition maker runs with `lock_timeout` 2 s; the crm-api pool ends a transaction idle for 2 minutes (far below
  the export's 15-minute read lag).
- **Export** (`app/audit_export/export.py`, `chain.py`): per agency per closed UTC hour one object
  `audit/v1/tenants/<tenant>/<yyyy>/<mm>/<dd>/<hh>00Z-<seq>.jsonl` = canonical manifest line + event lines, written to
  the compliance then the governance bucket (`app/audit_export/archive.py`, SHA-256 checksum, bucket-default Object
  Lock and SSE-KMS), then the manifest row (trigger-enforced chain: seq + 1, previous hash, contiguous period) and the
  registry move in the same transaction. A retry rebuilds the same bytes (same rows, same previous hash); empty hours
  are exported too, so every hour is covered by exactly one manifest.
- **Verify**: `python -m app.audit_export.verify [--tenant <uuid>] [--since <iso>] [--no-objects]` inside the API
  container: one JSON line per agency (codes only), exit 1 on any problem (`content_mismatch` = a row deleted, added
  or changed since the export; `object_missing:<tier>`, `object_mismatch:<tier>`, chain codes, `unexported_rows`,
  `registry_mismatch`). The daily retention runs it incrementally before any drop.
- **Offboarding path**: no DELETE on the audit at all; the agency is locked / trashed, the export keeps running for it,
  its rows leave with the partition drops, then nothing references the tenant row and CRM-35 may delete it (the
  registry cascades, the manifests stay with the seven-year archive).
- **Access log** (`app/audit_log.py`, `app/routers/audit.py`, web `/settings/access-log`): owner only (others: 403
  `role_forbidden` from the matrix, action `access_log_view`, + a committed `denied` event; the web shows why without calling the API); filters = actor group
  (`user`, `ai`, `aa_ops`, `aa_support`, `aa_emergency`, `system`), action, result, member, object, dates inside the
  last 365 days; newest first with a keyset cursor; download as CSV (formula-guarded) or JSON lines, at most 50,000
  rows (422 `export_too_large`). Lines name the member by the member label rule (section "F4 roles and team", "Member
  names"; the page reads `GET /members`), never an id or a traveller's name; a client or trip id links to its page. The
  page answer carries the agency `timezone` (AA-1129 S285): the web prints each line's time in it, so the server
  render and the browser print the same text (it was the browser's zone: React hydration error #418).
- **Checks** (the job sampler, `app/observability/ops_alerts.py`; CloudWatch metrics until S263): `audit_export_lag`
  (export 180 minutes or more behind), `audit_partitions` (next month has no partition) and `audit_verify_lag`
  (largest exported-minus-verified gap over agencies at 50 hours: one agency failing verification stops drops for all).

## F4 roles and team (AA-939, CRM-11)

- **Agency Today and AA prices for every member** (AA-1395, root ADR 0025 decision 8 and its Note S308 decision 6,
  ADR 0019 d7; `docs/implementation-notes/AA-1395.md`, migration note `AA-1395-migration.md`): CRM **Home** (`/home`,
  the work page of every CRM role, `lib/landing.ts`) is the agency Today. (1) The **role strip** (kit `NeedsYouNow`,
  `components/home/AgencyToday.tsx`) from `GET /crm/v1/today` (`app/today.py`, contract `crm.today.v1`, every role,
  counts / times / links only, same `WHERE` as the pages it links to): every role its tasks past due and due today and
  the clients who replied; the owner also discounts and refunds to decide, AA holds expiring (due today by the agency
  calendar), AA final prices changed (the owner's own bell), client payments and AA invoices overdue, new Trip planner
  leads; the agent ("consultant") also their trips per board stage and the new leads; the assistant (strip id
  "reader", titled "Today · Assistant") a line that AA tours and prices are read only for them (the matrix gives the
  assistant the rest of its CRM work). A member with a Content studio seat (`lib/studioAccess.ts` "yes") also gets the
  studio rows (pieces ready to review and publish, pieces being written), read in the browser through the studio BFF
  (`lib/agencyTodayStudio.ts`, the agency's own studio only, with the person's studio role); a studio viewer cannot
  review or publish, so for them the ready pieces are a watch row outside the total. (2) **What you sell** (`components/home/WhatYouSell.tsx`,
  streamed in `Suspense`): AA's tours grouped from the tariff (USD) with AA's price to the agency "from" per person and
  AA's RRP, read only, linked to `/aa-tariff`; without AA prices (switch off) or with AA down, the catalogue's tours
  (`GET /aa/catalog`) and the reason. (3) The KPI tiles and the checklist below; one column at 390 px. The **owner's
  switch** `crm.tenant_settings.aa_prices_all_members` (crm-105, default on; `GET` / `PUT /crm/v1/settings/aa-prices`,
  `team_manage`, owner only, one `update` audit event naming the field; Settings > Team): on, the CRM assistant reads AA
  prices (`GET /aa/tariff` JSON and `/aa/tariff/currencies`) and the Content studio viewer reads `GET
  /studio/aa-prices`; off, only owner and agents (studio owner and editors). `app/aa_prices.py` is the one rule; the
  routes check the membership with `trip_view` and then the gate, re-reading the switch on every request. A read the
  switch allowed answers AA's price keys as `agency_*` (`tariff.studio_view`, so the margin serializer still strips
  every other margin key) and is audited `aa_tariff_view` reason `all_members`; a refusal is `denied` `aa_prices_off`.
  The switch never grants `view_margin`. A CRM member without a studio seat never sees "No Content studio access":
  `/portal-access/none` sends them to Home, which shows the tours and prices. A Content-only agency has no settings row:
  its viewers read by the default (on).
- **Tabs by role** (AA-1433, owner meeting 17/12/2026; `crm.tenant_settings.role_tabs`, the role tabs migration;
  `app/role_tabs.py`): a role sees only the tabs its work needs, nothing folded into "More". The owner (the agency's
  administrator) always sees every tab and sets the tabs of the agent and the assistant on Settings > Team > Tabs by
  role (`GET` / `PUT /crm/v1/settings/role-tabs`, `team_manage`, owner only, one `update` audit event naming the field
  `role_tabs`; a list replaces a role's tabs, `null` puts it back on its standard tabs; 422 for an unknown role or tab,
  a fixed tab, a repeat, or a tab over the ceiling). NULL or a role not stored = the standard tabs, the platform
  setting `crm.role_tabs.standard` (CIS Platform > Settings, CRM tab; default: the agent (travel advisor) Pipeline,
  Clients, Inbox, Tasks, Calendar, AA prices, eight menu entries with Home and Settings, plus Help; the assistant the
  same plus Travelling now). Home, Settings and Help are always shown. The ceiling is the matrix's answer: AA bookings,
  Commissions, Marketing owner and agent; AA prices owner and agent, and the assistant while the owner's "AA prices for
  every member" switch is on (AA-1395, `aa_prices.crm_reads`). The tab keys are the web's `lib/nav.ts` section keys (a
  unit test reads that file). `/me` carries `tabs`; the web sidebar shows only those (`visibleSections(role, tabs)`).
  A hidden tab's list page is refused: the page returns nothing on the server before any read (each tab list page reads
  its context through `lib/crmContext.ts` `tabContext(key)`, a test checks them all) and `components/team/TabGate.tsx` shows "This page is not in your
  menu"; a record under a hidden tab reached by a link (a trip's booking or payment) opens. The ⌘K palette drops
  results that open a hidden tab, and Home drops Today rows that open a hidden tab's list page. A menu, not a permission: every route still answers by the matrix.
- **Permission matrix** (`app/permissions.py`, design v3 §4.6): every agency action x owner / agent / assistant with
  rules ALLOW, DENY, OWN, ASSIGNED, THRESHOLD (refund threshold from `tenant_settings`); one table, pinned cell by cell
  in `tests/unit/test_permissions.py`. Doors: `tenant_tx(action=)` (role level) and `permissions.require()` (object
  facts). Rows added after the design: `aa_confirm` (AA-947) and `aa_tariff_view` (AA-1030, the AA prices page and
  CSV: owner, agent, like `view_margin`; owner only = one row change, never wider than `view_margin`, a unit test)
  and `discount_approve` (AA-1066, owner only: a proposal discount above the agency limit or a sale below cost).
  `/me` carries `permissions` (`aa_tariff_view`, AA-1395: true for the assistant while the owner's switch is on, and
  `aa_tariff_download`, the CSV file: the matrix row) so the web hides what the API would refuse. Membership writes are also refused by the database for anyone but an owner (crm-008).
- **Member names** (AA-1129, S283 audit): `crm.member` holds no name. `GET /crm/v1/members` (every role) adds
  `display_name` (the address of the member's latest accepted invitation before the "@", opened by the vault, one
  `list_view` naming the members opened; never the full address) and `seq` (place within the role by join time). The
  web names a member everywhere by ONE rule (`web/lib/people.ts` `personLabel`, the planned kit PersonLabel's order):
  "lan.nguyen · Agent", else "Agent 2", else "Agent"; a member the agency no longer has reads "Former member"; never an
  e-mail address or an id. The Team page and the forms' owner picker (owner only, full address from `/team`) cut the
  address to its part before the "@" (`nameFromEmail`) the same way (AA-1129 S285: they showed the full address).
- **Margin serializer** (`app/margin.py`): `class_router(AGENCY)` builds every agency router with
  `MarginFilteredRoute`; JSON responses lose every key named like net / b2b / cost / margin / commission unless the
  role holds `view_margin` (owner, agent). Unknown role = filtered. Contract test over every `/crm/v1` route:
  `tests/unit/test_margin_filter.py`.
- **Partner pool** (root ADR 0006b, AA-CIS-Infra `identity_partner.tf`): admin-create only, MFA required (password +
  authenticator; passkeys later), the `partner-web` client. The web's pool is chosen by Infra
  (`crm_partner_signin_enabled`); the API accepts both pairs on Dev meanwhile.
- **Invitations** (`app/members/invitations.py`, `app/members/team.py`): the owner invites an address with a role ->
  AA system mail (`app/members/mail.py`, SES) with `/join?t=<token>` (only the SHA-256 is stored, expires after
  `INVITATION_TTL_HOURS`) -> claim (public; `AdminCreateUser` SUPPRESS with a temporary password shown once by the web,
  or the existing account) -> managed login (own password, authenticator) -> accept (the caller's token must carry the
  claimed `(iss, sub)`). An account that was never signed in to (`FORCE_CHANGE_PASSWORD`) gets a new temporary
  password when a **new** invitation to its address is claimed (AA-1276 S311, root ADR 0006f amendment A2). When
  nothing else needs that account (`app.members.accounts.still_needed`: no member row, no other live or accepted CRM
  invitation in any agency, no live Content studio invitation bound to its `sub`; the clean-up's per-agency reads for
  that one identity) it is made again: `AdminDeleteUser`, then the first claim's `AdminCreateUser` SUPPRESS with a new
  temporary password, so Cognito mails nothing and the join page has the person choose the first password; the new
  account has a new `sub`, which the claim binds. That delete is recorded (root ADR 0006b amendment A1 decision 2): the
  claim's `invitation_claim` event says `account_made_again` (a kept account says `account_password_reissued`), and
  `accounts.record_made_again` writes `partner_account_delete` (invitation ids, reason `account_made_again`) in every
  agency whose ended invitation was bound to the deleted `sub`. When another live invitation is bound to its `sub` (one person opened
  two agencies' invitations, or a CRM and a Content studio invitation, before signing in), or the reads fail, it is
  kept: `AdminCreateUser` RESEND (S263) keeps the `sub` so every claimed invitation stays acceptable after one sign-in;
  Cognito then also mails its temporary-password e-mail. An
  account with its own password is never reset. A claimed invitation claimed again answers `already_claimed` and
  changes nothing (`invitation_claim` denied, reason `already_claimed`): a second tab or a double submit never rotates
  the password the first claim shows. A person who never saw it gets a new invitation (the owner revokes and re-invites;
  AA withdraws a first-owner invitation in the L1 console). The API's partner-pool calls (`app/members/directory.py`)
  are AdminCreateUser, ListUsers, AdminUserGlobalSignOut, (S263, root ADR 0006b amendment A1) AdminDeleteUser and
  (AA-1397, amendment A2) AdminDeleteSoftwareToken for the authenticator reset (IAM allows AdminDisableUser too;
  unused).
- **Partner-account clean-up** (S263, AA-939 follow-up; `app/members/accounts.py`, job `crm_partner_accounts`): an
  invitation that ends unused (withdrawn, revoked, expired, or its synthetic test agency deleted) left the claim's
  partner-pool account behind in `FORCE_CHANGE_PASSWORD`. The clean-up deletes such an account (`AdminDeleteUser`)
  only when a CRM invitation claim bound it, no CRM member row (`active` / `invited`) in any agency, no live or
  accepted CRM invitation and no live Content studio invitation or membership names it, all its invitations ended more
  than 7 days ago (at once for a trashed agency's), and Cognito, read again right before the delete, still says
  `FORCE_CHANGE_PASSWORD` and no change since those invitations ended. A `CONFIRMED` account is never deleted
  (the directory refuses it). Reads: every agency of the audit registry through `partner_account_tx()` (trashed ones
  too, `tenant_isolation` per agency) and `crm.studio_invitation` through `studio.account_links()` (crm-039 lets the
  actor `job:crm_partner_accounts` read it; the read refuses to run before crm-039). Each delete: a
  `partner_account_delete` event (invitation ids, reason `never_signed_in`) in every agency whose invitation it was
  (a claim's own delete of a never-signed-in account: the same event, reason `account_made_again`; the clean-up then
  counts that `sub` `already_gone`).
  Runs daily and once per test agency delete (queued in its transaction); `PARTNER_ACCOUNT_CLEANUP_DRY_RUN` (default
  on; Dev off) and at most 50 deletes per run. By hand in the container: `python -m app.members.accounts [--apply]
  [--limit N] [--tenant <uuid>]` (dry run unless `--apply`).
- **Team** (`/crm/v1/team*`, owner): members (invited address or short id), pending invitations (masked), role change
  (409 `last_owner`), removal (membership disabled + global sign-out), authenticator reset (AA-1397, above), the **reassign queue** (open trips / clients of
  members who are no longer active) and reassign, the plan (`/crm/v1/plan`; no `tenant_entitlement` row = free, 10
  seats).
- **Owner recovery** (Q1 6.3, `app/members/recovery.py`): opened by AA (`/crm/ops/v1/.../owner-recovery`,
  `crm-platform-admin`) for an existing member, completes only after 14 days; every member sees the banner and may
  cancel (`/crm/v1/recovery`). AA's member deactivation can leave an agency without an owner: then only a recovery
  makes one.
- **Web**: `web/app/(crm)/settings/team` (owner page, `components/team/TeamAdmin.tsx`; since AA-1238 the page's settings share one Save, the kit SettingsPage), the recovery banner in the
  `(crm)` layout, the join pages `web/app/join/*` (`lib/invite.ts`: token and claim answer in sealed cookies on
  `/join`, never in a URL; both answer cookies name their invitation, `GET /join` drops another invitation's, an
  `already_claimed` answer goes into its own notice cookie so it never overwrites a password, and "Open invitation"
  submits once). AA-1397: the claim answer also carries `agency` (display name) and `role`, and an `already_claimed`
  answer `account` (`set_up` / `not_set_up`, read with `ListUsers` by the claimed sub; absent when unknown). The join
  pages name the agency and the role (AA-1399: already before "Open invitation", from the read-only public
  `POST /crm/public/v1/invitations/preview` `{agency, role, state}`, public rate limit, no claim / account / audit row;
  a used or expired invitation says so before the button) and word only the true case (new account; existing account, also a member removed
  earlier; opened before and set up; opened before and never set up; unknown), with "Forgot your password?"
  (AA-1276 slice 2: the own page `/auth/forgot?next=/join/accept`; with `WEB_OWN_PASSWORD_RESET` off
  `/auth/sign-in?forgot=1&next=/join/accept` -> managed login `/forgotPassword`, log line
  `crm_web_forgot_password_started`) wherever the person signs in with their own password. The invitation mail words
  both the new and the existing case and names the two ways back in (forgot password; the owner or AA support resets a
  lost authenticator). Runbooks (lost second factor, rollout order): `docs/implementation-notes/AA-939.md`; the S263 join fix:
  `docs/implementation-notes/AA-939-join-fix.md`.
## L1 console (AA-941, CRM-13a)

Design v3 S-01 (CIS admin "Agencies (CRM)": usage meters only, never trips or revenue, no PII), Q1 6.3, Q2 3.12, §4.9
"AA ops reads". The CIS page and its relay are AA-CIS-App's; this repo serves `/crm/ops/v1` (`app/routers/ops.py`,
operations in `app/ops/console.py`):

- **Reads** (`cis-admin` or `crm-platform-admin`): `GET /console` (`{can_write}`), `GET /tenants` (keyset page of
  TenantSummary: id, agency name, state, synthetic, has owner, holds travellers, created, and since crm.ops.v1 1.2
  `lock_source` (`aa_ops` / `cis_tenant` / `cis_membership` while locked) and the CIS feed's `membership_feed_state` /
  `membership_feed_lag_s` (seconds since the last good pull, platform-wide); the ids come from the crm-007
  registry function, then one `platform_tx` per agency), `GET /tenants/{id}`, `/usage` (seats, active members 30 d,
  storage, AI spend of the month vs budget as strings, failed jobs 24 h, last activity; `inbound_mail_30d` is 0 until
  CRM-17), `/entitlements`, `/data-requests`, `/jobs` (failed per-agency jobs of 7 days, no payload), `/members`.
  Each agency read writes one `ops_read` event (reason list / summary / usage / ...) in that agency's audit.
- **Writes** (`crm-platform-admin`, ticket reference `^[A-Za-z][A-Za-z0-9]{0,15}-[0-9]{1,10}$` as the audit object id
  `ticket:<REF>`): create agency (`app.agencies.provision_agency` create-only, no member; 201, an existing id 409 `tenant_exists` with nothing written; an id whose agency is in the trash, e.g. a deleted test agency, 409 `tenant_deleted`: the id is never reused, create a new CIS tenant (AA-1031, crm.ops.v1 1.9)), lock / unlock
  (active <-> locked; a no-op writes nothing), first-owner invite (409 `owner_exists` / `owner_invite_pending` /
  `has_travellers` (any traveller row incl. trashed, or any stored inquiry) / `member_limit_reached`; the shared
  `team.create_invitation`; the address never stored in clear, logged or returned), allowed features (crm.ops.v1
  1.11, AA-1028: written only while the agency is `managed_by` ops, never projected from CIS; once the CIS account feed
  has projected it, 409 `entitlements_managed_by_cis`, audited as denied; GET `/entitlements` says `managed_by` cis /
  ops), insights opt-out (`tenant_entitlement.insights_opt_out`,
  crm-011), AA data requests (`agency_export` / `agency_deletion` -> a `crm.erasure_request` the owner must confirm in
  Settings > Data and privacy; no job until then; crm-011 trigger CRM18), job retry (failed `crm_intake_process` /
  `crm_dispatch` / `crm_offboard` of this agency only, 404 `job_not_found` otherwise; locked agency 409), owner
  recovery open (ticket required) / complete, member deactivation. crm.ops.v1 1.8 (S263): **withdraw the first-owner
  invitation** (`POST /tenants/{id}/owner-invite/withdraw`: AA's live owner invitations, pending or claimed and not
  accepted, become `revoked`; 404 `owner_invite_not_found`; active or locked agency) and **delete a test agency**
  (`POST /tenants/{id}/delete` with the agency name typed exactly: synthetic only, 403 `not_synthetic` on record
  otherwise; never the pilot agency, 403 `pilot_agency` on record (AA-969 d16, whatever its synthetic flag); 409 `has_members` (active or invited) / `has_travellers` / `legal_hold` / `tenant_status` (offboarding);
  revokes live invitations, crypto-shreds the agency keys (`KeyProvider.destroy`) and trashes the `crm.tenant` row, so
  no context opens it and the list leaves it out; `agency_delete` event; and queues the `crm_partner_accounts` run for
  its never-used partner-pool accounts). A real agency is deleted only by its owner's confirmed offboarding (AA-942).
- **Response allow-list** (`app/ops/serializer.py`, `OpsAllowListRoute` set by `class_router()` for OPS): every key at
  any depth must be listed and match no forbidden pattern (trip, pipeline, revenue, margin, commission, GMV, booking,
  invoice, payment, price, amount, net, proposal, personal-data names); 500 on test / local, dropped + logged
  elsewhere; validation errors answer `{detail: invalid_request, message, fields}` (names only, never the input).
  `tests/unit/test_ops_contract.py` calls every ops route (success and 4xx) and walks the OpenAPI response schemas.
  One named exemption (AA-1113 follow-up, S284): on the `/settings` routes only (`OpsSettingsRoute`, passed as
  `class_router(OPS, ops_route=...)`, which accepts only an `OpsAllowListRoute` subclass) the setting value fields
  `value`, `previous_value`, `default_value`, `allowed_values` are opaque data: the keys inside a json setting's object
  (e.g. the connection keys of `crm.ai.connection_monthly_cap_usd`) are not checked against the explicit list, only
  against the forbidden patterns (a forbidden inner key: 500 on test / local, dropped + logged elsewhere).
- **Agency side**: an AA-raised request shows on Settings > Data and privacy with Confirm
  (`POST /crm/v1/lifecycle/offboarding/{id}/accept`, owner) / Decline (cancel); a locked agency shows "This agency is
  locked by AA" on the chooser. The opt-out is stored, not yet honoured: the insights card (AA-966) must exclude it.
