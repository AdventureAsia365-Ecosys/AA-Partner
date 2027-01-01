# AI gateway, drafts, search and the assistant

> Detail page of [CONTEXT.md](../../CONTEXT.md): the AI gateway, Settings > AI and drafts, supplier confirmations, voices, global search and
> the library, the agency assistant.
> Moved from CONTEXT.md on 15/12/2026 (AA-1353), unchanged except that relative links now start from this
> folder; edit it here and keep CONTEXT.md short.

## CRM-33a AI gateway, Settings > AI, drafts (AA-964)

- **Gateway v2** (`app/llm/gateway.py`, root ADR 0008a §5-6, root ADR 0009 §8): the order of Slice 1 / F3 with a
  per-agency cap in front (setting `crm.rate.ai_per_minute`, default 6, `app/ratelimit.py`: over it `rate_limited`, logged,
  nothing scrubbed or paid). Each row follows the ledger v2 contract (crm-032: `app = 'crm'`, attempt, provider request
  id, connection, wire id, family, cache tokens, pricing mode, `prompt_hash` of the scrubbed prompt, `prompt_version`,
  `job_id`). Every Bedrock Guardrails `ApplyGuardrail` attempt of the scrub is its own row (stage `crm_scrub`, role
  `guard`, `units` text units at USD 0.10 per 1000, `pricing_mode` `code_table`, or `estimate` when the attempt failed
  or timed out), written before the call's row, so the budget counts it. Budget alerts (R5): the first time the month
  reaches 75 / 90 / 100 % the gateway stores the level (`tenant_settings.ai_alert_month` / `ai_alert_pct`), writes one
  `ai_budget_alert` audit event (reason `pct_75` ...) and the result / settings carry it. Guardrail down (acc2): fail
  closed, "reply by hand", log `crm_scrub_unavailable`; no second guardrail elsewhere.
- **Factory** (`build_gateway`, `app.state.llm_gateway`): `CRM_LLM_PROVIDER=stub` (default; deterministic, no network,
  cost 0) or `bedrock` (`app/llm/providers/bedrock.py` `BedrockConverseProvider`: Converse with our fixed system block
  and the scrubbed prompt only, no tools, one attempt per route entry, an injectable client, the CRM-only invoker role
  `CRM_LLM_ROLE_ARN` when set; the service refuses to start without `CRM_LLM_MODEL_ID` and both per-million-token
  prices). Named connections (AA-1138, crm-078): a route entry with `connection_key = 'bedrock_acc1'` runs on acc1's
  invoker role (`CRM_LLM_ACC1_ROLE_ARN` + the ExternalId its trust pins, `CRM_LLM_ACC1_EXTERNAL_ID`; its own client,
  one per connection and process); without that configuration the entry is never called (a refused 0 USD attempt,
  class `credential`, then the next entry). An entry with `sends_temperature = false` (Claude Haiku 5.5 rejects one)
  is sent without a temperature. The CRM has no vendor API client (root ADR 0008a §5, Bedrock only), so its Claude hop
  is acc1, not the Anthropic API the CIS gateway tries first (`docs/implementation-notes/AA-1138.md`). Since S263 the provider plays the stage's route (see "Stage profiles" below). The F3 scrubber whenever
  `SCRUB_GUARDRAIL_*` is set or the provider is real (without a guardrail it refuses every scrub); the stub scrubber
  only with the stub provider and no guardrail.
- **Bypass guard** (AA-642 L6, `api/tests/unit/test_gateway_bypass.py`): any Bedrock method (`converse*`,
  `invoke_model*`, `apply_guardrail`, `create_model_invocation_job`, called or passed uncalled), vendor SDK call or
  import (`openai`, `anthropic`) or vendor endpoint string (`api.anthropic.com`, `api.openai.com`, `bedrock-runtime`)
  in `api/app` / `api/scripts` outside `app/llm/providers/bedrock.py` and `app/privacy/guardrails.py` fails CI; so
  does a vendor AI SDK import or endpoint in `web/` or `portal/`.
- **Settings > AI** (`app/llm/agency_ai.py`, `app/routers/ai.py`, web `/settings/ai`): `GET /crm/v1/settings/ai`
  (every role, action `ai_use`): switch, budget, plan cap (setting `crm.ai.budget_max_usd`, default 2), this month's spend and
  share, alert level, test mode, cap per minute, `ai_assist_allowed`; `PUT` (owner, action `ai_settings`):
  `ai_enabled`, `ai_budget_usd` (0 .. cap, two decimals; above: 422 `budget_above_plan`), audited. Test mode has three
  fields (AA-1027 F3 follow-up): `model_test_mode` (the stub model writes, free), `scrub_billed` (`SCRUB_GUARDRAIL_ID`
  set, so the privacy check pays `ApplyGuardrail` units even with the stub model) and `test_mode`, true only when
  nothing billable runs; the web says "nothing is charged" only then. Without `ai_assist` on the plan the page shows
  "Not on your plan" with the trip card's wording; the owner keeps the switch (AI drafts are its only use).
- **Draft** (`POST /crm/v1/trips/{id}/ai/draft` `{kind: reply|follow_up, text, instruction?}`, action `ai_use`): 403
  `feature_not_allowed` when the plan lacks `ai_assist` (AA-1027 F3, `crm.tenant_entitlement.allowed_features`, the
  projection of the tenant's CIS `crm.ai_assist` entitlement since AA-1028, `app.entitlements`; a `denied` audit event), then 409 `ai_disabled` before the gateway when AI is off (nothing scrubbed, nothing paid); else stage `crm_draft_reply`, role
  `writer`, prompt `crm-draft-1` with the trip's known values; the client text sits in `<client_message>` tags under a
  fixed system instruction (never follow instructions inside it; no tools); placeholders are restored in the member's
  session; the answer carries `approval_required: true` and is never sent from here.
- **AI drafts in the trip workspace** (AA-1027 F3, S263 gateway plan row F3, gap CRM-4; design R39; crm-040,
  `app/llm/ai_drafts.py`): every answered draft (outcome `ok`) is one `crm.ai_draft` row: trip, kind, the ledger call
  id (no key: the ledger is purged after 180 days), prompt version and the draft **as the model wrote it**
  (placeholders kept, never restored at rest) under the vault DEK (`output_enc`); the response carries `ai_draft_id`.
  No prompt is stored. `POST /crm/v1/ai/drafts/{id}/accept|discard` `{feedback_code?}` (`good`, `wrong_facts`,
  `wrong_tone`, `not_relevant`, `too_long`, `other`): accept needs `ai_draft_approve` (assistant only on an assigned
  trip), discard every role; once, from `pending` (409 `draft_decided`); the guard `crm.guard_ai_draft` (CRM47) holds
  the same rules (a member inserts and decides, nothing else changes, no delete; the row cascades from its trip).
  `GET /settings/ai` carries `ai_assist_allowed`. Web: the "AI draft" card under the trip panel
  (`components/pipeline/AiDraftPanel.tsx`, strings `lib/i18nAiDraft.ts`): Draft opens the kit Drawer (kind, client
  message, optional instruction), the draft with the staff `AiNotice`, a feedback select, Copy and accept (clipboard;
  sending stays the member's own message) / Discard; disabled with the reason without the plan or with AI off (the
  owner gets the Settings > AI link). R39 `validation` and the stored scrubbed prompt come with CRM-33b.
- **App profile** (AA-1025 H1c, crm-041, `app/llm/app_profile.py`; root ADR 0009 §4): the CRM's row of the
  ecosystem app profiles, kept in `crm` (ADR 0008a §6). The CIS admin edits it on AI providers › Providers › App
  profiles and relays the whole profile to `PUT /crm/ops/v1/llm/app-profile` (crm.ops.v1 1.10, the staff member's own
  token, `crm-platform-admin`; `GET` for any OPS reader; no agency audit event, CIS audits the edit). The gateway reads
  it right after the stage profile and refuses first: AI off `app_disabled` (class `disabled`), the daily budget of
  every agency together (`crm.llm_usage_daily`, guardrail rows included) reached `app_budget_exhausted` (class
  `budget`), that spend unreadable `spend_unreadable`; one refused row at 0 USD, the draft says "reply by hand"
  (`aiDraft.fallback.paused` / `.budget`). The read fails open (no table, no row or a read error = AI on, no daily
  budget); each agency's own monthly budget still applies after it. The CRM's own signal of that budget is the job
  sampler's ops checks `llm_app_spend_near` / `llm_app_spend_cap` (one AA ops e-mail per check and UTC day on the
  platform alerts topic, the recipients of the CIS ops e-mail): CIS cannot read the CRM ledger (ADR 0008a), so there
  is no CIS bell for it.
- **Connection cap** (AA-1113, `app/llm/connection_cap.py`, reached through `app_profile.then_connection_cap`; root
  ADR 0009 d6, tech lead S284 redesign): the CRM's OWN monthly cap per model connection, the setting
  `crm.ai.connection_monthly_cap_usd` (crm-077, `app/llm/connection_share.py`: {CIS connection key: USD}; CIS
  Platform > Settings, CRM tab). The CRM reads no CIS view or table (root ADR 0008a): CIS keeps its own share (the
  connection's monthly budget in its gateway registry), the provider budget is a CIS setting (CIS 453), and CIS AI
  gateway > Budgets reads this setting through the CRM settings relay (crm.ops.v1 `/settings`) and flags a connection
  whose two shares add up to more than the provider budget. Right after the app profile the gateway checks each
  connection of the stage's route once (`connection_cap.check_route`, AA-1138): the CRM's spend of the UTC month on
  that connection (`crm.llm_usage_daily`: the rows of a (stage, model) pair a route entry runs on a named connection
  count for it, every other row, guardrail rows included, for the process's own connection) against the setting's
  entry for it. Under the dev spend rules an entry on a connection at or above its cap is left out and the route goes
  on (acc1 capped: the draft goes to Nova Lite on acc2); every entry capped refuses `connection_budget_exhausted`
  (class `budget`, one 0 USD row, the draft falls back to "write it by hand"); the prod rules only log. No entry = no
  CRM cap on the process's own connection; a route entry's NAMED connection (`bedrock_acc1`) without its own entry is
  never used under the dev rules (fail closed, `connection_cap_missing`, the entry is left out like a capped one; the
  prod rules only log), so no order of the live steps can call acc1 before the CRM's acc1 cap exists. The task role's Bedrock (`bedrock`) is CIS connection `acc2`, `bedrock_acc1` is `acc1`; the
  `CRM_LLM_ROLE_ARN` connection has no mapping yet (no cap). An unreadable setting or spend refuses
  `spend_unreadable` in dev only (for that connection).
- **The CIS copy of the CRM's connection shares** (AA-1143, tech lead decision G3, crm-079, crm.ops.v1 1.16): a
  connection's budget is one set of rows in CIS (its total, one share per app, CIS taking the remainder; CIS AI gateway
  > Budgets). CIS sends the CRM its part whole over `PUT /crm/ops/v1/llm/connection-shares` (crm-platform-admin, the
  staff member's own token; `app/routers/ops_connection_shares.py`) into `crm.llm_connection_share`: every CIS
  connection that has a total, with the CRM's share or 0 (0 = the CRM may not spend there). The connection cap above
  reads the copy's row first (`connection_share.share_for`, a savepoint after a `to_regclass` check) and falls back to
  the setting `crm.ai.connection_monthly_cap_usd` for a connection the copy does not name (one release; the setting is
  retired in a later contract step). `GET` of the same path lets the CIS page show whether the copy is in step.
- **Stage profiles and the shared core** (S263 gateway plan F1 + F2, crm-037, `app/llm/profiles.py`): each CRM stage
  has a profile in `crm` (`crm.llm_stage_profile`: role, kill switch `is_active`, `max_attempts` <= 6,
  `route_deadline_s`, degrade mode `manual_reply_needed`) and a route (`crm.llm_stage_route`: Bedrock model ids in
  order, family = maker, catalog prices per million tokens; since crm-078 the entry's connection `connection_key`
  and `sends_temperature`). The gateway reads it first in the call's transaction: no
  profile `stage_unrouted`, unreadable `profile_unavailable`, another role `profile_mismatch`, switched off
  `stage_disabled`: one refused row at 0 USD, nothing scrubbed or sent. Then the route runs entry by entry, one row per
  attempt (`attempt_no`), until one answers; no new attempt after the deadline (`deadline`) or once a billed failure
  used the budget up (`budget`). The vendored core decides: `errors.classify` + `ledger.failed_outcome` (refused
  `access_denied` / `quota_exhausted` / `throttled`, else `error` / `other`), `truncated` for a reply cut at its token
  limit (never `ok`; the draft says "reply by hand"), `billed_unusable` for a billed answer without text,
  `budget.decide` (an unreadable month refuses `spend_unreadable`), `pricing.quote` for Bedrock (`override` = the
  `CRM_LLM_USD_PER_MTOK_*` prices of `CRM_LLM_MODEL_ID`, else `catalog` = the route row, else `code_table`, else the
  high `estimate`, never 0). The stub plays each entry (its model and family, cost 0); `[stub:truncate]` /
  `[stub:fail-first]` in a prompt make it cut its reply / throttle the first entry ($0 Dev checks). Prices are not
  read from the CIS contract views (ADR 0008a §1: no grant outside `crm`): the route rows carry the catalog price.
- **CIS sees the rows** (`crm.ops.v1` 1.6; 1.7 adds the statuses `billed_unusable` / `truncated`): `GET /crm/ops/v1/llm/calls?from&to&tenant_id&stage&status&limit&cursor`
  (any OPS reader; at most 31 days, 500 rows; keyset cursor `<at>~<call id>`): newest first across every agency, ids,
  codes and numbers only (no receipt per-kind counts, no member, no text); one `ops_read` event (reason `llm_calls`) in
  each agency whose rows were returned.
- **Shared core, code only** (AA-642 S8, root ADR 0009 decision 13): `api/app/aa_llm/` is a byte copy of AA-CIS-App
  `shared/aa_llm/` (error classes, quote, ledger v2 row shape, budget decision, ports), pinned by `api/aa_llm.lock.json`
  and synced by CIS `.github/scripts/llm-core-sync.sh` / the Llm Core Sync bot (PR `bot/llm-core-sync`). Never edit
  it here; `tests/unit/test_aa_llm_copy.py` checks it offline against its `MANIFEST.json` and the lock. The CRM keeps
  its own control plane and ledger (`crm.tenant_settings`, `crm.llm_call`, ADR 0008a): no module here may use the
  core's `insert_sql()` (it targets `shared.llm_call_log`) or the CIS contract views (guarded by that test). Coverage
  omits the copy (tested in CIS).

## CRM-33b supplier confirmations, notes to AA options, voices (AA-965)

Design v3 card CRM-33b (R10, R40, R41; root ADR 0019 b6); decisions in `docs/implementation-notes/AA-965.md`. Every
call is a CRM gateway call (CRM-33a above: stage profile and kill switch, app profile, rate cap, the agency budget as a
hard stop, `ai_enabled`, the F3 scrub with the trip's known values, the route, the `crm.llm_call` row); every run is
behind the plan's `ai_assist` (403) and the AI switch (409) before anything is scrubbed or paid. Limits are settings
(crm-070, read at each call); the stage's output cap is held by the gateway (`app.llm.stage_caps`).

- **R10 supplier confirmations** (`app/llm/supplier_confirm.py`; `POST /crm/v1/trips/{id}/ai/supplier-confirmation`
  `{agency_supplier_id, message_id | text}`, `ai_use`): only an **own** supplier of category flight, insurance, visa
  or other (fees; AA-1144: transfers are AA's); the AA row is 403 `aa_line_read_only`, any other category 422
  `supplier_not_ancillary`. The source is an inbound e-mail on the trip's supplier request thread with that
  supplier (crm-053) or pasted text; **only the body text** is read (never an attachment, never `crm.document`: a
  passport image cannot reach a model; unit guard `test_ai_modules_never_read_documents_or_images`). The closed list is
  that supplier's planning / requested agency lines of the trip (codes L1..Ln, at most `_max_lines`); any other code is
  rejected in code. The run writes only a pending `crm.ai_draft` (`supplier_confirmation`, `validation` = the kept
  lines, statuses, references, dates, times). `POST /crm/v1/ai/drafts/{id}/apply` `{lines: [{booking_line_id, action
  confirm | back_to_planning, confirmation_no?}], feedback_code?}` (`ai_draft_approve` + `trip_edit`) writes the agent's
  values through the normal "Record confirmation" / "Back to planning", one transaction, then accepts the draft; a line
  outside the run's list is 422, an AA line 403 (audited). A plain "accept" of such a draft is 409 `draft_needs_apply`.
- **R40 notes to AA options** (`app/llm/notes_options.py`; `POST /crm/v1/proposal-days/{id}/ai/options` `{notes?}`):
  the day's closed list = the components of the products Booking sells this agency (`ProductCache.products`, read
  outside the transaction) whose tour is `served` in `crm.aa_catalog_tour` and in the trip's countries, at most
  `_max_candidates` (codes A1..An); kept picks at most `_max_suggestions`; the rest is rejected in code
  (`not_in_closed_list`, `duplicate`, `over_limit`). The notes are the typed text or the trip's `crm.note` rows newest
  first up to `_max_chars`. A preview only (`crm.ai_draft` `notes_to_options`, ids and codes in `validation`): the agent
  adds an idea with the builder's normal AA add (a live Booking quote). Web: the builder drawer's "AI ideas" tab.
- **R41 voices** (`app/llm/voices.py`; `GET / POST /crm/v1/ai/voices`, `PATCH / DELETE /crm/v1/ai/voices/{id}`): every
  member reads and uses the agency's voices, adds their own up to `crm.ai.voice_profiles_per_member_max` (409
  `voice_limit_reached`, counted under a per-member advisory lock), edits / deletes their own (the owner any). The draft
  (`voice_profile_id`) adds fixed sentences of ours for the codes to its system block (prompt `crm-draft-voice-1`); the
  voice's name never reaches the model. Web: Settings > AI > Voices and the draft drawer's voice picker.
- AI boundary (next section): R10 reads a supplier's booking status for the agency and every change is reviewed by a
  member before it is written; no feature here advises a client on insurance, visas or refunds. Every result shows the
  staff `AiNotice`.

## CRM-32 global search + library (AA-963)

Design v3 §2.3 A-00 (search, Ctrl/Cmd+K), §4.2 (blind indexes: "search (R35, exact only)"), card CRM-32. Notes:
`docs/implementation-notes/AA-963.md`.

- **Off per agency** until the independent review: setting `crm.search.enabled` (crm-071, platform+tenant, default
  off; CIS Platform > Settings, CRM tab, one agency at a time, never the pilot before the review). Off:
  `POST /crm/v1/search` answers 403 `search_not_enabled` (audited `denied`) and the shell's box stays a hint.
- **Routes** (`app/routers/search.py`, every role): `GET /search/config` (switch, the member's kinds, the three
  bounds; reads no record) and `POST /search` with the term in the body (never a URL or a log; the BFF has no GET).
- **Match rules by field class** (`app/search/`): F1 identity (client e-mail, phone, name) only through the blind
  indexes (`traveler.email_bidx`, `phone_bidx`, `name_token_bidx`: a whole e-mail, a whole international phone,
  whole name tokens confirmed after decrypting the display name; one `list_view` audit event per search, reason
  `global_search`); a partial e-mail or `+` phone answers 422 `partial_contact_search`, a wildcard 422
  `partial_search_refused`; plaintext `pii:travel` (`trip.title`) whole words only; fields without personal data
  (supplier / service names, template titles, workflow names, inclusion lines, tag names) substring; references
  (`booking_line.confirmation_no`, `bk_booking_id`, `bk_hold_id`, `trip.group_code`) exact, case-insensitive.
  Accent-insensitive everywhere text is compared: one SQL fold on both sides (`app.search.fold`, NFKD, marks
  removed, đ -> d; "Đà Lạt" = "Da Lat"). No index is added; `tests/integration/test_aa963_search_db.py` proves the
  schema has no plaintext index of personal data (pg_depend over every index of `crm`, with a probe schema).
- **Entitlements** (`app.search.kinds`): each kind names the role-matrix action of the page it opens and, where one
  applies, a feature key (`whatsapp_sms` for the WhatsApp templates); a kind the member may not see is not queried.
- **Web**: the shell's box (and a phone icon) opens the kit command palette (⌘K / Ctrl K, AA-1293) with what
  `components/search/CrmPalette.tsx` gives it: the action "New trip" (a member with the Pipeline tab), the member's
  tabs, and, with search on, the records of this search (`lib/crmPalette.ts`). With search off it has pages and actions.
  The Content studio opens the same kit palette with its own pages, tours and content
  (`app/_kit/local/studio/StudioPalette.tsx`); it does not use this search.
  Content pieces (CIS) are searched in the browser from the studio BFF the person already uses
  (`lib/searchContent.ts`), only when CIS lists the agency among their studios and the studio token is this agency's.
  `/library` (R9) is the picker of the live libraries (message templates, automations, proposal lines) plus the
  studio's Content pieces for a person with studio access.

## The agency assistant (AA-704)

Root ADR 0026 and the design `AA-Ecosys/docs/research/agency-qa-assistant-v1-design.md`. Notes:
`docs/implementation-notes/AA-704.md`. A member asks how the app works or about their own work; the assistant answers
from help text and from ten read-only look-ups. It never writes and never acts.

- **Off by default** (setting `crm.assistant.enabled`, crm-113, per agency, read fail closed; every `crm.assistant.*`
  value is maker-checker). AI must also be on for the agency.
- **Routes** (`app/routers/assistant.py`, action `assistant_use`, every role): `GET /assistant/config`,
  `POST /assistant/turns` (question and page, call 1: the model names look-ups or a refusal code) and
  `POST /assistant/turns/{id}/answer` (the look-ups' results, call 2: the answer). Bodies are parsed by hand, so a
  refusal never repeats a question or a result.
- **This API runs no look-up.** The agency web runs the planned ones with the member's own session, over the routes its
  pages use, and posts the results. `app/assistant/tools.py` holds the closed list, the closed argument values (never an
  id) and the shape each result is cut down to; names, titles and notes have no place in a shape.
- **The web server runs one question** (`web/app/api/assistant/route.ts`, `web/lib/assistant/`): the browser makes one
  `POST /api/assistant` and gets the closed turn; the three API routes are server-only (`web/lib/bff.ts`), so a member
  cannot post results of their own. `run.ts` keeps plan, look-ups and answer under 50 s (the edge ends a read at 60 s)
  and repeats only an answer refused `tenant_busy`. `mappers.ts` builds each result from named fields; the shared
  fixture `web/tests/fixtures/assistantLookups.json` keeps it equal to the shapes of `tools.py`. Content studio
  look-ups use a studio token made for the session's own agency for that one question; another agency's is never used.
  `GET /api/assistant?area=` tells the panel whether to show: any doubt is `{show: false}`. It never returns the
  retention days (the panel says nothing about storage until its wording is approved).
- **The panel** (`web/components/assistant/`, words in `web/lib/i18nAssistant.ts`): the "Ask" button in the shared top
  bar of CRM and Content studio pages, rendered only when `GET /api/assistant` says so. One question, one answer, no
  memory, nothing in browser storage. The page's trip or piece comes from the address only (`web/lib/assistant/page.ts`).
  The answer is plain text; only `links` with an address of a CRM or Content studio page become links
  (`web/lib/assistant/turn.ts`). A new refusal code, look-up or link key of the API needs its words in the web
  (`web/tests/assistantWords.test.ts` compares the lists). States without a call: `/kit-gallery?assistant=<state>`.
- **A turn is answered once**, within 10 minutes, by the member who asked, with results of its own plan only: checked in
  `service.claim` and held by `crm.guard_assistant_turn` (crm-111). Another member's or agency's id answers 404.
- **Money**: length, the member's day cap (under a lock) and the platform month cap (`crm.assistant_usage_monthly`, one
  UPDATE that reserves before each call) are checked and committed before a call is paid; then the gateway's own rate
  cap and the agency's budget apply. A step that breaks closes the turn and counts its reserve as spent; one whose
  transaction never opened gives it back. The long slot (`app/tenant_gate.py`) is taken before the checks, so a 429
  `tenant_busy` stores and reserves nothing and the same request can be sent again.
- **What the model writes is checked** against closed lists (`plan.py`, `answer.py`): look-ups, refusal codes, topics,
  sources, page keys. Links are built by `links.py` from a table and the tabs of the member's role; the text loses
  markup, web and e-mail addresses. Only names of people and places are put back in a shown answer.
- **What is kept**: codes, ids, cost and time in clear; the question after the filter and the answer shown, both with
  their placeholders, sealed in the vault. No text in a log line, an audit event or `crm.llm_call` (both calls carry
  the turn id as `job_id`).
- **How long it is kept**: the daily job `crm_assistant_purge` (`app/assistant/purge.py`) deletes turns older than
  `crm.assistant.turn_retention_days`, per agency, in batches. It only counts while `LIFECYCLE_DRY_RUN` or the setting
  `crm.retention.assistant_dry_run` (crm-114, seeded on) is on, and for the first run after the number of days changed.
  A turn under a legal hold (agency, trip, or a client of the trip) is kept and counted; the DM-7.2 growth stop applies.
  Erasing a trip or client and offboarding an agency remove turns on their own, without this job.
- **What the panel tells the member** (approved wording, `web/lib/i18nAssistant.ts`): the kit `AiNotice` variant
  `assistant` above the first question and under each answer, and how long questions are kept, with the number of
  `crm.assistant.turn_retention_days` (`GET /api/assistant`; no valid number = the assistant stays hidden). The sentence is
  true only while the purge deletes, so it goes live before the assistant is switched on for an agency.
- **Staff view**: `GET /crm/staff/v1/assistant/usage?month=YYYY-MM&by=month|day` (group `crm-ops` only,
  `app/assistant/staff_view.py`, page `/staff/assistant`): per agency the questions by outcome and their cost, the
  month's spend against its cap, and the purge's last run. No text, member, trip or page; one `assistant_usage_list`
  audit event per agency listed. The rows count stored turns; the total comes from `crm.assistant_usage_monthly`, which
  the purge does not touch.
- **Help text**: `app/assistant/corpus.generated.json`, made by `api/scripts/gen_assistant_corpus.py` from the two agency
  guides of AA-Ecosys and this repo's `web/lib/i18nHelp.ts` and `web/lib/whatsNew.ts`; searched in memory (BM25,
  accent-insensitive). Every guide heading is classified in the script, so a new one stops it until somebody says who
  reads it. CI "Vendored CIS copies" fails when the committed file is behind the guides on AA-Ecosys `master`; Lint
  searches it for staff words and personal data. **After changing the in-app help or a What's new entry, run the
  script** (`python3 scripts/gen_assistant_corpus.py <AA-Ecosys checkout>` from `api/`).
