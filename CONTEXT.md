---
id: ARCH-06-partner
title: "AA-Partner — Repo Context"
description: Stack, boundaries, ownership, route classes, tenancy rules and working rules of AA-Partner (partner CRM API, crm.job worker, CRM web, and the tenant Content studio moved from AA-CIS-App); read it before designing or changing code in this repo.
type: explanation
status: active
owner: nghiep
audience: [engineer, agent]
applies_to: [aa-crm-api, aa-crm-web]
last_reviewed: 2026-11-05
review_every_days: 90
related: [ARCH-01, ARCH-06-booking, docs/adr/README.md]
---

# AA-Partner — Repo Context

AA-Partner is the fourth app of the Adventure Asia ecosystem: the CRM that AA gives to partner travel agencies to run
their own B2C clients, with live AA supply inside it and privacy by architecture, plus the tenant Content studio
(`portal/`, moved here from AA-CIS-App by CRM-P2a, AA-979, 25/10/2026), so that after P2b an agency has one host, one
sign-in and one sidebar. Today the repo holds the **walking
skeleton**: the API (AA-933, design card CRM-05: health routes, the three route classes and their token-audience
guards, `tenant_tx()` on FORCE row level security, the base table template `crm-002`, the `crm.job` runner); the
**identity vault** (AA-934, CRM-06: the `KeyProvider` with per-tenant DEKs under the KMS data key, AES-GCM field
encryption, blind indexes and the append-only audit of denials, `crm-003`); and the web (AA-935, card CRM-07: the
Next.js agency shell on the partner host with Cognito sign-in, a server session, the BFF allow-list, host routing,
EN/VI with locale dates, a health page), the agency directory `crm-004` and the Dev seeder of the synthetic agencies,
CI and the two Dev deploy workflows; and **Slice 1** (AA-936, CRM-08, `crm-005`): the public inquiry form on the
client host, `crm_intake_process` (blind-index dedupe, a repeat inquiry attaches to the open trip), the pipeline
board and trip workspace, intake-form settings, the two `crm.ops.v1` reads CIS uses, the LLM gateway stub with its
call log, and the Dev E2E; and **F1 / F2 complete** (AA-937, CRM-09, `crm-006`): `reveal(field, reason)`, the client
directory and profile, relationships with their inverse, health codes, documents under the tenant `docs` DEK, the
age band at departure, and the F2 views with the first NOLOGIN reader grants; and **F5 audit complete** (AA-940,
CRM-12, `crm-007`): monthly audit partitions with a verified 12-month drop, the hourly export to both Object Lock
buckets with a SHA-256 manifest chain, its verify script, and the owner's access log page with download; and **F4 roles**
(AA-939, CRM-11, `crm-008`): the permission matrix, the margin serializer on every `/crm/v1` response, the partner pool
sign-in with required MFA, invitations, team management, the reassign queue, owner recovery and the plan columns; and the
**F3 PII scrubber** (AA-938, CRM-10, `crm-009`): known values -> regex -> Bedrock Guardrails before any LLM call, fail
closed, the encrypted placeholder map and the EN/VI corpus gate; and **data lifecycle** (AA-942, CRM-14, `crm-010`): one trash with the agency's window, the delete block, archive enforced at the
dispatcher, legal holds, client erasure and agency offboarding through one deletion function (`crm.erase_subject`),
the daily `crm_lifecycle` run in DRY RUN by default, and Settings > Data and privacy; and the **L1 console**
(AA-941, CRM-13a, `crm-011`): `/crm/ops/v1` for the CIS admin "Agencies (CRM)" page (agency list, usage meters,
create agency, lock / unlock, first-owner invite, allowed features, insights opt-out, AA-raised export / deletion
requests the owner confirms, failed-job retry, owner recovery) behind a response key allow-list; and **Module 18 portability and deletion** (AA-967, CRM-35, `crm-026`): the
portability ZIP export (agency or one client) as a `crm.job` with progress and a single-use owner download link, the
data-request log, the verified client erasure receipt, and the agency deletion's cool-off and post-erase verification; and
**onboarding + import** (AA-962, CRM-31, `crm-030`): the getting-started checklist (three required steps, optional ones
with "Later"), Connections and the controller settings, the owner's shared-responsibility acknowledgement, the phased
client import (CSV / .xlsx: clients, relationships, trips, notes) with a dry run and idempotent re-runs as
`crm_client_import` jobs, and the duplicate-client review and merge. Since then, through **crm-035**: AA insights
(`crm-031`), the **AI gateway v2** (AA-964, `crm-032`: the vendored `app/aa_llm/` core of AA-CIS-App, its own control
plane and the `crm.llm_call` ledger in the root ADR 0009 ledger v2 shape; since AA-1027 F4 (`crm-042` and AA-CIS-Infra
`crm_llm.tf`) Dev drafts call Amazon Nova Lite on acc2, the interim path while acc3 refuses every model; since AA-1138
(`crm-078`) the draft stage calls Claude Haiku 5.5 on acc1 first and keeps Nova Lite on acc2 as its last fallback), the AA staff console with owner-granted support access and audited break-glass (AA-971,
`crm-033`, WORKFORCE `crm-staff` client), ops releases to AA ground operations (AA-956, `crm-034`), commissions and
one-action cancel (AA-957, `crm-035`), and the offline traveller itinerary (AA-954, CRM-24b). The migrations table
below lists every file.

> Read this file before designing or changing anything here (AA-Ecosys steering, "CONTEXT.md first"). Change it in the
> same PR when a boundary, owner, route class or the stack changes.

Design sources, in order:

1. Root ADR 0010 — AA-Partner, one app for partner agencies (`AA-Ecosys/docs/adr/0010-aa-partner-app.md`), including
   decision 9 (integrations are bring-your-own). This repo's
   [`docs/adr/0001-implements-root-0010.md`](docs/adr/0001-implements-root-0010.md) records how it is implemented here.
2. Root ADR 0006b — partner pool, MFA, staff groups and **route classes**; ADR 0006 §8 (the verifier rules).
3. Root ADR 0008 / 0008a — a new app's integration rules and the CRM's exceptions (controller / processor, own schema,
   no cross-schema grants).
4. Root ADR 0003a — one job table per owner, the shared DDL template (CIS `shared/jobs/job_table_template.sql`).
5. The design: `AA-Ecosys/docs/audits/2026-10-21-S246-crm-design-v3/` (`design-v3.md`, `final/crm-design-final.md`,
   the errata) and the spec `AA-Ecosys/docs/research/partner-crm-spec.md`.
6. `AA-Ecosys/docs/database/schema-ownership.md` — who owns which schema and version key.

## Role in the ecosystem

Architecture diagram (AWS icons): `AA-Ecosys/docs/architecture/diagrams/partner.svg`, drawn from `partner.py` in the
same folder; the catalog page `AA-Ecosys/docs/architecture/diagrams/README.md` holds every view and is shown in the CIS
admin at `/admin/docs?path=docs/architecture/diagrams/README.md`.

- **Owns** schema `crm.*` on the shared acc2 RDS (`aa-cis-dev-db`, PostgreSQL 15), migration key `crm-NNN`, owner role
  `crm_owner`, runtime role `crm_app` (NOINHERIT, connection limit 6, pool 3), and the NOLOGIN readers
  `crm_ai_reader`, `crm_insights`, `crm_support_reader`, `crm_eraser` that `crm_app` reaches only by `SET LOCAL ROLE`
  inside `tenant_tx()` (roles from AA-CIS-Infra `roles/003`, `roles/004`, AA-932).
- **Owns** the agency's data: clients (travellers), trips, proposals, the agency's own suppliers and money records,
  CRM roles (owner / agent / assistant) and the agency audit (ADR 0010 decision 5). The agency is the controller, AA
  the processor (ADR 0008a decision 1).
- **Consumes** only through versioned HTTP contracts (root `docs/contracts/`): `booking.b2b.v1` (AA-Booking),
  `catalog.http.v1`, `tenant.membership.v1`, `tenant.addons.v1` (AA-CIS-App; AA-1036 R3: the CRM owner's add-on
  request, `app/cis/addons.py`, scope `cis.tenant/addons`). Service calls use the M2M pool (ADR 0006b decision 7):
  `app/cis/m2m.py` asks the aa-m2m pool for one scope per call (AA-978). `tenant.membership.v1` is pulled by
  `crm_membership_pull` (section "CIS membership feed" below); CIS is a revocation and lifecycle source there, never a
  positive gate and never a source of CRM roles.
  AA-947: `booking.b2b.v1` (quotes, holds, confirms, the `/events` feed) through `app/booking/` and `catalog.http.v1`
  (the AA tour cache) through `app/catalog/`, with the same M2M client (section "CRM-19" below). AA-951: `catalog.http.v1`
  1.2 `/aa-content` (AA prep packs and starter templates, AA-977) into `crm.aa_content` (section "CRM-22" below).
  AA-1030: `booking.b2b.v1` is consumed up to **1.4** (`GET /tariff`, the agency's AA tariff; section "CRM-19",
  "AA prices"); AA-1152: **1.11** `GET /add-ons` (the "AA add-on" drawer and the planner prices, section "CRM-19");
  AA-1188: **1.12** (the tariff's twin share, availability and coverage fields, `GET /terms` `quote_rules`; "AA prices"
  and "Booking conditions with AA"); AA-1369: **1.16** `TariffItem.includes` (what an AA tour price includes; "AA
  prices") and `QuoteLine.warnings` (read tolerantly by `app/booking/quote_warnings.py`; the builder shows a double
  dinner at quote time, section "CRM-21a"); AA-1358: **1.17** `supplier_not_confirmed` on the AA confirm (section "AA
  confirms before the client books").
  **Pilot fence** (S298, AA-1054 follow-up, root ADR 0006a A15): the CIS switch `cis.platform.pilot_e2e_fence`, read
  over `catalog.http.v1` **1.6** `GET /catalog/v1/pilot-fence` (`app/auth/pilot_fence.py`: one process cache kept for
  the `cache_s` CIS sends, a failed read retried after 30 s). The class guard refuses a WORKFORCE token of the E2E
  mailbox domain (A10b, A10c, A10d, A10h, A10j, any other local part) with 403 `e2e_pilot_fence` while it is on and 403
  `e2e_pilot_fence_unknown` while CIS says unknown, cannot be read, or is not configured outside test / local (fail
  closed); right after the Dev-only lock (outside dev the answer stays `e2e_read_only`). Real staff never read it.
  **Currency rule: USD only** (AA-1191, tech lead S295): which currencies the CRM shows and accepts for what an agency
  sells and is billed is the CIS setting `cis.billing.enabled_currencies` (CIS Platform › Settings › Enabled
  currencies; default USD only, USD always enabled), read over `catalog.http.v1` **1.5** `GET /catalog/v1/currencies`
  (`app/catalog/currencies.py`: one process cache kept for the `cache_s` CIS sends; CIS down = the last answer, before
  any answer or without `CIS_API_URL` = USD only; never a CRM copy of the value). `GET /crm/v1/currencies` serves it to
  the web. Refused with 422 `currency_not_enabled`: a new builder version (`POST /trips/{id}/builder`: a skeleton in
  the currency picked, or a working copy of a version in that currency, whose prices are never re-priced; the trip
  page then offers a new skeleton in USD), a text proposal created in it or moved to it (the stored currency sent back
  on a draft PATCH is accepted; "New version" of such a proposal starts in USD with empty amounts), a new base currency (Settings ›
  Payments; the stored one stays), a planner price step and an AA prices read (`GET /aa/tariff?currency=`). Listed
  without the other currencies: the AA prices currencies (`GET /aa/tariff/currencies`, the web falls back to USD
  only), the planner price steps and the pickers (proposal and builder currency, base currency: hidden while USD is the
  only one). Stored VND values stay (no conversion). The money form of a
  trip line (Bookings tab: cost, sell price, expected commission) and "Add AA item" take USD only (AA-1484, tech lead
  S326), with no currency to pick: money stored in another currency is shown as a note over an empty field and stays as
  stored until a USD amount is typed (`web/lib/ledger.ts` `usdAmount`, `typedMoney`); the API still accepts a cost in
  another currency. Outside the rule: the other supplier-side currencies (supplier bills, commission records, FX
  overrides, services, Booking contracts) and the money formatting helpers.
  AA-1093 stage 2: `tenant.erasure.v1` 1.0 (AA-CIS-App, byte copy in `docs/contracts/`): the CIS tenant offboarding
  erasure saga's requests (`GET /tenant/v1/erasure-requests`) and the CRM's reports (`POST .../reports`), scope
  `cis.tenant/erasure` (section "CIS tenant erasure saga, stage 2" below).
- **Consumes** (AA-1105, root ADR 0022) the CIS learning API `learn.http.v1` from the web only, on the academy host
  (section "AA Academy host"), with the learner's WORKFORCE `academy-web` token.
- **Publishes** `crm.ops.v1` under `/crm/ops/v1` to the CIS admin (L1 platform console); since 1.5 (AA-966) it also
  carries the AA insights read `GET /insights` (spec module 17, design S-03), instead of a separate `crm.insights.v1`;
  since 1.6 (AA-964) the CRM ledger rows `GET /llm/calls` for the CIS Calls tab (section "CRM-33a" below); since 1.18
  (AA-1174) `GET /privacy-evidence` (`app/routers/ops_privacy_evidence.py`, any full OPS reader): counts across every
  agency for the last `days` days (1-365, CIS setting `cis.compliance.campaign_consent_window_days`) of marketing sends
  the gate let through, the sends to a contact whose latest marketing consent at send time was not a yes or whose
  address was suppressed then (expected 0; erased contacts are counted apart, not as violations), and the consent
  decisions recorded with the newest one's time. Each agency is read inside `platform_tx` (RLS FORCE, `app/ops/privacy_evidence.py`); counts and one
  timestamp only, so no agency audit event. CIS Platform › Compliance reads it on Refresh evidence (source `crm_ops`).
- **Never** grants another app's role anything on `crm`, never reads another app's schema (no cross-schema grants in
  either direction: the isolation probe asserts 42501 both ways), never writes content (ADR 0002), never owns prices
  (ADR 0005: Booking does).

## Run it locally

The shortest path that works without AWS access. The [README](README.md#run-the-tests) has the full commands.

| Part | Command | Needs |
|---|---|---|
| Python setup | `cd api && python3.12 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt` | Python 3.12 |
| Unit tests | `ENVIRONMENT=test .venv/bin/pytest tests/unit -q` (in `api/`) | nothing else: no database, no AWS |
| API | `ENVIRONMENT=local .venv/bin/uvicorn app.main:app --port 8010`, then `curl -s localhost:8010/crm/health` | nothing for liveness (the database is optional at start); `/crm/health/ready` and every data route need one |
| Integration tests | `.venv/bin/python -m tests.integration.bootstrap_roles <superuser-dsn>`, then `.venv/bin/pytest tests/integration -q` with the admin DSN set as in the README | a throwaway PostgreSQL 15 database whose name ends in `_test` or `_ci` |
| Agency app | `cd web && npm ci && npm run dev` (port 3005); `npm test`, `npm run typecheck` | Node 22; a worktree, never the main checkout of the workspace |
| Synthetic agencies | `.venv/bin/python -m app.seed` (in `api/`): a DRY RUN unless told otherwise | a database |
| Pre-push checks | `scripts/install-hooks.sh` once per clone; each push then runs `scripts/pre-push.sh` | |

- Never point a local run at the Dev database. A full `npm run build` of `web/` needs
  `NODE_OPTIONS=--max-old-space-size=1536` on a workstation with little memory (README).

## Stack (same as AA-Booking)

| Part | Choice |
|---|---|
| Language | Python 3.12 |
| API | FastAPI, Pydantic v2, uvicorn (keep-alive 105 s > ALB idle 100 s, `--no-server-header`); every response carries `nosniff` + HSTS and a JSON body says `application/json; charset=utf-8` (`app/observability/security_headers.py`, AA-1111); input checks per data item and the sign-in protections: `docs/operations/security-controls.md` |
| DB access | asyncpg with plain SQL, no ORM; `ssl="require"`; pool `max_size=3` |
| Jobs | `crm.job` (ADR 0003a template, kinds `crm_*`), worker loop inside the API process |
| Lint / tests | ruff, pytest + pytest-asyncio; integration tests on PostgreSQL 15 with the RDS role shape |
| Runtime | ECS Fargate **ARM64** service `aa-crm-dev-api` on `aa-cis-dev-cluster` (acc2, us-west-1) |
| Edge | CloudFront `partner-dev.` -> VPC origin -> internal NLB -> ALB host + `X-AA-Origin` + `/crm/*` rule -> the service (AA-931 spike, ADR 0010 decision 2) |
| Image | ECR `aa-crm-dev-api`, IMMUTABLE, tag = git SHA, built natively on an arm64 runner |
| Web | `web/`: Next.js 16 standalone (React 19, TypeScript, vitest), the AA UI kit core vendored from AA-CIS-App (`web/app/_kit/core/`, root ADR 0016; inline styles from the kit tokens); ECS Fargate **ARM64** service `aa-crm-dev-web` (port 3000, `/healthz`), ECR `aa-crm-dev-web` (AA-CIS-Infra `crm_web.tf`) |
| Portal | retired (AA-1036 R3 slice 2): the tenant Content studio is part of `web/` (`web/app/(studio)`, section "One agency app"); the separate `portal/` app, its Fargate service `aa-crm-dev-portal` and its deploy were deleted after the cut-over. Section "Tenant portal" below is its history |
| Edge for the web | the same CloudFront distribution: the ALB rule `crm_api` (`/crm`, `/crm/*`) stays above `crm_partner_default`, which forwards every other path of the partner host to the web target group |
| Edge for the academy | AA-1105: `academy.<zone>` is a second alias of the agency distribution; the ALB rule `crm_academy_default` sends every path to the web target group (no `/crm/*` rule there); the web serves the academy only on that host (section "AA Academy host") |

AWS names follow the CRM naming contract of AA-CIS-Infra `cicd_crm.tf`: everything `aa-crm-<env>-*`, tag `App = crm`
(the product is AA-Partner, the resource prefix is `crm`).

## Detail pages

This file is the short entry point (AA-1353: it had grown to 4,345 lines, 539 KB). The detail moved, unchanged, to
[`docs/context/`](docs/context/); read the page of the area you change before designing or changing code there, and
update that page in the same PR as the code. A section that code or another document names as CONTEXT.md "<heading>"
is on the page whose row lists that heading.

| Page | What it holds | Sections, as headed in the old file |
|---|---|---|
| [Route classes, tenancy and data rules](docs/context/route-classes-and-tenancy.md) | The three route classes and their token guards, `tenant_tx()`, row level security and the data rules | Route classes (ADR 0006b decision 6); Tenancy and data rules |
| [Migrations](docs/context/migrations.md) | The table of every `crm-NNN` file and how a migration ships | Migrations |
| [Job runner, CI and release](docs/context/jobs-ci-release.md) | The `crm.job` runner and its kinds, the ops checks, CI and the release flow | Job runner (`crm.job`, ADR 0003a); CI and release |
| [Web and the one agency app](docs/context/web.md) | The Next.js agency web, its BFF and host routing, and the one agency app | Web (`web/`, AA-935); One agency app (`web/`, AA-1036 R3, root ADR 0019 d6 / d7) |
| [Tenant portal (history)](docs/context/tenant-portal-history.md) | How the tenant portal moved here and into the agency app | Tenant portal (`portal/`, AA-979 CRM-P2a) — history |
| [CRM core modules](docs/context/crm-core-modules.md) | Slice 1, Modules 1 and 2, the agency-line ledger, commission and cancel, finance, agency items and the service catalogue | Slice 1: intake, pipeline, LLM gateway (AA-936); CRM-15 Modules 1 + 2 (AA-943); CRM-16 agency-line ledger + suppliers (AA-944); CRM-27 commission + one-action cancel (AA-957); CRM finance: trip P&L, supplier bills, Bookings with AA, departure costs, profit cube (AA-1068); Agency items: the closed list (AA-1144); Agency service catalogue and supplier booking requests (AA-1069) |
| [Travel ops and sales partners](docs/context/travel-ops-and-sales-partners.md) | The departure roster, vouchers, PDFs, rooming list, passport and visa checks, and sales partners | Travel ops: departure roster, vouchers, server PDFs, rooming list, passport check, visa tracker (AA-1070); Sales partners and their commission (AA-1071) |
| [E-mail, SMS, workflows, tags and campaigns](docs/context/messaging-workflows-campaigns.md) | Modules 5, 9 and 10, tags and coverage, and campaigns | CRM-17 Module 5 e-mail (AA-945); CRM-28 Module 9 SMS and WhatsApp (AA-958); CRM-29a Module 10 workflows and tasks (AA-959); CRM-29b tags, system tags, coverage, ready to travel again (AA-960); CRM-36 campaigns (AA-968) |
| [Trip lifecycle, offline, reports and onboarding](docs/context/lifecycle-onboarding-reports.md) | The CIS erasure saga stage 2, the thin lifecycle, the offline PWA, reports and insights, onboarding and import, and the help pages | CIS tenant erasure saga, stage 2 (AA-1093, decision D2); CRM-18 thin full lifecycle (AA-946); CRM-24b offline PWA (AA-954); CRM-34 reports + AA insights (AA-966); CRM-31 onboarding + import (AA-962); CRM-37b What's new, preview, help, data pages (AA-970) |
| [Duty of care, ops releases and contracts](docs/context/duty-of-care-ops-contracts.md) | Duty of care and the calendar, ops releases to AA ground operations, contracts and waivers | CRM-30 duty of care + calendar (AA-961); CRM-26 Module 8 ops release (AA-956); CRM-25 contracts and waivers (AA-955) |
| [B2B client and AA lines](docs/context/b2b-client-aa-lines.md) | The B2B client of the Booking API, AA lines and their supplier and confirmation steps | CRM-19 B2B client + AA lines (AA-947) |
| [Proposals, holds, invoices and payments](docs/context/proposals-and-payments.md) | The proposal model and builder, client accept and hold, AA lines from the hold set, agency invoices, payments, claims and the text proposal | CRM-21a proposal model + day-list builder (AA-949); CRM-21b client proposal + accept + hold (AA-950); CRM-23 AA lines from the accepted hold set + confirm after the deposit (AA-952, C-M3 "confirmed"); CRM-23 agency invoices (AA-952 slice 2); CRM-23 payments, refunds and payment methods (AA-952 slice 3); CRM-23 claim, hold extension, re-hold and reminders (AA-952 slice 4); CRM-22 text proposal + Before you go (AA-951) |
| [Foundations, audit, roles and the L1 console](docs/context/foundations-roles-audit.md) | F1 / F2, the F5 audit, F4 roles and team, and the L1 console | F1 / F2 complete (AA-937, CRM-09); F5 audit (AA-940, CRM-12); F4 roles and team (AA-939, CRM-11); L1 console (AA-941, CRM-13a) |
| [Data lifecycle and the PII scrubber](docs/context/data-lifecycle-and-pii.md) | Trash, legal holds, erasure and offboarding, and the F3 PII scrubber | Data lifecycle (AA-942, CRM-14); F3 PII scrubber (AA-938, CRM-10) |
| [AI gateway, drafts, search and the assistant](docs/context/ai-gateway-and-search.md) | The AI gateway, Settings > AI and drafts, supplier confirmations, voices, global search and the library, the agency assistant | CRM-33a AI gateway, Settings > AI, drafts (AA-964); CRM-33b supplier confirmations, notes to AA options, voices (AA-965); CRM-32 global search + library (AA-963); The agency assistant (AA-704) |
| [AA support access, staff console and other hosts](docs/context/support-access-and-hosts.md) | Support access L2 and break-glass L3, the AA staff console, the installable app, the Academy host and the Dev seeder | AA support access L2 + break-glass L3 (AA-971, CRM-13b); AA staff console (`web/app/staff`, AA-1019); Installable agency app (CRM mobile Phase 0, AA-1386); AA Academy host (`web/app/academy`, `web/app/verify`, AA-1105); Dev seeder (`api/app/seed/`, AA-935) |
| [Configuration and platform settings](docs/context/configuration-and-settings.md) | The ECS task environment and the admin-editable platform settings | Configuration (environment of the ECS task, AA-CIS-Infra `crm_app.tf`); Admin-editable platform settings (AA-1096 L4, crm-064; S279 thresholds audit) |
| [CIS feeds and Content studio invitations](docs/context/cis-feeds-and-invitations.md) | The CIS membership and account feeds and the Content studio invitations | CIS membership feed (AA-978, CRM-P1); CIS account feed (AA-1028 R1 slice 2, root ADR 0019 d1 / d2); Content studio invitations (AA-979 CRM-P2b, root ADR 0010a) |

## Rules agents must not break

- Migrations are `api/migrations/NNN_*.sql` (key `crm-NNN`), run as `crm_owner` by AA-CIS-Infra only (the byte copy,
  then Migration Apply; DB Migrate only for a destructive file). Every tenant table follows
  `api/db/templates/tenant_table.sql`; never a password, LOGIN, role DDL or a grant outside schema `crm`
  ([migrations](docs/context/migrations.md)).
- Request code reaches data through `app.tenancy.tenant_tx()`; job rows go through `app.jobs.queue`, and job payloads
  and results are ids only ([route classes and tenancy](docs/context/route-classes-and-tenancy.md),
  [job runner](docs/context/jobs-ci-release.md)).
- Each route prefix accepts exactly the token its route class names (ADR 0006b decision 6, the prefix table in
  [route classes and tenancy](docs/context/route-classes-and-tenancy.md)); read it before adding a route.
- Table and column names come from the migrations or `AA-Ecosys/docs/architecture/db-schema-reference.md`, never
  from memory. Underscore environment variable names are set by Terraform (AA-CIS-Infra `crm_app.tf`) or the
  orchestrator ([configuration and settings](docs/context/configuration-and-settings.md)).
- The repo is public: no AWS account ID, ARN, VPC / SG / subnet ID, Cognito pool ID or real personal data in any file.

## AI boundary for high-risk advice (AA-820)

The CRM sells non-AA ancillaries (flights, insurance, visas, transfers, fees; root ADR 0019 b6), so it is where an AI
feature could drift into advice the Anthropic Usage Policy (effective 12/11/2026) calls high-risk. The rule:

- **No CRM AI feature advises or decides about a specific client on insurance (choice, cover, underwriting or
  claims), visas and immigration, financing, instalments or credit, refunds or claims, unless a qualified agency member
  reviews each recommendation, with authority to change it, before it reaches the client, and the client is clearly
  told that AI was used.** The disclosure need not name the provider or the model.
- General travel information that does not apply a rule to one client's situation ("a visa on arrival exists for many
  nationalities") is not advice (the policy's exclusion for general information).
- Today this holds by design: the AI features are the reply / follow-up draft, which a member copies and sends by
  hand (`approval_required: true`, CRM-33a above), and the CRM-33b proposals (a supplier's booking status, AA option
  ideas), which a member reviews before anything is written; all under the staff `AiNotice`. A new AI feature that touches these
  topics (an insurance or visa suggester, an auto-reply, a traveller-facing chat) must add the review step and the
  disclosure before it ships, and its design cites this section.
- The agency-facing wording is in the terms of use (`web/lib/i18nTerms.ts`, keys `terms.ai.highRisk` and
  `terms.ai.prohibited`, page `/legal/terms#ai`), which summarise the AI Schedule v1.0 (root
  `docs/legal/tenant-ai-schedule.md`, approved by the tech lead under ADR 0019 b20; counsel reviews it before the first
  paying agency). The Content studio terms §3 (`portal/app/terms/page.tsx`) carry the same Schedule; both take its
  version and the provider policy links from an `aiTerms.ts` copy (`portal/app/_legal/`, `web/lib/`), kept equal by
  `api/tests/unit/test_portal_guards.py`. AA-Booking `CONTEXT.md` holds the same rule for Booking.

## Domain terms

- **Permission matrix**: the table of what each CRM role may do (`app/permissions.py`); **margin keys**: response keys
  only owner and agent see. **Invitation**: a single-use, expiring token mailed by AA; claimed (account created or
  found) then accepted by that account. **Owner recovery**: AA promoting an existing member to owner after 14 days.
  **Reassign queue**: open trips and clients whose owner left.
- **Agency** (tenant): a partner travel agency, one row in `crm.tenant`. **Member**: an agency user with a CRM role
  (`owner`, `agent`, `assistant`), one row in `crm.member`, identified by the token's `(iss, sub)`.
- **Route class**: the set of `(issuer, client)` pairs one API prefix accepts.
- **Traveller / client**: the agency's own customer, one row in `crm.traveler` (F1 vault, every identity field
  encrypted); never an AA Cognito user. Its **F2 profile** (`crm.traveler_profile`, random `traveler_token`, bands
  and codes only) is reached only through the encrypted pointer `traveler.profile_token_enc`.
- **Reveal**: opening one F1 field of one traveller on a member's click, with a reason code; always audited.
- **DEK / KEK**: a tenant data key (one per agency per purpose and version) and the key that wraps it (the KMS data
  key, or an agency's own key under BYOK later). **Blind index**: a keyed, truncated hash of a normalised value for
  exact match without decrypting.
- **Synthetic agency**: a Dev agency with `is_synthetic = true` and invented data (`app/seed/`); the only kind Dev
  accepts (ADR 0010 decision 3).
- **Inquiry**: a trip at stage `inquiry`, created by `crm_intake_process` from a form submission; a repeat
  submission of the same e-mail (or phone) while the lead's trip is still `inquiry` / `qualifying` attaches to it.
- **Intake form**: one public form of an agency (`crm.intake_form`, random `public_key` in its URL); its answers are a
  **submission** (`crm.form_submission`, payload encrypted, redacted after 90 days).
- **Access log**: the owner's view of the agency audit (`crm.audit_event`), 12 months in the app plus download.
  **Export manifest**: one row of `crm.audit_export_manifest`, the hash-chained record of one exported hour.
- **Trash**: a deleted object, restorable for the agency's `trash_days`, then purged. **Delete block**: a trip with
  money, a signature, a commission or a held / confirmed AA line cannot be deleted, only cancelled. **Archive**: a
  client hidden from lists and never messaged, history kept. **Legal hold**: a hold that suspends every deletion of
  its subject. **Erasure**: an immediate hard delete of one client (bypasses the trash). **Offboarding**: an agency
  leaves: export, then erase and crypto-shred.
- **Partner host / client host**: the agency app's host (Dev `partner-dev.`) and the travellers' host (later
  `go-dev.`); never one session across both.
