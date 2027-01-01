# Data lifecycle and the PII scrubber

> Detail page of [CONTEXT.md](../../CONTEXT.md): trash, legal holds, erasure and offboarding, and the F3 PII scrubber.
> Moved from CONTEXT.md on 15/12/2026 (AA-1353), unchanged except that relative links now start from this
> folder; edit it here and keep CONTEXT.md short.

## Data lifecycle (AA-942, CRM-14)

Design v3 §3.5 "Trash, delete block, archive" (R21, R23, Fix B7), §3.6 retention, §4.10 erasure (Fix B16), V1.

- **Rules** (`app/lifecycle/rules.py`): one row per data class (window, mechanism, enforcing job or card), returned by
  `GET /crm/v1/lifecycle` and worded on Settings > Data and privacy > Rules (`web/app/(crm)/settings/data/rules`, EN default, VI).
  Codes only from the API; a unit test checks the web has words for every rule and mechanism.
- **The pages** (AA-1336): Settings > Data and privacy (`/settings/data`) is a hub: a card per page under it (`requests`,
  `trash`, `exports`, `rules`) with its number or state, then the agency's two windows, AA support access, leaving AA
  Partner and the public pages (the e-mails link to the hub). The card numbers come from one pure file, `web/lib/dataHub.ts`,
  out of the same answers the pages read; a failed read is an error on its card, never 0. Requests and exports are the
  owner's: another role gets the kit lock note and no API call is made. Agents use the trash page (their own items).
- **One deletion path**: `crm.erase_subject(scope, subject, profile_token, dry_run)` (crm-010) is the only hard delete
  of agency data (scopes trip, traveler, task, note, document, relation, tenant), reached as `crm_eraser` through
  `app/lifecycle/erase.py`. It refuses under a legal hold (CRM10 -> 409 `legal_hold`), a blocked trip (CRM11 ->
  `delete_blocked`), a client on a live trip (CRM12), a tenant not `offboarding` (CRM14), a profile token that is not
  the traveller's (CRM15), and after a tenant erase any row left in a tenant table outside the keep list (CRM16): a new
  tenant table must be named in the function in the migration that creates it (integration test). The append-only
  consent, stage history and LLM-call tables open to DELETE only inside it (crm_owner + `app.erasing`); the audit never.
  Document objects are deleted from the bucket after the rows, before the commit.
- **Trash** (`app/lifecycle/trash.py`, `DELETE /crm/v1/{trips,travelers,tasks,notes,documents,conversations}/{id}`, `GET /trash`,
  `POST /trash/{kind}/{id}/restore`): window = `tenant_settings.trash_days` (default 30, an owner picks 7 to 30: AA-1268 crm-104); restore inside the window by
  the owner or whoever deleted it. Who deletes: trip owner / agent (own or unassigned trip); client owner only (R8);
  task, document owner / agent; note owner or author. Nothing whose erase the hold rule refuses is moved to the trash
  (409 `legal_hold`, `crm.legal_hold_blocks`, every kind): its purge could never run.
  An unmatched conversation (AA-1336, owner / agent): e-mail only and linked to nothing, else 409 `conversation_linked`
  / `channel_not_supported` (the STOP of an SMS / WhatsApp sender lives only on that row); the purge deletes its
  messages with it, and the trash list shows the channel, never the sender or the subject.
  `GET /trash` answers 200 items from `offset`, with `total`: what a person deleted first, then what the daily run moved
  (`deleted_by` `job:…`), so a sweep never hides an own deletion; the page links to the rest (`?trash_from=`).
  Settings > Data and privacy > Trash pages the trash (kit DataTable) and words each removal date by `deletion_dry_run`
  ("Would have been removed on …" while deletion is a dry run, `web/lib/lifecycle.ts` `trashPurgeLine`); the exports,
  the data requests (first rows, then "Show all n", `web/lib/fold.ts`) and Settings > Agreements (the New version
  form first, retired versions folded) stay short (AA-1129 S285, S283 audit rows 13 and 14).
- **Old unmatched mail** (AA-1336): the daily run moves an e-mail conversation linked to nothing to the trash after
  `crm.retention.unmatched_message_days` (platform setting, 30 to 90, default 90, maker-checker) without new mail or a
  change, unless a legal hold reaches it; `deleted_by` is the job, so the owner restores it, and a restore starts a new
  period. Never a direct erase, never SMS / WhatsApp. It is no deletion, so it is no `due_*` candidate of the growth
  stop (`unmatched_trashed`, and the whole backlog as `unmatched_waiting`); one run moves at most half of
  `crm.retention.lifecycle_growth_floor` per agency (`job.sweep_cap`), so the batch that comes due after the trash
  window passes the growth stop. Skipped for the pilot agency. `GET /lifecycle` says so (`unmatched_sweep`), and the
  inbox names the days only when it is true and deletion is not a dry run (`web/lib/lifecycle.ts` `unmatchedKeptDays`).
- **Delete block**: `crm.trip_commitment` is the ledger the money, signature, commission and AA-line cards write
  (CRM-16/19/23/25/27): `has_money` (paid / claimed invoice, succeeded or refunded payment), `has_signature`,
  `has_commission` (claimed / received), `has_aa_line` (held / confirmed) -> 409 with the first code, every blocker and
  `alternative = cancel_trip`. Released, expired, cancelled and declined AA lines do not block.
- **Accounting records never leave through the trash** (AA-1398, crm-100; Accounting Law 88/2015 Art. 13(4), 41(5),
  Decree 174/2016: vouchers kept 5 or 10 years from the end of the fiscal year): `crm.trip_delete_blockers` also asks
  `crm.accounting_delete_blockers` (SECURITY DEFINER: the margin policies would hide bills from an assistant), so a
  trip with any invoice that has a number (not a draft, nor a draft voided before issue), any payment row, an executed refund, a cancellation charge
  with an amount (`has_money`), a live partner commission (`has_commission`) or a supplier bill line on its lines
  (`has_supplier_bill`) is blocked; a booking line with a supplier bill line or a claimed / received commission
  (`alternative = cancel_line`) and an agency supplier with a supplier bill (`alternative = keep`) are refused at the
  trash too (`app/lifecycle/trash.py`); every such 409 carries `accounting` (true when a blocker is an accounting
  record) and then `accounting_retention_years`. The trip view answers `delete_blockers` and
  `accounting_retention_years`, so the web shows the reason (and Cancel trip) instead of Delete. The period is the CRM
  setting `crm.retention.accounting_years` (crm-100: default and floor 10, maker-checker; `app.lifecycle.window
  .accounting_years`), never a literal: every EN / VI sentence takes `{years}`. A document that backs an accounting
  record (`crm.document_is_accounting_voucher`: an invoice PDF on a trip with a numbered invoice, a supplier
  confirmation on a billed line) is refused by both delete paths (409 `accounting_voucher`, `app/lifecycle/vouchers.py`).
  The daily purge asks the same functions before each trip / line / supplier / document erase; an item that carries a
  record can only be in the trash from before crm-100 / crm-101, so the run moves it back out of the trash (a
  `restore` event, reason `accounting_record`; counted `trash_restored_accounting_record`, DRY RUN only counts) instead
  of leaving it in a trash it could neither leave nor be restored from. The database refuses the rest
  (CRM11 for a trip; `crm.guard_accounting_erase` CRM58 `accounting_record` on the nine money tables for every delete,
  a direct one or a cascade from a trip / sales partner / line, but the agency erase at offboarding; TRUNCATE refused).
- **A client of a closed trip that keeps a record** (AA-1398, crm-101): the client is erased on time and the trip stays
  without them (`crm.client_erase_blocking_trips` refuses only an open trip or a closed trip with nothing to keep; the
  client's trash pre-check asks it too). The erase also removes the trip content that names the client: on a trip they
  travelled alone, every trip-level note, document but the accounting vouchers (S3 objects with them:
  `crm.client_erase_document_ids`, which `app/lifecycle/erase.py` collects the keys of), conversation and supplier
  thread, the ops release, voucher details, AI drafts, proposal bodies (`crm.proposal.body_enc` NULL: readers show an
  empty body through `app/proposals/body.py`), and the title (a code title); on a shared trip, only the party documents,
  the ops release, AI drafts and voucher details (every other trip-level kind stays with the other travellers: the
  receipt lists them, `shared_content_kept`). Kept: the money rows with their memos and notes, the vouchers, the
  signed evidence, and the invoice's bill-to name as issued (`crm.invoice.bill_to_name_enc`, sealed at issue with a
  vault, else by every live client erase before the lead goes: `app.invoices.bill_to.seal_for_client_erase`, run by
  `app.lifecycle.erase.erase` for scope traveler, so the erasure request and the trash purge both seal, from the lead
  even when that client is in the trash; the invoice page and PDF read it first). The receipt (`app/portability/subject.py`) lists `kept_trips` (codes, shared) and the exceptions
  `closed_trip_kept`, `accounting_records` (crm-100 definition, `accounting` block: codes, vouchers kept, the free
  text kept, the years) and `shared_trip_content`; a kept trip is never counted as signed evidence.
- **Restore re-checks Booking**: an AA line the ledger still shows open goes through `app.state.booking_checker`
  (`app/lifecycle/booking.py`; AA-947 fills it with `app.booking.checker.BookingChecker`: `GET /holds/{id}` per hold);
  none configured = 503 `booking_not_configured`, Booking down = 503 `booking_unavailable`, the trip stays in the trash.
- **Archive** (R23, `POST /travelers/{id}/archive|unarchive`): hidden from lists and search; queueing a message to an
  archived client is refused; a message queued before is **dropped at the dispatcher** (`crm.dispatch_queue`,
  `crm_dispatch`, `app/dispatch/`). A repeat inquiry unarchives the client. Auto-archive after `auto_archive_months`
  without trip activity; the owner then decides on the Settings page.
- **Legal holds** (`crm.legal_hold`, `POST /lifecycle/holds`, `.../release`): agency, trip or client, under ONE hold
  rule (crm-010 header item 4) that every deletion path uses: a trip is held by a hold on it or on a traveller on its
  party (`crm.hold_trip`); a traveller by a hold on them or on a trip whose party they are on (`crm.hold_traveler`,
  one level); the agency hold holds everything; a row is held when its trip or traveller is (`crm.hold_row`; a
  relation: either end; a referrer link: the referred client). An erase that would delete or update any held row
  refuses with CRM10, dry run too, nothing in part (`crm.erase_held`); `crm.legal_hold_blocks(scope, id)` is the same
  test ("the erase would refuse"), so the trash pre-check, the restore, the daily redaction / purge and offboarding
  (any active hold) agree. `crm.erase_subject`, `crm.lifecycle_purge_expired` and the daily run take
  `LOCK TABLE crm.legal_hold IN SHARE MODE` first, so a hold placed meanwhile waits and a hold being placed is seen;
  `erase_subject` then locks its trip / traveller row FOR UPDATE. The database also refuses changing a held row on
  every other path (rule 4h, `crm.guard_held_change` BEFORE DELETE OR UPDATE triggers on trip, traveler,
  trip_traveler, trip_party, note, document, traveler_relation, form_submission, task, dispatch_queue,
  traveler_health): delete, trash or unlink / content change -> CRM10, which `tenant_tx` maps to 409 `legal_hold`
  for any route (remove from a party, delete a document, remove a relation).
  Every hold guard trigger reads the holds of the row's own agency through `crm.hold_row_of(OLD.tenant_id, ...)` /
  `hold_trip_of` / `hold_traveler_of` (crm-058, AA-1085), never through RLS alone: a foreign-key cascade runs as the
  owner without row security, so an RLS-only guard would see every agency's holds there. The guards therefore also
  check cascades (a partner delete onto a held trip's commission, a party row onto a held trip's flight / room /
  visa). Lint: `api/tests/unit/test_aa1085_hold_guard_tenant.py`.
  A hold placed by `platform:*` is released only by `platform:*`; a hold is never deleted nor trashed (its trash
  columns stay NULL), it only moves to released.
- **Erasure** (`POST /travelers/{id}/erasure`, owner): dry run by default; a real run bypasses the trash and leaves an
  `erasure_request` receipt (backup_purge_by = +30 days). AA-967 (`app/portability/subject.py`): the dry run also
  answers what is kept (crm-025 signed evidence, `*_kept`), the exceptions (`signed_agreements_claim_period`,
  `accounting_records`) and the exports it would withdraw. A logged data request (`data_request_id`) is locked and
  checked first: open, kind `erasure`, about this client or none yet (409 `data_request_closed` /
  `data_request_not_erasure` / `data_request_other_client`). A real run withdraws the agency's and the client's
  exports, erases, **verifies** (the same erase as a dry run must answer `subject_not_found`, else 503
  `verify_failed` and nothing is kept), writes the receipt (format 2: counts, kept, exceptions, exports withdrawn,
  backup_purge_by, copies outside AA, verify) with `verified_at`, closes the logged request, and only then deletes the
  bucket objects (the export ZIPs, the client's documents): a refusal on the way deletes no file (`pending=` on
  `exports.withdraw` / `erase.erase`, then `erase.delete_objects`).
- **Offboarding** (`/lifecycle/offboarding`, owner; `app/lifecycle/offboarding.py`): request (dry-run counts, shown as
  the deletion report) -> export job (JSON lines format 2: every table of the catalog as the portability ZIP has them,
  `app/portability/tables.py`, personal fields decrypted, indexes / F2 pointer / secrets left out, sealed with the
  agency `export` DEK, documents bucket `exports/tenants/<tenant>/<request>.jsonl.enc`, 7-day bucket rule) -> download
  (audited) -> typed confirmation (the agency id) -> **cool-off** (AA-967: `OFFBOARDING_COOL_OFF_HOURS`, default 72;
  `erase_not_before` + `confirmed_by`, the erase job queued for that time; the agency works as usual and the owner may
  cancel; 0 = the AA-942 immediate start) -> agency `offboarding` -> erase job: the portability exports withdrawn,
  `erase_subject('tenant')`, a canary sealed under the vault DEK, `KeyProvider.destroy` (crypto-shred;
  other tasks' DEK caches expire within `DEK_CACHE_TTL_SECONDS`, stated on the receipt), the canary must no longer open
  (else 503 `verify_failed`: rolled back, the request `failed`), the receipt's `verify` block + `verified_at`, agency
  `offboarded`, and last the bucket objects (documents, offboarding export, portability exports; a bucket error there
  is retried by the worker, not a refusal). The audit and its export registry / chain stay (AA-940 offboarding path). An erase
  the database refuses (a hold placed after the confirmation, CRM16) deleted nothing: the request is `failed`, the
  agency is `active` again and the owner cancels the request. An erase job that meets DRY RUN (switched on after the
  confirmation) is handled the same way (`failed` / `deletion_dry_run`).
- **Offboarding with accounting records** (AA-1398): while `crm.accounting_delete_blockers('tenant')` finds one, the
  export cannot be waived (409 `accounting_export_required`, request and accept) and the erase waits until the owner
  downloaded an export that holds every accounting record (409 `accounting_export_not_downloaded`, or
  `accounting_export_stale` when `crm.accounting_digest()` differs from `export_accounting_digest`, the digest the
  export job took before it read the tables: no clock, so a record of a transaction older than the export is seen; at
  the confirmation and in the erase job); the receipt's `accounting` block keeps the record kinds, the export's SHA-256, build and download times, the
  notice code `keep_accounting_export` and `years`; `GET /lifecycle` (owner part) and `GET /lifecycle/offboarding`
  answer `accounting_records` (and both `accounting_retention_years`), and the offboarding panel says in writing how
  many years the agency keeps the export. The AA-driven tenant erase after the exit window (decision D2) does not wait
  for a download: it audits `tenant_erasure_accounting` (`accounting_records_exported` / `…_export_stale` /
  `…_not_exported`).
- **DRY RUN**: `LIFECYCLE_DRY_RUN` (default true) makes the daily run count only and every owner erasure / offboarding
  erase answer 409 `deletion_dry_run` with the counts.
- **Portability exports** (AA-967, `/crm/v1/data/exports`, `app/portability/`, web Settings > Data and privacy > Exports "Export
  your data"): owner only (matrix `agency_export` / `client_export` / `data_settings`, plus the service's owner check
  with a committed `denied` event). Request (whole agency or one client) -> `crm_data_export` -> `ready` with the ZIP's
  SHA-256 shown on the page -> `POST .../link` (a random token, only its SHA-256 stored, 5 minutes, single use) ->
  `GET .../download?token=` (both digests checked, `application/zip`, `X-Content-SHA256`; audited `export_download`;
  a used / late / wrong token 403 `link_invalid`) -> expired after 7 days (410 `export_expired`). AA staff never
  download: the route class AGENCY answers every AA token 403 and the L1 console only raises requests (AA-941). A client
  export takes at least what the traveller erase reaches (`tables.CLIENT_WHERE` = its WHERE clauses; a unit test
  compares them with the latest `erase_subject`): the rows that name the client (`traveler_id`), the F2 profile rows
  (by token), both relation ends, guardian signatures, the proposal acceptance (those columns only), call slots of
  their submissions, dispatch attempts, their conversations' messages, plus the kept signed evidence and their trips.
  Documents up to 25 MiB per export (the ZIP is built in memory in the 512 MB API task; the rest is listed
  `skipped_size_cap`).
- **Data-request log** (AA-967, `/crm/v1/data/requests`, `app/portability/requests.py`): the agency logs what its
  clients ask (kind, channel, client, received, due = +30 days by default, up to +92), answers with a client export or
  erasure from the same row, extends, closes with an outcome. Codes and dates only; kept like the receipts.
- **Backups (V1)**: AA-CIS-Infra's snapshot expiry function publishes the oldest backup copy per instance; an alarm
  fires above 30 days (`rds_snapshot_expiry.tf`, AA-942).

## F3 PII scrubber (AA-938, CRM-10)

- **Three passes** (`app/privacy/scrubber.py`, design §4.5), every LLM prompt through `LlmGateway.call(...,
  known=...)`: (1) **known values** of the trip (`app/privacy/known.py`: travellers, companions, the travellers they
  are related to (crm-006 relations, one hop, not on the trip), emergency contacts, opened through the vault, one
  `scrub_known_values` audit event with the traveller ids) -> numbered placeholders
  `<PERSON_1>`, `<EMAIL_1>`, ...; names are matched folded (no diacritics, any case: "Nguyen Van An" = "Nguyễn Văn
  An"), a full name and any run of 2+ of its words always, a given name alone with a capital or after an honorific
  ("chị hoa"), a family name alone only after an honorific (anh, chị, ông, bà, Mr, Mrs, ...), never one word inside a
  known place name ("Bình" in
  "Ninh Bình", `app/privacy/places.py`); a place-like person ("Florence Lyon", "Hà Giang") is still caught because the
  pass matches what the agency stored; (2) **regex** (`app/privacy/patterns.py`): signed links, JWTs, e-mail, dates of
  birth (cue or 2+ years back), Luhn cards, CCCD, passports, phones incl. Vietnamese formats, OTPs; UUIDs never
  touched; digit runs are tried in windows of at most 19 digits, so the cost is linear (passes 1-2 also run in a
  worker thread under the scrub deadline, and the log path uses the same detectors); (3) **Bedrock Guardrails**
  `ApplyGuardrail` in detect mode (`app/privacy/guardrails.py`, acc2 us-west-1, AA-930 §2), `match` never logged.
  Every finding of a mapped kind is replaced: located across whitespace, case, word boundaries and diacritics, the
  placeholders inside a finding kept and every other fragment replaced, overlapping findings merged; a finding that
  cannot be located (or has no value) refuses the scrub. **Typed places** (option C, S249, scrubber `f3-2`): an
  `ADDRESS` finding that is exactly one known destination (`app.privacy.places.is_place`, folded: "Hà Giang", "Hoi
  An", "Huế") is still replaced, as `<PLACE_n>`, so the model knows a place stood there; it is sealed in the same map
  and restored with the rest. A place plus anything else stays `<ADDRESS_n>`; a `NAME` finding stays `<PERSON_n>`
  even when it equals a place; a person named like a destination whom the guardrail labels `ADDRESS` is typed
  `<PLACE_n>` (still masked; the place hint is the accepted cost of option C). **Trip destinations in clear**
  (option B, S250, scrubber `f3-3`): a `NAME` or `ADDRESS` finding that is exactly one of the trip's own destinations
  stays in clear. Scope: the trip's countries (`crm.trip.destinations`, read by `known_values_for_trip` into
  `KnownValues.destinations`) and within them only the explicit list `app.privacy.places.KEEPABLE_PLACES`, matched
  with diacritics ("Hạ Long" yes, "Hà Long" / "Ha Long" no). Never kept: a place that reads as a person's name
  (`app.privacy.names.name_like`: first word a family name or an honorific, or every word a common given name, so
  "Hà Giang", "Mai Châu", "Ninh Bình", "Long An", "Thanh Hóa", "Huế" stay masked; a test holds the list to the rule and
  `is_keepable_place` checks it again), a place right after an honorific or a person word, with any punctuation or
  none between ("chị Sa Pa", "guest Hội An", "Mr.Hội An", "(Mrs) Hội An", "My wife Hội An", "Name: Nha Trang"), a
  place right next to a family name, a middle name, a placeholder or a masked span ("Lê Hội An", "Nguyễn Thị Nha
  Trang", "<PERSON_1> Hội An"), a place plus anything else, and any merged span with a piece that is not keepable. No destinations = `f3-2`
  output byte for byte. The receipt counts kept findings as `PLACE_KEPT` (not in `entities`). Accepted residual risk:
  a person nobody stored whose whole name is exactly a listed non-name-like destination of the trip's countries is
  left visible when the guardrail tags them and no person cue or name part stands next to them. **Local names** (S286, scrubber `f3-4`): the guardrail is not stable on Vietnamese names, so a local, deterministic check (`app/privacy/local_names.py`; the person cues moved to `app.privacy.names.PERSON_CUES`) adds `NAME` findings the guardrail missed: (a) a capitalised run of 2-4 words starting with a common Vietnamese family name written with its marks, not a known place (unless a person cue precedes it); (b) a known place right after a person cue (`PERSON_CUES`, a capitalised title, "room N:", "danh sách khách") and every later item of the same list (",", "+", "&", "and", "và"). A local finding the guardrail already covers is dropped, so the guardrail's kind stands. The scrubber `VERSION` is bumped whenever the same input can scrub
  differently.
- **Fail closed**: any error -> `scrub_failed`, a scrub over its deadline (`SCRUB_DETECTOR_TIMEOUT_MS`, default 3 s,
  passes 1-3 together) -> `scrub_timeout`; no call, `manual_reply_needed`. No guardrail configured = every scrub refused. Text that already
  holds a placeholder-shaped token is neutralised to `[KIND_n]` first.
- **Receipt** (`crm.llm_call.scrub_receipt`): scrubber version, detector, counts per kind and per pass, nothing else
  (crm-009 CHECK closed at every level: keys, version codes, numbers, the keys of `counts` and `passes`).
- **Placeholder map** (`app/privacy/placeholder_store.py`, `crm.placeholder_map`): sealed under the tenant `scrub` DEK
  before the call and checked against the crm-009 size / version bounds, stored against the call after the log in a
  savepoint (a failed store keeps the paid call logged and returns an `error`, `manual_reply_needed`), expires after
  24 h (reads refuse it at once, the hourly `crm_placeholder_purge` deletes it). `restore_placeholders` only in a member's `TenantContext` (a job context is
  403), 410 `placeholder_map_expired` after 24 h, one `placeholder_restore` audit event per restore. Model output is
  kept with placeholders.
- **Logs**: the JSON log renderer and Sentry scrubber (`app/observability/scrub.py`) also run the pass-2 detectors
  (cards, CCCD, phones without `+`, passports, OTPs, signed links; not dates).
- **Corpus gate** (`api/tests/scrub_corpus/`): 254 synthetic EN/VI samples (generator + `--check`; each carries the
  trip's `destinations`), 0 leaks, over-scrub of `keep` strings <= 5 %; a `keep` string back once only the
  `<PLACE_n>` placeholders are restored is a **typed place**, reported apart (`typed_place`, `typed_place_rate`), not an
  over-scrub; findings left in clear as trip destinations are counted as `kept_place`. Offline half (passes 1-2; a
  detector that tags every destination `ADDRESS`, one that tags every destination `NAME`, and a replay of the live
  run's labels) in every PR's Unit Tests; all three passes in the workflow **Scrub corpus** (nightly 20:30 UTC and
  on every push to main that changes `api/app/privacy/**` or the corpus; GitHub environment `scrub-corpus`, OIDC role
  with `bedrock:ApplyGuardrail` only; about $0.72 a month). A red run opens or comments on the issue "Scrub corpus is
  red on main".
