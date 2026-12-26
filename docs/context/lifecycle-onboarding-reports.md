# Trip lifecycle, offline, reports and onboarding

> Detail page of [CONTEXT.md](../../CONTEXT.md): the CIS erasure saga stage 2, the thin lifecycle, the offline PWA, reports and insights, onboarding and import, and the help pages.
> Moved from CONTEXT.md on 15/12/2026 (AA-1353), unchanged except that relative links now start from this
> folder; edit it here and keep CONTEXT.md short.

## CIS tenant erasure saga, stage 2 (AA-1093, decision D2)

CIS runs the tenant offboarding erasure saga (root plan `docs/audits/2026-11-13-S279-session/aa1093-plan.md`, contract
`tenant.erasure.v1`): stage 1 (T0 + 30 days) CIS, Booking and TripPlanner; stage 2 (T0 + 90 days) the CRM alone. After
its window AA erases the agency's CRM data without the owner's click (D2); the tech lead approves one combined
fingerprint per round in the CIS admin, and the CRM applies only the plan hash approved for it.

- **Job** `crm_tenant_erase` (`app/lifecycle/tenant_erase.py`; pure rules `saga_rules.py`, record `saga_store.py`):
  each run pulls the feed, then works every request whose crm step is active. One report per request, round and mode
  (`crm.tenant_erasure_report`, crm-066), written in the transaction that did the work, posted afterwards; CIS's answer
  is kept (`accepted` or `refused:<code>`).
- **DRY RUN**: the plan = every count of `crm.erase_subject('tenant')` in DRY RUN, the keys to destroy (`shred`), the
  agency row whose name is replaced (`anonymise`), the tenant's Content studio invitations (`crm.studio_invitation`
  by `cis_tenant_id`, through `crm.erase_studio_invitations`, crm-067). Plan hash in the contract form, digests null
  (counts and round bind it, as CIS's own plan). `blocked` under a legal hold or while the owner's own offboarding
  erase runs.
- **Apply** (guards: the pilot, outside prod a synthetic tenant only, `TENANT_ERASE_APPLY_ENABLED`, the approved hash
  of this round before its expiry; then the recomputed hash must equal it, else `plan_changed`): one transaction
  cancels the owner's open offboarding / export requests, moves the agency to `offboarding`, withdraws its portability
  exports, runs the tenant erase as `crm_eraser`, crypto-shreds its keys (canary check), names the agency
  `Erased agency <first 8 of its id>` and sets it `offboarded`, deletes its studio invitations and writes the report
  and the audit row; the bucket objects go after the commit.
- **Verify**: the census of every `pii:` column of every crm table with a tenant column, plus the tenant's studio
  invitations; `ok` at 0 rows, else `failed` `census_not_zero` (`census_incomplete` for a table it cannot read).
- A CIS tenant without a CRM agency gets the same three reports over its studio invitations only. The owner-driven
  offboarding (section "CRM-14" and AA-967) stays as it is for an agency that leaves on its own.

## CRM-18 thin full lifecycle (AA-946)

Design v3 §6.3 CRM-18 (M4 base, M7 manual, M11 base, M12 v0); migration crm-016; code in `app/proposals/`
(`service.py`, `public.py`, `agreements.py`), `app/portal/` (`access.py`, `public.py`, `progress.py`), routes in
`app/routers/proposals.py` (`/crm/v1`) and `app/routers/client_pages.py` (`/crm/public/v1`); decisions in
`docs/implementation-notes/AA-946.md`.

- **Agreements** (Settings > Agreements, owner `TERMS_PUBLISH`): booking terms and waiver versions; publishing retires
  the published one of the kind; a published version never changes (DB CRM31), its SHA-256 is the database's.
- **Proposal** (the trip's Proposal tab): a text version with the client's sell amounts (currency, total, deposit,
  balance date) and the terms version; draft (every role) -> send (owner / agent, trip at Proposal): `price_hash`
  fixed, earlier sent version superseded, a `proposal` link for the lead through the dispatcher, path returned once
  ("Copy link") -> the client accepts on C-03/C-04 (`/c/p/<token>`: typed full name, terms tick, the same price hash)
  -> deposit + balance schedule rows, a `collect_deposit` task.
- **Mark paid** (owner / agent `PAYMENT_MARK_RECEIVED`): one append-only `crm.payment`, the row paid, a
  `trip_commitment` payment (delete block); the deposit moves a trip at Proposal to Booked (`deposit_paid`, the
  computable booking gate) and invites every traveller to the portal. Void a due balance row (a deposit row is never
  void: 409 `deposit_not_voidable`; a deposit taken outside the CRM is marked paid with its method).
- **Portal base** (`/c/t/<token>`, one link per traveller, `client_link` purpose `portal`, 30 days, re-issue revokes):
  a 6-digit e-mail code (10 min, 5 tries, 5 an hour) sent from the agency's own mailbox (trip owner's, else the
  agency's; none -> 409 `code_delivery_unavailable`; `PORTAL_OTP_DEV_ECHO` on Dev returns it) opens a 12-hour session
  cookie. The stored code mail shows the code masked (`app/portal/codes.py`); the sender fills it in from
  `otp_challenge.code_enc` at send time and clears it, so no agency member can read a code in the Messages tab (the
  provider's Sent copy is the v0 limit below); the hourly date-rule run expires a pending code past its 10 minutes and
  drops its sealed copy. A `sign` code is 403 `stage3_locked` while signing is locked. Home: own Stage 3 progress (codes, never values), the waiver, for the lead the party's progress and the
  payment schedule. **Stage 3** (the F1 identity fields, write-only) and **signing** are 403 `stage3_locked` until the
  deposit is paid or the trip was booked with the `manual_booking` override (`crm.portal_unlocked`; DB CRM32 too). **E-sign v0**: published waiver + its hash, typed name, consent tick and a fresh
  signing code -> `signature_request` signed with a `trip_commitment` signature; the row keeps (sealed) the code's
  `code_delivery` and the canonical evidence record (no PII: the typed name only as its SHA-256) whose SHA-256 is
  `evidence_sha256` (DB CHECK), so the evidence re-verifies after the 24 h code purge.
- **E-sign v0 limit (known, re-review S251; the fix is Nghiệp's decision):** the code mail goes out from the agency's
  own mailbox (errata S247: never a platform sender) and Gmail / Microsoft / SMTP keep a **Sent copy** that the owner of
  that mailbox can read, and the same staff are shown each traveller's portal link. So `code_delivery = mailbox`
  proves "sent to the traveller's address from the agency's mailbox", **not** "only the traveller saw the code": the
  agency mailbox owner could sign in and sign as a traveller. Options in `docs/implementation-notes/AA-946.md`
  (Microsoft `saveToSentItems=false`, Gmail delete the Sent copy, an SES exception for code mails only, or no portal
  links shown to staff). Until then a v0 signature is agency-attested evidence, not proof of the traveller's sole
  control.
- **Stage 3 gate**: s3 = done (traveller x [details, waiver]) / all, stored on `trip.intake_completeness.s3`; 100
  opens booked -> pre_departure (API and DB); the `waiting_on` hook `portal_stage3` (60) answers `client` for a booked
  trip below 100 whose travellers have portal access.
- **Web**: the trip's Proposal tab (`components/proposals/ProposalPanel.tsx`), Settings > Agreements (`components/settings/AgreementsView.tsx`), the client pages
  `/c/p/[token]` (`components/proposals/ProposalPage.tsx`) and `/c/t` (AA-953; `components/portal/PortalPage.tsx`; the
  session cookie never reaches page script; only the `client.*` strings ship, `lib/clientMessages.ts`), BFF lines card
  AA-946 in `lib/bff.ts`. Dev E2E: `e2e/tests/lifecycle-thin.spec.ts` (portal steps need `PORTAL_OTP_DEV_ECHO`).
- **Portal per person (AA-953, CRM-24a; `app/portal/person.py`, `docs/implementation-notes/AA-953.md`)**:
  - **One link, cookie exchange** (§2.9 rule 1): `/c/t/<token>` (web route) sets `__Secure-aa_portal_link` (Path
    `/crm/public/v1/traveller`) and redirects to `/c/t`; the page talks only to `/crm/public/v1/traveller/*`. The
    token routes `/crm/public/v1/portal/{token}/*` stay (same functions).
  - **Who reaches whom (Fix E4)**: an e-mail address belongs to one client of the agency, so a companion without an
    address of their own is reached through the lead's (`delivery_of`). A code goes to that address; when it reaches
    more than one traveller with portal access, `POST /session` answers `pick` and the same code with a `traveler_id`
    opens a session acting as that person only (the `otp_challenge` row is re-bound to the chosen access). Two people
    on one address get two sessions; `POST /switch` moves a session inside its group without a new code. **A session
    is bound to the address its code went to** (`otp_challenge.sent_to_bidx`, crm-029) and re-checked on every call:
    it acts as a traveller only while that address still reaches them, so a companion given their own address, or a
    lead whose address the agency changed, ends every session the old address proved, on any link.
  - **Per person** (R22, §2.9 rules 2-3): own Stage 3, flights (`crm.traveler_flight`, local time + zone at the
    airport, R33), a write-only passport scan (`document` kind `passport_scan`, `uploaded_by_kind = traveler`, never
    readable here: 403 `document_write_only`, card R), the documents the agency shared with this traveller or the
    whole trip (another traveller's: 403 `document_not_yours`), the trip's lines shown to travellers without prices
    or cancelled ones, the accepted proposal's days. AA-1086: a confirmed AA line is shown by default (the Booking
    sync sets `visible_to_travelers` when it confirms the line: `BOOKED_SQL` on the move to confirmed, `line.confirmed`;
    no backfill: an older one is shown by the agency), so its voucher is released too, and the agency hides or shows it
    again on the trip's Bookings tab (crm-065: `PATCH /lines/{id}` with `visible_to_travelers` alone on a confirmed AA
    line; any other AA field stays 403 `aa_line_read_only`). The travellers' copy of an AA line's voucher names the
    agency, with no AA reference (the agent's copy names Adventure Asia). A dated day the accepted version leaves with
    neither a title nor a place takes the AA tour day of a shown AA tour line on that date (`aa_days.portal_days`); a
    day with either is the agency's. The lead also sees the group with names and each person's way in
    and gives a companion without an address one at the invite (`POST /companions`: only for a companion on this trip
    alone (409 `ask_your_agent`: the address lands on the agency-wide client record), never over an address on file,
    409 `email_in_use` for another client's address without naming them; refusals audited as denied and capped at
    three a day per lead (429 `too_many_attempts`). The lead gets a link back only for a companion reached through
    the lead's own address; a companion with their own address gets it at that address, and one with a live link is
    409 `already_invited` (the lead never rotates another adult's link).
  - A **lost or cancelled** trip has no portal (404 `link_not_found`).

## CRM-24b offline PWA (AA-954)

Design v3 C-09 "Itinerary (installable, offline)", R16, §2.9 rule 7 (Fix A2), WF-8; decisions in
`docs/implementation-notes/AA-954.md`. No migration.

- **Installable** (client host only, `/c/*`): `/c/portal.webmanifest` (`lib/portalManifest.ts`; `id`, `start_url` and
  `scope` `/c/t`, generic name "My trip" / "Chuyến đi của tôi" by `?lang=vi`, the app's own mark as PNG icons under
  `web/public/c/icons/`, drawn by `tools/pwa/pwa_icons.py`), the iOS meta and apple-touch icon on `/c/t`, and the
  "Install trip app" button (`beforeinstallprompt`) or the iPhone "Share, then Add to Home Screen" hint.
- **Service worker** `/c/sw.js` (`lib/portalServiceWorker.ts`, scope `/c/t`): keeps the **page shell only** (the
  server-rendered `/c/t`, which holds UI strings and the date locale, and the `/_next/static/*` files that page loaded,
  sent by the page once a traveller is signed in and replaced as a whole); network first for `/c/t`, cache first for
  static files. It never answers or stores an API call, a document, the link landing `/c/t/<token>` or another origin.
- **Itinerary-only copy** (`lib/offlineItinerary.ts`): the page keeps one Cache Storage entry
  (`aa-portal-data-v1`, `/c/t/offline-itinerary.json`) built by **copying named fields** of the signed-in home: the
  trip title and dates, the days (date, title, place, zone), the services without class or price, the agency name and
  `agency_contact`, `saved_at`, `link_expires_at`, `offline_ref`. Never Stage 3, the envelope, documents, flights,
  names, the group or payments (card R: `web/tests/offlinePwa.test.ts` inspects every cache).
- **Rules** (server wins, nothing is written back): every signed-in answer replaces the copy (also after "Switch");
  a signed-out answer keeps it only when its `offline_ref` is this link's; 404 (link gone) clears; sign-out and
  "Remove from this device" clear every `aa-portal-*` cache; a copy past `link_expires_at` is never shown and is
  dropped. No network: the page shows the copy with "last updated" (card E); the `online` event reloads the home. All
  writes need a connection ("You are offline"); there is no background sync and no push (v1).
- **API** (`app/portal/public.py` `home`): both answers carry `offline_ref` (a hash of the token hash under its own
  prefix: opaque, stable per link); a signed-in answer adds `link_expires_at` (the link's expiry, `ClientLink.expires_at`)
  and `agency_contact` (`{"email"}` of the agency mailbox the portal mails come from: the trip owner's, else the
  agency's; `null` without one). `api/tests/integration/test_portal_offline_api.py`.
- Dev E2E: `e2e/tests/lifecycle-thin.spec.ts` step 6b (offline reload, sign-out clears the caches).

## CRM-34 reports + AA insights (AA-966)

Spec modules 16 and 17, design v3 A-14 Reports, A-01 Home tiles, S-03, R23 (Lost analytics), R28 (year-on-year
tiles), report catalog S258 CRM-01 / CRM-02 (CRM-05 monthly mail and CRM-03 / 04 / 06 stay with their cards).
Implementation notes: `docs/implementation-notes/AA-966.md`. Every agency number is computed on page open from the
agency's own rows (`app/reports/`), so `crm.metric_daily` (design R28, 25 months) is not created yet. One expand
migration, `crm-031` (the trip-level insight fact for module 17).

- **Routes** (`app/routers/reports.py`, AGENCY, `Action.REPORTS_VIEW`, every role): `GET /crm/v1/reports/summary?
  period=30d|90d|12m|ytd&owner=me|<member id>`, `GET /crm/v1/reports/tiles` (Home: last 12 months, everyone),
  `GET /crm/v1/reports/export?section=…` (CSV). Read-only SQL in `app/reports/queries.py` inside `tenant_tx()`, so FORCE
  RLS keeps each agency to its rows; trashed rows never count.
- **Definitions.** Window = local days of `tenant_settings.timezone`. Cohort = trips created in the window; won = the
  trip reached Booked (its stage, or a stage-history row a later Undo did not reverse; a booked-then-cancelled trip
  stays won); the funnel counts, per forward stage, the cohort trips that reached it. Lost / cancelled reasons: trips
  that ended so in the window. Money (owner / agent only, `view_margin`): confirmed booking lines by confirmation date,
  head money rows in the base currency (frozen at confirmation, R17 / R18), margin = sell - cost over lines with both
  (as the ledger). The assistant gets no money section and no money query runs (crm-014 would return no rows anyway);
  its Adventure Asia share is counted in booking lines. Outstanding follows A-10 Receivables: open invoices in the
  `RECEIVABLE` statuses (open, payment_claimed, expired), paid = payments only (a refund never reopens an invoice),
  each invoice's balance clamped at 0 before the currency sum; plus schedule rows still due that no live invoice bills
  yet ("not invoiced yet": a billed row's money is in its invoice, never counted twice); each in its own currency. Team: per member open trips, new, won, overdue tasks, first
  reply (median minutes from the trip's creation to the first message sent from the CRM; imported mail never counts).
- **Comparison (R28).** Same window a year earlier when the agency's first trip is on or before that window's start;
  else the last three calendar months (`trend_3m`); `none` without trips.
- **Success metrics.** One source query per measurable spec §6 success line (`SUCCESS` in `app/reports/service.py`);
  modules 8, 13 and 14 answer `not_built` until their cards land.
- **CSV** (`app/reports/export.py`): UTF-8 BOM, CRLF, the spreadsheet formula guard on text cells (numbers stay
  numbers), a money section is 403 `role_forbidden` for the assistant (the margin serializer filters JSON only), and
  every download writes a `report_export` audit event (the module 16 success metric).
- **AA insights** (crm.ops.v1 1.5, `GET /crm/ops/v1/insights?dimension=&quarter=YYYY-Qn`, any OPS reader): one
  calendar quarter only (422 `invalid_quarter` otherwise), so two answers never overlap or nest and cannot be
  subtracted. `console.platform_insights` opens `platform_tx()` per active agency (synthetic agencies only outside
  prod), reads the opt-out as crm_app first, then the facts as `crm_insights` (`tenancy.as_insights_reader`): the
  destination dimension from `crm.v_insight_fact` (crm-006, one row per trip and destination), every other dimension
  from `crm.v_insight_trip_fact` (crm-031, trips per band combination, so a trip's party counts once);
  `app/reports/insights.py` checks the grain, publishes a cell only with >= 10 travellers from >= 3 agencies and no
  agency above 70 % of them, returns no agency id and no total, only how many cells were held back. Not guaranteed:
  the cells are live, so changing one agency's opt-out between two reads of a quarter shows that agency's share
  (platform write, audited; a frozen per-quarter table is the follow-up). Like `/data-coverage`, no per-agency audit event (totals only). The
  CIS admin page S-03 reading it is a follow-up in AA-CIS-App.
- **Web**: `/reports` (`web/app/(crm)/reports/page.tsx`, kit `KpiTile` + `DataTable`, filters in the URL, the CSV
  through the BFF line `reports/(summary|tiles|export)`), the Home tiles (`components/reports/HomeTiles.tsx`; a failed
  read shows nothing), the access log names a report download.
## CRM-31 onboarding + import (AA-962)

Design v3 §2.7 "Onboarding (Fix E2)", §11.5, R6, R43 (in-app); errata S247 §1 / §2 (Connections, controller settings,
the owner acknowledgement). Implementation notes: `docs/implementation-notes/AA-962.md`.

- **Checklist** (`app/onboarding.py`, `GET /crm/v1/onboarding`, every role): three required steps (connect a mailbox,
  invite the team, embed the inquiry form) and optional ones (import clients, review duplicates, card payments or bank
  transfer, deposit rules, templates, privacy settings, kickoff call, help centre). Done = the agency's data shows it
  (a connected `channel_account`, a second member or an invitation, an inquiry from a form, an imported client, ...) or,
  for the steps the data cannot show, the owner's mark (`PUT /onboarding/steps/{key}` `done` / `later` / `open`,
  `ONBOARDING_MANAGE`, owner). A required step never goes on "Later". Home shows the required steps and the open
  optional ones; `/onboarding` the full list.
- **Connections** (same read): mailbox, card payments (Stripe; bank transfer as a flag), SMS / WhatsApp (Twilio), the
  ICS calendar feed and an e-sign provider when one exists, each in `not_set_up` / `connected` / `needs_attention` /
  `disconnected`, read from `channel_account`, `payment_provider_account`, `integration_credential`, `calendar_feed`:
  status codes only, never a credential, account reference or address. Web: Settings > Connections and privacy.
- **Controller settings and acknowledgement** (`PUT /onboarding/controller`, `POST /onboarding/acknowledgement`,
  `DATA_SETTINGS`, owner): the privacy-notice link (https), the data-request contact (one line), the agency's consent
  wording; the version of the shared-responsibility text (`ACK_VERSION`, the text is in the web EN / VI; a proposal
  until the business owner's legal wording replaces it, then a new version asks again), who and when, one
  `acknowledge` audit event. 409 `version_changed` for another version. The public inquiry form reads them
  (`app/intake/public.py` `read_form`): the agency's privacy link when the form has none of its own, its consent
  wording on the contact box (none = the page's default text) and its data-request contact under the form.
- **Import** (`app/imports/`, `CLIENT_IMPORT`, owner; web Settings > Import clients): four files in the design's order,
  clients (`client_ref`, `name`, optional contact fields, DOB, nationality, channel, marketing consent),
  relationships (two client refs and a relation kind), trips (`trip_ref`, the lead's `client_ref`, `title`, dates,
  status `completed` / `cancelled` / `lost` / `inquiry`, companions), notes (`text` and a client or trip ref). CSV
  (comma, semicolon or tab; UTF-8) or the first sheet of an `.xlsx` (`formats.py`, a standard-library streaming
  reader: `iterparse`, an 8 MB inflated-byte budget per zip member, capped shared strings; run in a thread), at most
  5 MB and 5,000 rows. `POST /client-imports/preview?entity=` (raw body) is the dry run: **a missing
  column is 422 `missing_columns` before anything is read or written (card R)**; otherwise the counts per outcome
  (`create`, `match`, `already_imported`, `duplicate_in_file`, `invalid`), the `possible_duplicate` warnings and up to
  200 row issues (row numbers and codes, never a value) and the file's SHA-256. `POST /client-imports?entity=&sha256=`
  starts the job with the same file (409 `file_changed` otherwise); `GET /client-imports[/{id}]` reads the progress
  from the job rows (no import table: a run leaves no personal data behind). Dedupe: the row's ref
  (`import_ref_bidx` or one of the client's `import_ref_alias_bidx`, **re-running an import creates nothing, card E**),
  then the e-mail / phone blind index (a known client is matched and gets the ref, as its own or as an alias; nothing
  else changes), then the earlier rows of the file (a row sharing an earlier row's e-mail / phone is a `match` with
  code `duplicate_contact`: its ref points to that client). Every ref the clients phase accepted resolves in the
  relationships, trips and notes phases. Imported clients get
  `lead_source = 'import'` and belong to the importing owner; a marketing consent column writes one `consent` row
  (`source = 'import'`) for a new client only. Trips: one `trip_stage_history` row (reason `import`), both party twins,
  age bands at departure. `phone_region` (ISO alpha-2) reads local numbers without `+`.
- **Duplicates and merge** (`app/travellers/merge.py`): `GET /client-duplicates` (every role, one `list_view` event)
  lists live clients sharing the normalised name, e-mail or phone (blind indexes, no decrypt to find them);
  `POST /travelers/{keep_id}/merge {other_traveler_id}` (`CLIENT_MERGE`, owner) moves trips (both twins; the lead role
  when both were on a trip), notes, documents, conversations, dispatch rows, call slots and public-form submissions,
  re-makes relationships from the kept client, copies consents (time and source kept), moves health codes when the kept
  client has none, fills the F1 fields the kept client lacks (re-sealed under its row id), carries every import ref
  of the other client (own ref when the kept one has none, else aliases: a re-run finds the kept client), then puts
  the other client in the trash (`app/lifecycle/trash.py`: its purge erases the rest, one F1 record stays). 409
  `merge_blocked` (with `blockers` and `swap_possible`) when the client that would go has client links, portal access,
  signatures or accepted terms (that evidence names it); 409 `legal_hold` for a held client.
- **Help** (`web/app/(crm)/help/page.tsx`): the guides each step and connection links to (`/help#<topic>`), EN / VI.

## CRM-37b What's new, preview, help, data pages (AA-970)

Design v3 card CRM-37b (R42 What's new + preview switch, R43 help pages). Implementation notes:
`docs/implementation-notes/AA-970.md`.

- **What's new** (`web/lib/whatsNew.ts`, Help & what's new `#whats-new`): entries EN / VI, newest first, shipped with
  the release that brings the feature (reviewed in its pull request). The design's `release_note` table is not built:
  a note only changes with a release. A link shows only to a role that sees that part of the app (`lib/nav.ts`).
- **Preview switch** (R42 `release_channel`): the settings key `crm.release.preview` (crm-072, platform+tenant, off),
  set per agency by an AA administrator on CIS Platform > Settings (CRM tab, the agency's own value; audited and
  versioned by crm-064). `GET /crm/v1/me` answers `preview` (the agency's value, read inside its context). The web
  shows a preview feature only when `previewOn(me, flag)` is true (`web/lib/preview.ts`: the registry of preview
  features, each with its area); a What's new entry with `preview` shows only to an agency on preview. Today the
  preview features are the Help page's Preview panel and the installable agency app (`home.installable-app`, AA-1386,
  section "Installable agency app" below). The API refuses nothing on the flag: it is a UI channel.
- **R: no privacy or price logic behind a preview flag.** `api/scripts/preview_flag_lint.py` (run on the repo by
  `tests/unit/test_aa970_preview_lint.py` in Unit Tests) fails when a registry area, the path or an import of a web
  file that calls the gate, or the path or an import of an API module that reads the switch, is privacy or money
  (data rules, consent, erasure, reveal, access log; prices, payments, invoices, margins, commissions, finance, FX).
- **Help topics** beyond getting started (`#using`): the pipeline, clients, proposals, the inbox, tasks; and "Your
  data" (`#data`) with the public pages and Settings > Data and privacy.
- **Public data pages** `/legal/data` and `/legal/subprocessors` (public, `lib/hosts.ts`; not indexed while the annex is
  a draft): rendered from the root DPA Annex 3 §5 public summary (`AA-Ecosys/docs/legal/dpa-annex-3-subprocessors.md`,
  between its `public-summary` markers) copied by `api/scripts/gen_legal_annex.py` into
  `web/lib/legal/annex3.generated.json` and read by `web/lib/legal/annexMarkdown.ts` (a small Markdown subset; a table
  is a table with a status badge from 1024 px and one card per row below it). The CI job "Vendored CIS copies" fails when the copy differs from the root file on
  `master`. The body is the annex's English (the version that applies); the frame is EN / VI. Settings > Data and
  privacy links both pages.
