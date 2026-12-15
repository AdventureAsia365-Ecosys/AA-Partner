# CIS feeds and Content studio invitations

> Detail page of [CONTEXT.md](../../CONTEXT.md): the CIS membership and account feeds and the Content studio invitations.
> Moved from CONTEXT.md on 15/12/2026 (AA-1353), unchanged except that relative links now start from this
> folder; edit it here and keep CONTEXT.md short.

## CIS membership feed (AA-978, CRM-P1)

Root contract `tenant.membership.v1` (vendored byte copy and samples in `docs/contracts/`, hash pinned by
`api/tests/unit/test_cis_contract.py`; the root repo is private, so CI cannot fetch it). `crm_membership_pull`
(`app/cis/membership_feed.py`):

- Pages of at most 200 events after the stored cursor (`crm.membership_feed_state`, crm-013), at most 5 pages a run;
  the cursor moves only from the value the run read (compare and set), so overlapping runs never move it back.
- Each event in its own `membership_feed_tx`: skipped when its `event_id` is already in `crm.membership_inbox`; else
  checked against the contract (`app/cis/contract.py`: closed objects, the enums; a `crm_role` anywhere is
  `crm_role_present`; a value of the wrong JSON type is refused, never raised) and applied, then recorded with its
  outcome (`applied` / `ignored` / `rejected`) and reason code in the same transaction. Rejected events change
  nothing. Only an agency the CRM holds (active or locked) gets an inbox row: events of unknown or offboarding
  agencies are ignored without one, so no row outlives its agency's erase.
- An event the database refuses for a reason of its own (SQLSTATE class `CR` or `23`) is recorded as rejected /
  `apply_refused` (ERROR log `crm_membership_event_apply_refused`) and the run goes on; any other error stops the run
  as `apply_error` with the cursor before that event (backoff 20 s doubling to 5 min).
- Rules: `membership.removed` disables the CRM member with the same `(iss, sub)` in that agency and signs them out of
  the partner pool after the commit (a withdrawn invitation has no identity: ignored `no_identity`). The feed takes
  the crm-008 per-agency owner lock first, so a concurrent owner demotion cannot leave the agency without an owner;
  if they were the last active owner the agency is locked with `lock_source = cis_membership` (only the owner
  recovery or an AA unlock reopens it). `tenant.locked` / `tenant.deleted` lock an
  active agency (`cis_tenant`); `tenant.unlocked` lifts only a `cis_tenant` lock. `tenant.created`, `invited`,
  `activated` and `role_changed` are recorded as ignored: no CIS event creates a CRM member or changes a CRM role.
  CRM-only members have no CIS row and are never touched.
- `crm.tenant.lock_source` (crm-013 trigger): a lock that names no source is `aa_ops` (the L1 console's lock, and
  every lock from before crm-013); leaving `locked` clears it; only the feed actor names a `cis_*` source (CRM21). An
  L1 lock on an agency the feed locked takes the lock over (`aa_ops`, audited `tenant_lock` with field
  `lock_source`), so a later CIS `tenant.unlocked` cannot lift it.
- Each applied change writes the agency's audit (`member_deactivate`, `tenant_lock`, `tenant_unlock`, actor
  `platform:feed-tenant-membership`, object id `cis_event:<id>`). Job results are counts and codes only.
- Monitoring: `/crm/health/ready` carries `membership_feed` (`ok` / `pending` / `stale` = no success for 10 minutes /
  `failing` / `not_configured` / `unknown`; never fails readiness), and from 10 consecutive failures every failed run
  logs the ERROR line `crm_membership_feed_stuck` and raises the ops check `membership_feed_stuck` (one e-mail a UTC
  day); a refused event raises `membership_apply_refused` (one per event). Both were CloudWatch metric filters until
  S263. The L1 agency summary carries the same word and the lag (crm.ops.v1 1.2).
- Retention: inbox rows are deleted 90 days after they were received by the daily `crm_lifecycle` run
  (`crm.lifecycle_purge_expired`, crm-018; count `membership_inbox_purged`) and with the agency at offboarding.

## CIS account feed (AA-1028 R1 slice 2, root ADR 0019 d1 / d2)

Root contract `tenant.entitlements.v1` (CIS is the master of the tenant account, plans, subscriptions and
entitlements). `crm_entitlement_pull` (`app/cis/entitlement_feed.py`) makes `crm.tenant_entitlement` and the CIS part of
`crm.tenant.status` a read-only projection of it:

- Pages of `GET /tenant/v1/account-events` after the cursor in `crm.entitlement_feed_state` (crm-043; compare and set,
  as the membership feed), at most 5 a run; the feed only names the tenants that changed: each one the CRM holds
  (active or locked) is projected once per run from `GET /tenant/v1/tenants/{id}/account` (no snapshot call for a CIS
  tenant without a CRM agency). Once an hour (`last_reconcile_at`) every agency is projected, so an agency created
  after its tenant's last CIS event is covered; an agency whose snapshot fails is counted (`reconcile_failed_count`)
  and the pass goes on, with its own consecutive count (`reconcile_failures`, crm-043, never reset by the event pull):
  the next pass comes after 5, 10, 20, 40 minutes, then hourly, and 5 failing passes in a row log
  `crm_entitlement_feed_stuck part=reconcile`. Scope `cis.tenant/read`, the CRM's M2M client (`M2M_CLIENT`).
- The projection (`entitlement_feed_tx`, actor `platform:feed-tenant-account`, audit `aa_ops`): `plan` = the CIS crm
  subscription's plan while live (core / pro), else free (display only); `allowed_features` = the codes whose
  `crm.<code>` key is entitled; `member_limit` = `crm.seats`, at most the setting `crm.members.max_limit` (500), kept
  when CIS gives none, `crm.members.default_limit` (3) for a new row without seats (AA-1116, crm-075: both
  maker-checker settings on CIS Platform › Settings, CRM tab; the column has no default since crm-075, every writer
  names it, the L1 console too); `projected_at` = now;
  `tp_crm_leads` (crm-047, AA-1038) = both `tp.hosted` and `crm.core` entitled (CIS 390 routes the tenant's TripPlanner
  leads to the CRM then; `crm_tp_lead_pull` lists TripPlanner only for these agencies). An unchanged projection writes
  nothing. `in_service` false locks an active agency with `lock_source = cis_tenant`
  (crm-043 lets this actor name it); `in_service` true lifts only a `cis_tenant` lock. AA-969 d16: the snapshot's
  `is_pilot` (absent = no write: the agency keeps its current marker) is written to `crm.tenant.is_pilot` (crm-044, only this actor may; audit
  `tenant_pilot_marker`, `pilot_changed_count`). AA-1086 G9: an agency that is or was the pilot (the snapshot or the
  stored marker says so) also gets `crm.tenant.is_synthetic` false, one way only (audit `tenant_real_marker`, reason
  `cis_pilot`): Dev creates every agency synthetic, so without it ending the pilot would turn the former pilot's real
  data back into a test agency for the E2E identities and the console's test-agency delete. A refusal of one agency
  (CRMxx, integrity: a second pilot hits `tenant_one_pilot_uq`) is counted and the run goes on.
- **The pilot agency** (AA-969 part 2, root ADR 0019 d16, `app/lifecycle/pilot.py`): the one real agency allowed on Dev
  for at most 8 weeks. AA-initiated clean-up never touches it: `crm_lifecycle` skips its redaction, LLM call / inbox
  purge and auto-archive (its own trash purge still runs, on its own `trash_days`), the L1 test-agency delete refuses it
  (403 `pilot_agency`). What its own people ask for (erasure, offboarding, exports, imports) is never skipped.
  `crm_pilot_backup` exports it every night (above); `python -m app.portability.restore_drill` (inside the API
  container) opens the newest nightly export, checks both digests and every checksum, restores every table into
  temporary tables (`pg_temp`, dropped at commit) and prints per-table counts (manifest / restored / live / primary
  keys still live) and the documents the export left out per reason; `ok` when restored = manifest everywhere,
  `complete` when also no document was lost (past the size cap, missing, damaged): exit 0 complete, 3 restored but
  incomplete, 1 failed; `not_in_backup` lists what an export never holds (vendor credentials, agency keys, audit log,
  blind indexes); runbook: root
  `docs/ops/runbooks/pilot-tenant-restore-drill.md`. Kept as is (no pilot skip, reasons in
  `docs/implementation-notes/AA-969-l1-aa969-d16.md`): `crm_partner_accounts` (deletes only accounts no member or live
  invitation needs), `crm_job_retention` (job rows, not agency data), `crm_stage_date_rule`'s e-mail code expiry, the
  owner-driven `crm_offboard` / `crm_data_export` / `crm_client_import`.
- Enforcement (`app/entitlements.py`, `require_feature`): `ai_assist` (AI drafts, AA-1027 F3) and `whatsapp_sms`
  (connecting an account, the test message and a send; status, composer state, refresh and disconnect stay open) answer
  403 `feature_not_allowed` with a `denied` audit event. `whatsapp_sms` is also checked where no route is: a workflow
  `send_text` step is skipped `skipped_feature_not_allowed` (audited `denied`), and the dispatcher's text sender fails a
  queued SMS / WhatsApp `feature_not_allowed` at send time, so automations and texts queued before the feature was
  taken away send nothing. `campaigns` gates creating, editing and scheduling a campaign (AA-968). Since AA-1116:
  `insights_export` gates every Reports CSV download (`GET /reports/export`, every section, the profit cube too),
  checked before anything is read; `GET /reports/summary` returns `export_allowed` and the web locks both download
  controls with the ask. `stripe_connect` gates connecting Stripe (`POST /settings/payment-methods` with provider
  `stripe`; 403 before the paused provider's 409); `GET /settings/payment-methods` marks each provider `on_plan`
  (`app.payments.providers.PLAN_FEATURES`; the VN gateway and the manual method need no feature). `custom_domain` has
  no CRM feature yet (`entitlements.NOT_BUILT`); a unit test (`tests/unit/test_aa1116_feature_gates.py`) fails when a
  feature code is neither checked in `app/` nor listed there.
- **CRM plan lapse** (AA-1189 D6, crm-091 / crm-092, `app/plan_lapse.py`): the projection stamps
  `tenant_entitlement.crm_lapsed_at` only when a projected live plan (core / pro) becomes `free` (kept while the plan
  stays free; the crm-091 trigger clears it on any plan but free). An agency that never had a projected live plan
  (seeded without a CIS crm subscription, a row created on its first projection) never lapses; there was no backfill;
  the pilot (`crm.tenant.is_pilot`) never lapses. `tenant_tx()` reads it on every agency request (one read of the
  agency's own projection, never a CIS call: when CIS cannot be reached the last projection stands, a known lapse stays
  enforced and a live plan stays open, as for the CIS part of `crm.tenant.status`). In the grace period (setting
  `crm.plan.lapse_grace_days`, default 7, platform + per agency, maker-checker) everything works and `GET /crm/v1/me`
  answers `plan_lapse` (`state` grace, the end and grace dates, the renewal message `crm.plan.renew_message`
  `{en, vi}`): the web shows an amber banner. After it every agency route answers **403 `crm_not_entitled`** (a
  `denied` audit event, before the permission matrix) except the routes that pass `tenant_tx(..., lapsed_ok=True)`,
  listed in `app.plan_lapse.EXEMPT_ROUTES` (an AST test over `app/` keeps the two equal and refuses a computed value
  or a `lapsed_ok=True` outside a route): `GET /me`, `POST /audit/sign-in`, `POST /audit/password-change` (the
  web's `/auth/password/*` routes are not CRM pages and stay open on a lapsed plan), `/data/*` (exports, data-request
  log),
  `/lifecycle/offboarding*`, `POST /travelers/{id}/erasure`, `GET /calendar/connections` and
  `POST /calendar/connections/{id}/disconnect` (the member's own calendars), `GET /add-ons`, `POST /add-on-requests`
  (the owner's renewal request). The web sends every CRM page to `/plan-ended` (renewal message; owner: add-ons, data
  export and leaving AA Partner, the same offboarding panel as Settings > Data and privacy; every member: their own
  calendar disconnect; a test checks each call of the page against `EXEMPT_ROUTES`). Jobs: `plan_lapse.guard_job`
  (audit `job_skipped`, reason `crm_not_entitled`, normally one row per agency, job kind and UTC day (best effort:
  concurrent jobs may each write one); then a `Forbidden`
  the handlers already skip with no retry) stops the workflow tick and run, the
  campaign tick, the task digest, the calendar push (a disconnect still removes the token), mail ingest (the forwarded
  copy is dropped `crm_not_entitled`; the agency's mailbox keeps the original), mail history import (fails
  `crm_not_entitled`) and the Trip planner price publish (prices hidden, as for a locked agency); the ICS feed answers
  404 `feed_not_found`. Not affected: staff / ops / support contexts, public client pages, intake forms, webhooks, the
  Content studio's own routes (its Calendar card relays to the CRM: the list and the disconnect stay open, a new
  connection says the plan ended), Booking sync,
  intake processing, retention, exports, offboarding.
- Adoption guard: an agency never projected before (`projected_at` NULL, what the L1 console wrote) whose CIS account
  has no crm subscription in any status keeps its plan, seats and features (`awaiting_cis`, logged; CIS 355 created no
  crm subscription for the agencies that existed before). Once CIS holds a crm row the projection follows it (free with
  no feature after a cancel or offboard). CIS staff add the add-on with the CIS `tenant_provision` saga (attach mode).
  While an agency is not projected (`managed_by` ops: no CIS tenant, such as the CRM-seeded E2E agencies, or held
  here) AA still sets its allowed features on the L1 console (`PUT /entitlements-allowed`); once projected, 409
  `entitlements_managed_by_cis`. No revoke path yet once CIS manages an agency (no saga cancel, no override endpoint):
  slice 3. `/crm/health/ready` reports `entitlement_feed` in one word
  (never fails readiness).

## Content studio invitations (AA-979 CRM-P2b, root ADR 0010a)

CIS owns the Content studio roles; only this API creates partner-pool accounts. So a studio invitation is CIS-created and
CRM-delivered (`app/members/studio.py`, table `crm.studio_invitation`, crm-020, a platform table: the CIS tenant may
have no CRM agency):

- **Issue / send again**: `POST /crm/ops/v1/tenants/{cis tenant}/studio-invitations` `{email, cis_invitation_id,
  locale}` from the CIS staff relay (Tenant 360 Members). One row per CIS invitation id; a new single-use token; the
  address sealed under a key derived from that token (HKDF-SHA256 -> AES-256-GCM: the database alone cannot open it);
  the AA system mail (`studio_invitation`, EN + VI) with `<PARTNER_WEB_ORIGIN>/join?t=<token>`, sent inside the
  transaction. Sending again re-issues the same row while it is pending or expired; claimed / accepted rows are left
  alone (409). Context `studio_platform_tx()` (actor `platform:<staff sub>`).
- **Kept address** (AA-1035, crm-045, crm.ops.v1 1.12): every issue with an address also seals it under a one-off data
  key of the CRM KMS key (context `{tenant_id: the CIS tenant, purpose: mail}`, the key stored wrapped in the row:
  `email_kept*`). `{cis_invitation_id, locale, keep_address: true}` (no `email`) re-issues to that address, so nobody
  types it again and a support member (who may only send invitations again) can never redirect one; a row that kept
  none (issued before crm-045 or without a key provider) answers 409 `address_not_kept`. The claim clears it, and so
  must a revoke (the crm-045 guard refuses a revoke that keeps it); an expiry keeps it, since an expired invitation is
  re-issued (the usual send again).
- **Desk callers** (AA-1035, `cis-customer_success` / `cis-support`): they hold the WORKFORCE token CIS relays, so
  they can call this route without CIS's owner-tier check. The CRM therefore asks CIS itself
  (`studio.check_desk_invitation`, `tenant.membership.v1` getTenantMembers of the path tenant, M2M) and delivers only an
  `invited` membership of that tenant with the role `viewer` or `editor`: 403 `owner_invitation_not_allowed` for an
  owner invitation (with a new address or the kept one), 403 `invitation_not_invited` for an id CIS does not hold open
  on that tenant (an invitation of another tenant included), 503 `cis_unavailable` when CIS cannot answer.
- **Claim / accept**: the same public claim route and `/crm/v1/invitations/accept` as a CRM invitation; the token is
  tried as a CRM invitation first, then as a studio invitation (`studio_invitation_tx()`, actor `invitation:<id>`).
  Accept binds nothing in the CRM (no `crm.member`): the row becomes `accepted`, a `crm_studio_activation` job is
  queued, one activation is tried at once; the answer is `{kind: "studio", tenant_id: <CIS tenant>, status:
  accepted | activated}`.
- **Activate**: CIS binds the identity (contract `tenant.membership.v1` 1.1); CIS decides the Content studio role.
- No agency audit (no agency may exist); log lines carry ids and codes only, never the address.
- **The Dev-only E2E CIS admin** (root ADR 0006a A10b-1, S252 security review): the CRM is reachable without CIS, so
  it checks again what CIS checks before relaying (`studio.check_e2e_invitation`): a synthetic-only environment
  (`dev` / `test` / `local`), an address on the E2E mailbox domain, a **synthetic CRM agency** with that id
  (`tenancy.synthetic_agency`; a studio-only tenant without a CRM agency is refused, so the phase 2 tenant needs one),
  and an `invited` `viewer` / `editor` membership with that invitation id at CIS (`tenant.membership.v1`
  getTenantMembers, M2M `cis.tenant/read`, `app/cis/invitation_lookup.py`; the body carries no role), in an answer
  where CIS also marks the tenant synthetic (contract 1.2 `is_synthetic` exactly `true`, CIS `shared.tenants.is_canary`;
  the CRM flag alone is weak on Dev, where every agency is synthetic; a 1.1 answer without the field is refused). 403
  `e2e_read_only` otherwise, 503 `cis_unavailable` when CIS cannot answer. Every other caller is unchanged.
