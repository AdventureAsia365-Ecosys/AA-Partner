# Duty of care, ops releases and contracts

> Detail page of [CONTEXT.md](../../CONTEXT.md): duty of care and the calendar, ops releases to AA ground operations, contracts and waivers.
> Moved from CONTEXT.md on 15/12/2026 (AA-1353), unchanged except that relative links now start from this
> folder; edit it here and keep CONTEXT.md short.

## CRM-30 duty of care + calendar (AA-961)

Design v3 R37 (A-02 Travelling now, F9 "an AA incident shows a banner") and R15 (calendar; the ICS link is the
design's fallback, §5.10). Implementation notes: `docs/implementation-notes/AA-961.md`.

- **Incident flags.** `crm_booking_sync` applies the booking.b2b.v1 1.1 events `departure.incident` /
  `departure.incident_cleared` (`app/booking/incidents.py` `apply_incident`): one `crm.incident_flag` per departure while
  open (a replay or a second incident while open: `incident_already_open`), one urgent `aa_incident` task per affected
  booked / pre-departure / travelling trip (the agent decides whom to reach; AA never messages travellers), the clear
  closes the flag (`incident_not_open` when none is open; an event without a departure or a known code:
  `incident_incomplete`). The affected trips are read at view time (live trips with a booking line on the departure):
  an agency without one sees nothing, a line added later is covered.
- **Travelling now** (`app/duty/service.py`, `/crm/v1/duty/*`, action `duty_of_care_view`, every role): booked,
  pre-departure and travelling trips overlapping a 1-31 day window from today in the agency's timezone (no end date =
  open-ended, the trip stays travelling until its return is set; a trip the stage job completed counts through its
  return day, up to today), grouped by region (the running AA line's tour country from the catalog cache, else the
  trip's first destination), the day number and the accepted proposal's day place, the running lines (the day number
  and place are those of `on_date`, the trip's first day in the window; the web says "Starts in N days" while the
  start date is after the view's `today`, `web/lib/duty.ts` `tripWhen`, AA-1129 S285); travellers **once each** with all their trips
  (card E) and only which contact fields exist, **no names**. `GET /duty/reach?region=` is one region on one day.
  `GET /trips/{id}/incidents` feeds the trip banner (open, and cleared in the last 14 days).
- **Bulk reveal** (`POST /duty/reveal`, action `reveal_contact`, or `reveal_sensitive` with the emergency contact):
  name, phone, e-mail, emergency contact of at most 50 travellers; up to 5 the reason is `duty_of_care`, above 5 one of
  `BULK_REASONS` is required (422 `reason_required`, card R); the member's reveals of the last hour (the reveal meter,
  per process) plus this request may not pass 60 (429 `reveal_rate_limited` with `Retry-After`, one denied event); one
  `reveal` audit event per traveller. Health codes stay one by one on the client page (consent checked there).
- **Calendar** (`app/calendar/events.py`, `/crm/v1/calendar`, action `calendar_view`): departures and returns of
  booked / pre-departure / travelling / completed trips (a completed trip keeps its events: a subscribed calendar keeps
  their UIDs), `due` payment schedule rows, `open` / `payment_claimed` invoices, signing deadlines (start - 21 days while a signature is
  pending), open tasks, requested / confirmed calls; scope `mine` (own trips, own or unassigned tasks on own trips,
  calls on own trips or clients) or `agency`; at most 400 days and 2,000 events.
- **ICS feed** (`app/calendar/feeds.py`, `/crm/v1/calendar/feed[s]`, action `calendar_feed_manage`): a new link revokes
  the member's active one; the URL `<PARTNER_WEB_ORIGIN>/crm/public/v1/calendar/<token>.ics` is returned once; stop =
  revoked (404 from then on; the page shows the revoked banner, saying whether an owner did it); the owner lists the
  team's active links. The feed (`app/calendar/ics.py`) carries a fixed English label, the trip's short reference and a
  link to the trip, never a title, name or amount; 30 days back to 365 ahead; counters written at most every 10
  minutes. A member's own Google / Microsoft 365 calendar gets a one-way push since AA-1011 (below).
- **Calendar push (AA-1011 part 3, crm-089 / crm-090; implementation notes `docs/implementation-notes/AA-1011.md`).**
  The Calendar card (`web/components/calendar/CalendarSyncPanel.tsx`, S310) sits on the Content studio's Account >
  Integrations (`web/app/(studio)/portal/_components/CalendarSyncCard.tsx`) and on the CRM's **Settings > Your
  calendar** (`/settings/calendar`, `web/components/calendar/CrmCalendarSync.tsx`, for a CRM-only member with no studio
  role; it reads the connections on the server and writes through the BFF: the OAuth start / complete and the
  disconnect are `BFF_ROUTES` lines, the read stays server-only): every role connects their own calendar by OAuth
  through AA's clients (`MAIL_OAUTH`: Google `calendar.events`, Graph
  `Calendars.ReadWrite` + `offline_access`; Microsoft answers 503 `mail_oauth_not_configured` until the Entra values
  exist). The redirect URI is the mailbox's `/connect/mail/callback`: a calendar state carries the prefix `cal.` (the
  callback sends it to `/portal/account/integrations?calendar_code&calendar_state`; a start with `return_to: "crm"`
  gets `cal.crm.` and goes back to `/settings/calendar`) and is sealed to its own AAD column
  (`oauth_state.calendar_state`), so it never completes a mailbox nor the other way round. The completion checks the
  granted scope of the token answer (S310, `oauth_sync.ACCEPT_SCOPES`: Google `calendar.events` or `calendar`, Graph
  `Calendars.ReadWrite`): without it nothing is stored, 409 `calendar_scope_not_granted`, one `calendar_connect` denied
  audit event (reason `scope_not_granted`). A connection whose push recorded `vendor_rejected` reads "Adventure Asia is
  finishing the setup" on the card (no reconnect asked). The refresh token is the
  member's own `crm.integration_credential` row (provider `google_calendar` / `microsoft_calendar`, integration DEK);
  only `app/calendar/oauth_sync.py` opens it (the `decrypt_secret` lint). `crm.calendar_connection` (one per member and
  provider, scope `mine` / `agency`, active -> revoked) carries the address (mail DEK) and the push counters. Routes
  `/crm/v1/calendar/connections` (GET), `.../oauth/start`, `.../oauth/complete`, `.../{id}/disconnect` (action
  `calendar_feed_manage`; a disconnect: the member or an owner; the start takes `return_to` `studio` / `crm`). The
  studio card reaches them through the studio's route
  handler `/api/studio/calendar` (`web/lib/studio/calendar.ts`; through `crmCall`, never the browser `/bff`:
  a studio session picks no CRM agency, so `/bff` answered 409 `no_agency_selected` on page load, S294) with the
  person's partner token and the studio's verified tenant; its read answers 200 `available: false` when the person has
  no CRM role in that agency (no CRM agency, a locked agency), and the card then says the calendar comes with a CRM role.
  Studio pages never import the CRM's `bffClient` (`web/tests/studioCalendar.test.ts`). The job `crm_calendar_push` (`app/calendar/push.py`)
  writes the `departure` and `task` events of `app/calendar/events.py` (S310, `app/calendar/push_text.py`: "Departure:
  <trip title> (<n> travellers)", "Task: <task kind> · <trip title>", EN, VI when a locale is passed; a one-line deep
  link to `/pipeline/<trip>` or `/tasks` on the agency host; only what the CRM shows the member on that trip, never a
  client record's name, an e-mail, an amount or a task's sealed title; the ICS feed keeps its fixed labels) from `crm.calendar_push.past_days` (7) back to `crm.calendar_push.window_days`
  (120) ahead: it lists the CRM's own events of the connection (private extended properties `aaCrm` = connection id,
  `aaCrmKey`, `aaCrmHash`), then creates, updates and deletes at most `crm.calendar_push.batch_size` (200) a run (a
  removal deletes every listed event in its one run);
  Google event ids and Graph `transactionId`s are derived from (connection, key), so a retried create never doubles
  (idempotent by external event id; nothing about the events is stored in the CRM). A rotated refresh token is stored
  again. A refused token / permission keeps the connection active with its `failure_class` (the card asks for a
  reconnect). Each calendar API failure and each refused token refresh carries the provider's reason code and HTTP
  status (`provider_reason` `insufficientPermissions` / `invalid_grant`, `provider_status` 403: a letters-and-underscore
  code, never the message, else `unknown`) into the job result and the log line. Every reason of a 403 classifies it
  (quota / rate limit -> `rate_limited`; `accessNotConfigured` / `SERVICE_DISABLED` -> `vendor_rejected`), the first
  is reported; AA's own OAuth client refused (`invalid_client`, `unauthorized_client`) is `vendor_rejected` too, so the
  card asks no reconnect for what only AA can fix. The payload guard holds `outcome`, `provider`, `provider_reason`
  and `provider_status` to their own value shapes (`KEY_RULES`). The job result is ids, codes and counts
  only: connection id, provider, outcome, created / updated / deleted counts and the CRM trip / task ids of those
  events (50 each at most), `left_count`, and on a failure `reason_code` + `provider_reason` + `provider_status`. Disconnect (or a member who is no longer active): every CRM event of the connection is deleted, the
  credential is deleted and the connection goes with it; the grant is never revoked at the provider (the calendar
  shares the mailbox's OAuth client and a Google revoke cancels the whole grant of that account, the member's Gmail
  mailbox included; Graph has no per-token revoke): the member may remove the app's access in their account; an outage retries up to `crm.calendar_push.max_attempts` (3) and the last
  try deletes the token anyway.
- Web: `/travelling` (regions, incidents, "Reach travellers here" with the kit DataTable selection and the reveal
  controls), `/calendar` (month agenda, kind filter, my link, the team's links for an owner), the trip workspace
  banner; BFF lines card AA-961.

## CRM-26 Module 8 ops release (AA-956)

Design v3 M8, F8.3 "Ops release" (Fix B2), F10.3, C12 step 6, S-02 (Fix B3), R33, R44 data; data standards DM-6.8 and
the §7 rows `ops_release` / `supplier_manifest_export` (trip end + 90 days, purge with a receipt). Migration crm-034;
code in `app/ops_release/` (`build.py`, `service.py`, `job.py`, `staff.py`). Implementation notes:
`docs/implementation-notes/AA-956.md`.

- **Release when an AA line is confirmed.** `crm_ops_release_sync` (the only creator, guard CRM45) gives a trip that is
  not Lost / cancelled / trashed and has at least one confirmed AA line one live `crm.ops_release`. The Booking sync
  queues a one-trip nudge on a confirm / release answer and on `line.confirmed` / `line.declined` / `booking.cancelled`,
  so a confirm reaches AA ops within about a minute; the hourly pass catches the rest (Stage 3 filled in, a flight
  added, dates moved).
- **The document** (`build.py`, sealed under the `ops_release` DEK, canonical JSON): per traveller the name, the age
  band on the departure date, dietary / mobility codes (only while the latest `health_data` consent is yes), arrival /
  departure flight (number, airport, local time, IANA zone: R33), the waiver's insurance choice; per trip the dates,
  party size, the agency's name and time zone, the confirmed AA lines (title, tour, Booking departure / booking ids,
  service dates). Never phone, e-mail, emergency contact (X6 default), passport, nationality, date of birth, notes,
  messages, documents, money or the trip title. A changed text is sealed again and `payload_version` moves up.
- **Completeness** (counts only): Stage 3 details on file, waiver signed (when the agency has one), both flights.
  **T-21**: still incomplete within 21 days of departure -> one urgent `ops_release_incomplete` task for the trip owner
  (anchor `ops_handoff`), `t21_alerted_at`, and the log line `crm_ops_release_incomplete_t21` (ids and counts) plus the
  ops check `ops_release_incomplete_t21` that mails AA ops (S263); once per release.
- **Purge date** = `end_date` + 90 days, recomputed every pass (dates moved -> purge moved); at `purge_at` the job
  deletes the document and the manifest records and keeps `deletion_receipt` (counts) and `ops_release_purge` in the
  agency's audit. A held trip is skipped (CRM10). A trip past its window is never released again.
- **Withdraw** (C12 step 6): the trip cancel (`app.stages.cancel`, dry-run effect `ops_release_withdrawn`) and
  `POST /crm/v1/trips/{id}/ops-release/withdraw` (owner / agent, action `trip_cancel`) mark the live release withdrawn
  (AA ops lose it at once) and nudge the job, which purges it now if the trip has not started. No confirmed AA line
  left -> the job withdraws it (`aa_lines_cancelled`; a new confirm releases again). A cancel or the agency's own
  withdrawal is never lifted. Each withdrawal (the cancel, the agency's own, the job's) logs `crm_ops_release_withdrawn`
  (ops check `ops_release_withdrawn`: the notice to AA ops) and stays on the S-02 board for 14 days.
- **Alarm lines after the commit**: the withdrawn and T-21 lines are `service.Notice`s the code queues and the route
  (cancel, withdraw) or the job writes only once its transaction committed (the break-glass pattern), so a rollback
  never alarms and a T-21 alert whose `t21_alerted_at` was not saved is not repeated. `Notice.emit` raises the ops
  check too (`service.OPS_ALERT_CHECKS`).
- **One trip at a time**: the job syncs each trip and purges each release in its own savepoint
  (`service.item_tx`, which also drops that item's queued audit events, except denials, and the DEKs it generated): a
  failing trip is counted `failed` and logged `ops_release_trip_failed` by id, the agency's other work commits, the
  next hourly pass tries it again (a failed one-trip nudge is not retried).
- **Agency side**: `GET /crm/v1/trips/{id}/ops-release` (every role; the Activity lines for owner / agent) feeds the
  trip page panel "AA ground operations" (`web/components/pipeline/OpsReleasePanel.tsx`): status, completeness, views,
  the purge countdown or the receipt, "Withdraw from AA". Never the document. The access log names the `aa_ops` lines.
- **AA ops (S-02)**: `/crm/staff/v1`, `app/routers/staff_ops.py`, group `crm-ops` only (`crm-support` 403), every route a
  GET, each opens `ops_tx()` (`app.actor` = `ops:<staff sub>`, audit actor kind `aa_ops`; agency active or locked, else
  404): `GET /ops-releases?days=` (the board over every agency, no personal data, one `ops_release_list` event per
  agency), `GET /agencies/{tenant}/trips/{trip}/ops-release` (the document; 404 `release_not_found` unless live and the
  trip still has a confirmed AA line now; `view_count` + 1 and one `ops_release_view` event: "AA ops viewed trip X"),
  `GET .../ops-release/manifest?fields=` (CSV text of `name, age_band, dietary, mobility, arrival_flight,
  departure_flight`, default the first four, the watermark on every row, formula-safe cells; one
  `crm.supplier_manifest_export` record and one `ops_manifest_export` event; the file is never stored). **Fix B3**: no
  incident flag here; the board and the release carry `incident_admin_url` = `<BOOKING_ADMIN_URL>/b2b-desk`
  and (AA-1220) `departures_admin_url` = `<BOOKING_ADMIN_URL>/departures` (a departure opens with `?departure=<id>`);
  the board names a trip by `tour_title` (its confirmed AA line, no personal data).
- **Staff web screen (AA-1019)**: `/staff/ops` (board, window 14 / 30 / 60 / 120 days, the Booking incident admin link)
  and `/staff/ops/<agency>/<trip>` (one release: every render is one counted view; the manifest download with column
  picks), section "AA staff console". Not built: paid paging (SMS / WhatsApp) to AA ops.
- Reports: the Module 8 success metric `ops_release_errors` (AA departures in the window that left with an incomplete
  or missing release, a withdrawn one excluded) is live.

## CRM-25 contracts and waivers (AA-955)

Design v3 §6.3 CRM-25 (M12, R34, R13 decline; §5.7 e-sign, O-6, §3.6 retention Fix B16); migration crm-025; code in
`app/esign/` (`merge.py`, `envelope.py`, `seal.py`, `signing.py`, `terms.py`, `events.py`, `service.py`), the portal
signing in `app/portal/public.py`, the terms re-accept in `app/proposals/public.py`, routes in `app/routers/esign.py`
(`/crm/v1`) and `app/routers/client_pages.py` (`/crm/public/v1`); decisions in `docs/implementation-notes/AA-955.md`.

- **Versions** (Settings > Agreements): booking terms, waiver and insurance declination; a text may hold the merge
  fields of `app/esign/merge.py` (agency name, trip title / dates, traveller role, signer name / role, signing date;
  never a traveller F1 field), any other `{{name}}` is 422 `unknown_merge_field`. Hashes pin the version text; the
  rendered text's hash is in the evidence.
- **R34 terms acceptance**: `crm.terms_acceptance` rows at the proposal accept (`proposal`, with the price hash), at a
  re-accept (`reaccept`) and inside each signing envelope (`envelope`); client address + user agent under the vault
  DEK, their SHA-256 in the evidence record. **Re-accept rule** (card E): a trip whose accepted proposal's deposit is
  unpaid while a published booking terms version has no acceptance on the trip: the proposal page shows
  `terms_reaccept` (`POST /crm/public/v1/proposal/terms`, `/p/{token}/terms`), the deposit "Mark paid" and Record
  payment are 409 `terms_reaccept_required`, and the client's deposit pay box reads `terms` (no bank details, no "I have
  paid"; the claim and the card session are 409 `terms_reaccept_required` with nothing written). **Pinned terms**
  (S261): with published booking terms, a builder skeleton starts with them and a draft without terms is pinned to
  them at builder publish / text send (`proposals.service.pin_current_terms`, before the price hash), so the client
  accepts them with the proposal. A version that names terms keeps them; once that version is retired, a builder draft
  is not publishable (blocking check `terms_retired`, or `terms_not_published`; the view's `terms_status`) and the
  builder / Proposal tab show the named version marked with "Use the current terms"; settings take only the published
  version, and a working copy of a version on retired terms starts on the current ones (S262 round 3).
- **One envelope per traveller** (C-08): booking terms + waiver + the insurance declination when the traveller
  declines (the choice is asked whenever a declination version is published); each document's id and SHA-256 as
  shown (409 `document_changed` with the current documents); typed name, consent tick, a fresh signing code.
  **O-6**: an adult signs their own; the adult lead signs as guardian for each minor (under 18 on the start date, from
  the F1 DOB, read only to compare; one `guardian_check` audit event); a minor's own access is 403 `guardian_signs`,
  anyone else 403 `not_guardian`. The rendered envelope + audit page (canonical UTF-8 text) is sealed: `kms:Sign`
  RSASSA-PSS SHA-256 with `KMS_SEAL_KEY_ID` (`alias/crm-<env>/seal`), the HMAC dev stub without it on dev / test /
  local, 503 `esign_not_configured` on stg / prod. The envelope is stored on the `signature_event` row (kind `signed`,
  docs DEK); the agency opens it as a reveal with a reason (`POST /crm/v1/signatures/{id}/envelope`, `verified`).
- **Signed PDF (AA-1012, CRM-25b)**: the envelope downloads as a PAdES-B-B PDF (`app/esign/pades.py`), built at
  download from the sealed text (nothing stored): `renders.signed_agreement` on the AA-1070 writer (Liberation Sans
  embedded: Vietnamese renders), `envelope.txt` + `seal.json` embedded, then pyHanko signs it (`/ETSI.CAdES.detached`,
  SHA-256, no timestamp) with an external signer whose raw signature is `kms:Sign` on the seal key (RSASSA-PSS SHA-256,
  DIGEST: the AA-955 call; **the private key never leaves KMS**). The signing certificate is the public chain
  `api/app/esign/certs/seal-chain-<environment>.crt` (PEM text; `.crt` because `.gitignore` keeps every `*.pem` out; Dev: a self-issued company CA made by
  `api/scripts/esign_seal_certificate.py`, CA key discarded; prod CA at go-live), checked against `kms:GetPublicKey`
  before the first signature (503 `pdf_seal_mismatch`). Agency: `POST /crm/v1/signatures/{id}/pdf` (a reveal with a
  reason, field `envelope_pdf`); traveller: `GET /crm/public/v1/traveller/agreements/{traveler_id}/pdf` (`app/portal/agreements.py`; own
  envelope or one signed as guardian, else 403 `envelope_not_yours`). No KMS seal key or no chain file = 503
  `pdf_seal_not_configured`; a stored seal KMS rejects = 503 `document_integrity`. Decisions:
  `docs/implementation-notes/AA-1012.md`.
- **Card R**: every refused signing code (expired, wrong, missing, attempts used up) is a `signature_event`
  `code_refused` row plus a denied audit event; every signing code sent is `code_sent`.
- **Gate**: unchanged rule (s3 counts the waiver signed per traveller, whoever signed it), so a guardian's signature
  of a minor counts for the minor.
- **Retention (DM-7 claim-period exception)**: `signature_request` (the typed name) leaves with its trip / traveller
  (a guardian's erase takes the minors' signatures they signed); `terms_acceptance` + `signature_event` stay until
  `keep_until`, then the daily lifecycle purge deletes them.
- **Web**: the portal envelope (`components/portal/SignEnvelope.tsx`, the v0 test ids kept), the proposal page's
  re-accept (`components/proposals/TermsReaccept.tsx`), the trip's Signed documents panel
  (`components/proposals/TripAgreementsPanel.tsx`, "Download signed PDF" since AA-1012), BFF lines card AA-955 and
  AA-1012; the portal envelope's "Download PDF" link (`SignEnvelope`, `base` prop).
- **The e-sign v0 limit stays** (the signing code goes out from the agency mailbox, whose Sent copy its owner can
  read); the evidence records `code_delivery` as before.
