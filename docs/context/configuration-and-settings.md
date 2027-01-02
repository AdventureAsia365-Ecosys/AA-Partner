# Configuration and platform settings

> Detail page of [CONTEXT.md](../../CONTEXT.md): the ECS task environment and the admin-editable platform settings.
> Moved from CONTEXT.md on 15/12/2026 (AA-1353), unchanged except that relative links now start from this
> folder; edit it here and keep CONTEXT.md short.

## Configuration (environment of the ECS task, AA-CIS-Infra `crm_app.tf`)

`DATABASE_URL` (secret `crm/dev/database-url`), `DB_SSL`, `ENVIRONMENT`, `WORKER_ENABLED`, `JOB_RETENTION_DRY_RUN`,
`JOB_RETENTION_UTC_HOUR`, `TRIPPLANNER_SITE_ORIGIN` (AA-968: the TripPlanner site a campaign may link to; empty = none),
`RATE_LIMIT_XFF_HOPS`, `SENTRY_DSN` / `SENTRY_REQUIRED`, and the identity values
`COGNITO_WORKFORCE_ISSUER`, `COGNITO_CIS_ADMIN_CLIENT_ID`, `COGNITO_BREAKGLASS_CLIENT_ID`, `COGNITO_CRM_STAFF_CLIENT_ID`,
`COGNITO_PARTNER_ISSUER`, `COGNITO_PARTNER_WEB_CLIENT_ID` (the retired `COGNITO_EXTERNAL_ISSUER` /
`COGNITO_CIS_PORTAL_CLIENT_ID` are ignored, AA-979 P2b),
and the key provider `KEY_PROVIDER` (`kms`; `local` only in test / local), `KMS_DATA_KEY_ID` (`alias/crm-<env>/data`),
`KMS_SEAL_KEY_ID` (AA-955: the e-sign seal key `alias/crm-<env>/seal`; without it the HMAC dev stub signs on dev / test /
local and signing answers 503 `esign_not_configured` on stg / prod),
`DEK_CACHE_TTL_SECONDS`, and the public intake (AA-936) `INTAKE_PAGE_ORIGINS` (the client host origin; empty on Dev =
every submission 503 `intake_not_configured`; the intake limits are the settings `crm.rate.intake_per_minute`, 5 per address,
also every anonymous client-page write, and `crm.rate.intake_form_per_hour`, 200 per form, one bucket per form id, AA-1092),
`RATE_LIMIT_PORTAL_WRITE_PER_MINUTE` (default 30 per address: traveller portal writes with a session that proved valid;
not set on Dev, the code default applies), `RATE_LIMIT_BOOKING_PRICE_PER_MINUTE` (default 20 per address: "Book now"
price checks; not set on Dev, the code default applies), and the documents bucket (AA-937) `DOCUMENTS_BUCKET`, the
audit export (AA-940) `AUDIT_BUCKET_COMPLIANCE` / `AUDIT_BUCKET_GOVERNANCE` (both or neither) and
`AUDIT_RETENTION_DRY_RUN` (default true), and (AA-939) `COGNITO_PARTNER_POOL_ID`, `PARTNER_WEB_ORIGIN`,
`SES_FROM_ADDRESS`, `SES_CONFIGURATION_SET`, `INVITATION_TTL_HOURS` (default 168), `RATE_LIMIT_CLAIM_PER_MINUTE`
(default 10), and the F3 guardrail (AA-938) `SCRUB_GUARDRAIL_ID`, `SCRUB_GUARDRAIL_VERSION`,
`SCRUB_GUARDRAIL_REGION`, `SCRUB_DETECTOR_TIMEOUT_MS`, and the data lifecycle (AA-942) `LIFECYCLE_DRY_RUN` (default
true) and (AA-967) `OFFBOARDING_COOL_OFF_HOURS` (default 72, 0..720; not set on Dev: the default applies), and the FX source (AA-944) `FX_PROVIDER` (`synthetic` by default on dev / test / local, `live` on stg / prod;
not set on Dev today), the CIS membership feed (AA-978) `CIS_API_URL` (the CIS API origin) and `M2M_CLIENT` (secret
`aa-crm/<env>/m2m-booking-client`, the JSON `{client_id, client_secret, token_url, scopes}`; either empty = the pull
logs `not_configured`; AA-947: the same client asks `cis.catalog/read` for the catalog cache and `booking.b2b/*` for
Booking), the Booking API (AA-947) `BOOKING_API_URL` (the Booking API origin; empty = AA requests stay "AA pending" and
the product look-up is 503 `booking_not_configured`), `BOOKING_ADMIN_URL` (AA-956: the Booking staff admin origin; S-02 links to `<this>/b2b-desk` to flag an incident; empty = no link), and mail (AA-945) `CRM_INGEST_BUCKET`, `CRM_INGEST_DOMAIN`, `MAIL_OAUTH_REDIRECT_BASE` and the
secret `MAIL_OAUTH` (`crm/<env>/mail-oauth`, mapped only once it has a value), and the portal (AA-946)
`PORTAL_OTP_DEV_ECHO` (default false; refused outside dev / test / local; on, the portal code answer carries the code
for the synthetic Dev agencies that have no mailbox), and the AI gateway (AA-964) `CRM_LLM_PROVIDER` (default `stub`),
`CRM_LLM_MODEL_ID`, `CRM_LLM_USD_PER_MTOK_IN` / `CRM_LLM_USD_PER_MTOK_OUT`, `CRM_LLM_REGION`, `CRM_LLM_ROLE_ARN`,
`CRM_LLM_ACC1_ROLE_ARN` / `CRM_LLM_ACC1_EXTERNAL_ID` (AA-1138: the acc1 connection of a `bedrock_acc1` route entry),
`WORKQUEUE_PEER_CIS_ORIGIN` / `WORKQUEUE_PEER_BOOKING_ORIGIN` (AA-1390: the APIs the staff console's Today asks for
counts; only `https://<name>` of the ecosystem zone is accepted; not set on Dev, the code defaults apply; empty outside
dev / test / local = not asked),
while the draft output cap, the AI calls per agency per minute, the AI budget ceiling and the public / intake / form /
member rate limits are admin-editable settings (AA-1096 L4; their env vars were retired by crm-068, AA-1096 l5;
section "Admin-editable platform settings"); on Dev, AA-CIS-Infra
`crm_llm.tf` (AA-1027 F4) sets the provider `bedrock`, the model Amazon Nova Lite on acc2 with its catalogue prices, the
region and the output cap, and grants the task role `bedrock:InvokeModel` on that inference profile only (no
`CRM_LLM_ROLE_ARN`: acc3 is not used while it refuses every model); since AA-1138 it also sets the acc1 invoker role
and its ExternalId and grants the task role `sts:AssumeRole` on that role only. Meanings and defaults:
`api/app/settings.py`. Live check of the key provider inside the
container: `python -m app.vault.selftest` (KMS round trip under the nil tenant context, nothing stored).

## Admin-editable platform settings (AA-1096 L4, crm-064; S279 thresholds audit)

Tech lead S279: every threshold, limit, cap and policy value is editable by the AA administrator, never a code literal
or an env var alone. The CRM keeps its own registry in `crm` (root ADR 0008a: no shared table), the shape of CIS 407:

- **Tables** (crm-064, contract): `crm.setting_definition` (one row per setting, written only by migrations: guard
  trigger `crm.setting_definition_guard`; bounds, type, scope `platform` / `platform+tenant`, impact, approval
  `single` / `maker_checker`, emergency `env_override`, cache 30 s) and `crm.setting_value` (append-only, versioned:
  proposed -> approved | rejected, approved -> superseded; reason >= 20 characters; written by AA staff only, `app.actor`
  `platform:<staff sub>`; FORCE RLS: platform rows outside any agency context, an agency's own rows only in its context;
  an agency's rows go with its `crm.tenant_settings` row). The 27 seeded keys are today's effective values
  (Terraform's where it differed: `crm.rate.public_per_minute` 60).
- **Reader** (`app/platform_settings/`): `reader.py` is a byte copy of AA-CIS-App `shared/settings/reader.py`
  (`api/settings_reader.lock.json`); the binding resolves env override (one release only, tech lead Q5; none since crm-068:
  the process env var of a definition that names one) -> the agency's approved value (read through the caller's own context connection,
  `tenant_get`) -> the approved platform value (process snapshot, refreshed every 30 s by the API lifespan) -> the
  compiled default (`compiled_defaults.json`, generated from the migration seed by `scripts/gen_settings_defaults.py`;
  CI keeps them equal). A stored value that breaks its definition is refused (default served, ops e-mail
  `setting_value_refused`).
- **What reads it**: the rate limits (public, intake, intake form per hour with a per-agency override, member, AI), the
  agency AI budget ceiling (per-agency override; the gateway enforces min(agency budget, ceiling)), the AI draft output
  token cap (every route entry of `crm_draft_reply`, read per call), the refund owner-approval threshold, discount
  limit, price checks, trash and auto-archive defaults of a new agency (and of an agency without a settings row; a new
  agency's `crm.tenant_settings` row is written from them at provisioning), the ranges an agency owner may pick on the
  CRM Settings pages (markup 0-300 %, price checks 10-600/min, trash 1-30 d, archive 12-120 mo inside the column CHECKs;
  `GET /crm/v1/lifecycle` `setting_ranges`, `GET /settings/retail-markup` `markup_max_pct`), the overdue invoice
  reminder cadence, and the retention dry-run switches.
- **Range groups** (`ps.RANGE_GROUPS`: trash days, auto-archive months, price checks, each a new-agency default and the
  `_min` / `_max` an owner may pick): a change or its approval that would break `min <= default <= max` at its scope is
  422 `range_inconsistent` (the keys of a group share one advisory lock). Backstop in the readers: the default is
  clamped into the range (`ps.clamped_default`), an inverted range is swapped and logged (`ps.int_range`). An owner's
  window equal to the agency's current value is accepted even after AA narrowed the range.
- **Env override vs agency values**: an env override in force wins over every agency's value, so an agency's own value
  of such a key is refused (409 `env_override_active`) instead of recorded with no effect.
- **Env overrides live one release** (AA-1096 l5, crm-068): crm-068 retired the seven crm-064 overrides (env_override
  null, the `Settings` fields and env reads gone; list in `api/tests/unit/snapshots/aa1096_retired_env_overrides.json`).
  The mechanism stays; the required "Settings Lint" check (`tests/unit/test_aa1096_settings_lint.py` rule 4) refuses a
  retired override coming back, a literal of a retired env name in `app/` or `scripts/`, and any new override without
  a dated window of at most 14 days in `api/tests/unit/snapshots/aa1096_env_override_window.json`. A migration changes
  fields of existing keys with a `settings-edit` block (`api/scripts/gen_settings_defaults.py`).
- **Two keys on deletes** (tech lead Q7): `LIFECYCLE_DRY_RUN`, `JOB_RETENTION_DRY_RUN`, `AUDIT_RETENTION_DRY_RUN` and
  `PARTNER_ACCOUNT_CLEANUP_DRY_RUN` stay in Terraform as a hard never-delete floor; the admin switch
  `crm.retention.*_dry_run` (maker-checker) is the second key; a delete runs only while both are off. A live
  `crm_lifecycle` or `crm_audit_retention` run then still stops on the DM-7.2 growth rule (AA-1396, crm-099:
  `allowed = max(crm.retention.growth_factor x previous, floor)`, the CIS / Booking / TripPlanner rule; the previous
  run is the newest recorded one, live or DRY RUN, so the first live run compares with the approved DRY RUN). A stopped
  run stays stopped on the next days until a person approves the count: the kind's dry-run switch on for one run (that
  DRY RUN becomes the baseline), then off again. `crm_assistant_purge` (crm-114) follows both rules; its floor is
  `LIFECYCLE_DRY_RUN`.
- **Edited on** CIS Platform > Settings, CRM tab, relayed with the staff member's own token to `crm.ops.v1` 1.13:
  `GET /crm/ops/v1/settings`, `GET /settings/{key}/history[?tenant_id]` (full OPS readers), `POST /settings/{key}/changes`
  and `POST /settings/changes/{id}/approve|reject` (`crm-platform-admin`); maker-checker self-approval only while
  `crm.settings.two_person_approval` is off (dev phase, tech lead Q2; a high-impact one e-mails AA ops,
  `setting_self_approved`). An agency's own value is written in its `platform_tx` (one `setting_change` event in its
  audit). Routes `app/routers/ops_settings.py`, service `app/platform_settings/service.py`.
- **What the pages show (AA-1096 S280, crm.ops.v1 1.14, additive)**: `GET /settings` also lists, per platform+tenant
  key, `agency_overrides` (each agency's own value in force) and `agency_pending` (each agency's open change, decided
  with its `tenant_id`), read in one platform context per agency of the registry (RLS; an `ops_read` event only in an
  agency that has rows); each definition carries `reason_min` / `evidence_min` / `evidence_max`. A change starts now or
  later (422 `effective_from_in_past`); an approval a later value in force would hide is 409 `superseded_by_later`. An
  agency's history diffs its first own value against the platform value in force then. The staff agency overview
  shows the AI budget the gateway enforces, the agency's AI ceiling and its form quota with their source
  (`reads._policy_reader` steps out of `crm_support_reader` for those registry rows only). The owner sets the
  refund owner-approval threshold on Settings > Currency and exchange rates (`refund_owner_threshold_base`, base currency); an agent's
  `above_threshold` names `limit` / `limit_currency`. Settings > Forms reads the hourly quota from `GET /intake-forms`
  (`submissions_per_hour`, `submissions_per_hour_own`). A new-agency default reaches new agencies only: provisioning
  copies it into `crm.tenant_settings` (the guides say so).
- **The newest decision wins (AA-1096 S280 UX fix round, crm.ops.v1 1.15, additive; the CIS 407 rule)**: an approval
  in force now supersedes every other approved row of its scope, the rows in force and the scheduled ones (a schedule
  approved earlier would otherwise replace it on its date); a future-dated approval supersedes the schedules dated at
  or after it, and the rows in force give way on its date. `effective_from` is never re-dated (crm-064 append-only).
  The approval's answer names `superseded_versions` / `cancelled_scheduled_versions` (the CIS relay writes them into
  its audit row). `GET /settings` adds `approved_version` (the approved platform version in force, 0 = none: the base
  version of a platform change, also under an env override or a refused stored value) and `scheduled` (approved
  platform rows dated ahead).
- **Thresholds that were code constants (AA-1341, crm-097)**: `crm.pipeline.*` (quiet days, stalled days, first reply
  hours, morning e-mail hour), `crm.reports.*` (the "How the CRM is working for you" targets as `{measure: number}`,
  the ready-again months), `crm.duty.*` (reveal reason threshold and hourly limit, the Travelling now window choices
  and default), `crm.limits.*` (price rules, proposal inclusion lines, inclusion library, visa documents) and
  `crm.staff_console.*` (ops board window choices / default / look-back / deletion warning, break-glass minutes filled
  in; platform only). JSON shapes: `app/thresholds.py` (registry 422 on a broken shape, readers serve the seeded
  default). The API sends each number with the view that shows it (board `quiet_after_days` / `stage2_gate`, trip
  `stage2_gate`, refusal `needed`, reports `stalled_after_days` / `quiet_after_days`, tasks `digest_hour`, travelling
  `window_choices` / `reason_threshold` / `hourly_limit` / `reveals_left`, departure `reason_threshold`, staff board
  `window_choices` / `past_days` / `purge_warning_days` / `retention_days` / `t21_days`, break-glass agencies
  `minutes_min` / `minutes_max` / `minutes_default`); the web keeps no copy and its copy uses placeholders. Kept as
  code on purpose (inventory in `docs/implementation-notes/AA-1341.md`): the Stage 2 gate (crm-012 trigger), the AI
  budget alert levels (crm-032 CHECK), the ops release deletion after return and T-21 (data standard DM-7 / crm-034),
  the hard break-glass bounds (crm-033 CHECK; the longest time inside them is
  `crm.staff_console.breakglass_max_minutes`, crm-117, AA-1340) and the request / page bounds.
- **Guard**: `tests/unit/test_aa1096_settings_lint.py` (no new policy-looking constant in the governed modules, a
  baseline that only shrinks, every enforced key read by code).
- **Every key ships its guide** (the CIS 416 rule): `app/platform_settings/guides.json` holds the operator's guide of
  each key, `{en|vi: {what, raise, lower, when, example}}` (hand-edited; `crm.setting_definition` has no guide column
  and the reader never needs it). `/settings` and `/settings/{key}/history` serve it as `guide` in each definition; the
  CIS page shows it in the "what it controls" line and the Explain panel. A new key adds its guide in the same PR:
  `tests/unit/test_aa1096_settings_guides.py` fails on a key without a complete EN + VI guide, an orphan guide, an
  issue id or stage code in operator text, or an English example that does not name the default.
