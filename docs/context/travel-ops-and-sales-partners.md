# Travel ops and sales partners

> Detail page of [CONTEXT.md](../../CONTEXT.md): the departure roster, vouchers, PDFs, rooming list, passport and visa checks, and sales partners.
> Moved from CONTEXT.md on 15/12/2026 (AA-1353), unchanged except that relative links now start from this
> folder; edit it here and keep CONTEXT.md short.

## Travel ops: departure roster, vouchers, server PDFs, rooming list, passport check, visa tracker (AA-1070)

S275 study items crm-22, crm-20, crm-21, crm-17, crm-15, crm-16 (root `docs/research/2026-11-10-odoo-tour-travel-plugin-
comparison.md`, behaviour only, no plugin code); migrations crm-054 (expand) and crm-055 (contract). Code:
`app/travel_ops/` (`passport`, `rooming`, `vouchers`, `visas`, `departures`), `app/routers/travel_ops.py`, the portal
wrappers in `app/portal/public.py` (routes in `app/routers/client_pages.py`), `app/documents/pdf.py` (the PDF writer),
`renders.py`, `pdf_job.py`; web `components/travelOps/`, `components/portal/PortalTravel.tsx`, `app/(crm)/departures`,
`app/(crm)/settings/travel`; decisions in `docs/implementation-notes/AA-1070.md`. The inclusion lists (crm-35) are
below; the guided "AA cancelled the departure" flow (crm-13) of the same issue is not built here.

- **Passport check** (computed, never stored): `expiry >= trip end + tenant_settings.passport_valid_months` (calendar
  months). Statuses `ok`, `expires_too_soon` (the "passport issue"), `missing`, `no_trip_end`; the API answers the
  status only, never the expiry. Shown on the trip party (`GET /trips/{id}` party `passport`, `GET /trips/{id}/
  passports`), the pipeline (`passport_issues` on booked / pre-departure / travelling cards, filter `?issue=passport`),
  Travelling now and the departure roster. The hourly workflow tick fires the trip event `passport.invalid_for_trip`
  once per entry into Booked (last 3 days); the AA library template `passport_invalid_for_trip` turns it into an urgent
  task. Settings > Travel (`GET/PUT /settings/travel`, owner changes).
- **Rooming list** (`crm.room_assignment`, `GET/PUT /trips/{id}/rooming`, the lead on the portal after the deposit:
  `PUT /crm/public/v1/traveller/rooming`): replaced whole; capacities single 1, double 2, twin 2, triple 3, quad 4,
  family 6; with an accepted proposal's `room_config`, no more rooms of a type than it has; a traveller entry without a
  `bed_pref` key keeps the one on file (the lead's portal save never wipes the agent's). The **ops release document
  is v2**: each traveller's `room` (number and codes only); the AA staff manifest can print a `room` column.
- **Vouchers** (`crm.booking_line_voucher`, `GET/PUT /lines/{id}/voucher`, `GET /trips/{id}/vouchers`): one per
  confirmed line; released to travellers (portal `GET /crm/public/v1/traveller/travel`, printable on its own with the
  `voucher_header`: agency, trip and dates, lead traveller, party size) when the
  trip is booked or later and the line is shown to travellers. An own supplier's contact name is opened for the voucher
  only; an AA line shows its short AA booking reference and departure (Booking's pick-up points are a Booking card).
- **Server PDFs** (`POST /trips/{id}/pdfs` 202 -> job `crm_pdf_render`, event kind, ids only): booking confirmation
  (booked trips), invoice, proposal (the e-mail text of the version), voucher; written by our own PDF writer (A4,
  Unicode via the embedded Liberation Sans, SIL OFL, `app/documents/fonts/`), stored as a sealed `crm.document`
  (uploader `system`, not shown to travellers until the agent shares it). No headless browser in the image. The
  header, footer and PDF author are the agency's display name (`app.documents.pdf_job.agency_brand`, the one place every
  render reads it): the CIS tenant profile has no colour or logo (CIS keeps the brand voice and `brand_name`; a colour
  exists only in the TripPlanner site theme, served to TripPlanner by a database view) and the CRM has no read of it,
  so branding beyond the name is a CIS contract change first (follow-up in `docs/implementation-notes/AA-1070.md`).
- **Visa tracker** (`crm.visa_template` owner-kept guidance, `crm.visa_application` + `crm.visa_checklist_item`):
  suggestions from the trip's destination countries vs each traveller's nationality (opened server-side), one
  application per traveller, country and booked trip, status moves `to_do -> collecting -> submitted -> approved |
  refused`, `not_needed`, `cancelled`; the granted number and validity sealed (`pii:government_id`), masked in lists;
  the traveller ticks their own checklist on the portal; one `visa_deadline_overdue` task per trip from the hourly tick.
  AA gives no visa advice (BYO).
- **Departure roster** (`GET /departures?scope=`, `GET /departures/{ref}/roster`, `POST /departures/{ref}/manifest`):
  one row per AA departure id of the agency's live AA lines, with the feed state (`departure.guaranteed` /
  `departure.cancelled` upsert `crm.aa_departure_state`; an older event changes nothing), trips, pax by type, Stage 3;
  the merged manifest for the agency's tour leader (picked fields from the ops release build + room + passport check,
  watermarked, never stored, one `report_export` audit event). It is a bulk reveal (card R, as the duty reveal): a
  reason from `BULK_REASONS` above 5 travellers or with a dietary / mobility column, the member's hourly reveal limit
  checked first (429 `reveal_rate_limited`), one `reveal` audit event per traveller (the reveal meter counts them).
  Every role; the `/departures/[ref]` page keeps the
  owner / agent group costs below the roster. AA departures are also a calendar layer (`aa_departure`).
- **Included / not included lists** (item crm-35, crm-059; `app/proposals/inclusions.py`, `app/routers/inclusions.py`,
  web `components/proposals/InclusionsPanel.tsx`, `components/settings/InclusionLibraryView.tsx`,
  `app/(crm)/settings/inclusions`): the agency library `crm.inclusion_item` (`GET/POST /inclusion-items`,
  `PATCH/DELETE /inclusion-items/{id}`; every role reads, owner / agent write: `money_fields_edit`; English text, optional
  Vietnamese, order, archive) and a builder version's lines `crm.proposal_inclusion` (`GET /proposals/{id}/inclusions`,
  `PUT /proposals/{id}/inclusions` with `seq`: the new list, whole; every role, drafts only). A pick copies the library
  text; a line already on the draft keeps its copy when the library line is archived or edited; a new pick of an
  archived line is 409 `inclusion_item_archived`. The AA tours' lists come from the CIS tour content in
  `crm.aa_catalog_tour.body` (`inclusions`, `exclusions[].text`), read-only: live on a draft, copied into the version at
  Publish (source `aa_tour`, every AA tour among its options) so the published version is frozen (CRM35); each page
  shows the tours of the chosen options (defaults in the builder and the texts, the client's picks on the client page).
  The lines are covered by the price hash (only when a version has some). One section, three forms: the client page
  (`inclusions`), the e-mail / WhatsApp text and so the proposal PDF ("Included" / "Not included" after the days). A
  working copy copies the agency lines (not the AA copy). Text proposals have no lists.
- **AA cancelled a departure** (item crm-13, crm-060 `crm.aa_cancel_case`, `app/travel_ops/aa_cancel.py`): a
  `departure.cancelled` the feed applies opens one case per live trip of the agency (not lost, cancelled, completed or
  being cancelled) with a live AA line or an AA option of a live builder version on the departure, plus one urgent
  owner task `aa_departure_cancelled` and the workflow trip event `departure.aa_cancelled` (library template
  `aa_departure_cancelled_notice`: an e-mail to the lead traveller from the agency mailbox, installed paused = opt-in;
  AA never messages travellers). Once per trip and departure: a replayed or repeated event opens nothing. The trip is
  flagged "AA cancelled" (pipeline filter `issue=aa_cancelled`, card badge, the trip page's guided card) while the
  case is open, or re-quoted onto a new trip and this trip not cancelled yet. The card offers:
  (a) **re-quote** (`POST /trips/{id}/aa-cancel/{case}/requote` {departure_id, start_date}, every role,
  `proposal_draft`): the same AA tour on another open departure the agent picks (`GET /aa/products/{source_id}`), as a
  NEW builder version prefilled from the trip's latest version with the tour (the accepted one first): the AA options
  move to the new departure, their quote is cleared (Refresh AA prices quotes again), day 1 moves so the tour's day
  falls on the new date; before booking the version is on the same trip (or its working copy); a trip with an accepted
  version cannot take a second one, so the re-quote opens a **new trip** in Proposal (same client, party, owner, the
  dates moved; stage reason `aa_rebook`) with version 1. Nothing goes to the client until the agent sends it.
  Idempotent: a re-quoted case answers what it made.
  (b) **cancel at no charge**: the trip cancel with reason `aa_cancelled` on a flagged trip forces the traveller charge
  to 0 (decision `waived`, reason `aa_departure_cancelled`, never the owner's call, the dialog's charge ignored), so
  each payment is prefilled for a full refund (`proposed` refund requests, §4.6 approval as usual); Booking's reason
  `departure_cancelled` costs the agency no fee. The run closes the case. Audit reasons are codes, never amounts.
  Dev E2E (agent-only, AA-1087 S278): `e2e/tests/aa-cancel.spec.ts` around the AA-Booking E2E write run, driven by
  the AA-Booking fixture seeder's output (`E2ECRMAACANCELFIXTURES`): `E2ECRMAACANCEL=prepare` puts the seeded tour as an
  AA item on the seeded departure in a draft builder version of a new trip; after Booking's E2E staff address cancels
  that departure, `verify` waits for the one active case and the `issue=aa_cancelled` board filter. Skipped in
  `e2e-dev.yml` (no phase set).
- **AA tour discontinued** (AA-1093 part 1, S278 audit gap M29; crm-063 `crm.tour_retired_flag`,
  `app/catalog/retired.py`): no new CIS feed (root plan D9). The hourly `crm_catalog_sync` already stores a CIS 410 as
  `served_state = 'retired'`; the store's state write sees the transition (served or paused -> retired, retired ->
  served; paused alone is ignored, root ADR 0015 decision 5) and queues one `crm_tour_retired_fanout` row in the same
  transaction (payload: the tour's uuid source id, `purpose`, `changed_at` in epoch microseconds; a source id that is
  not a uuid cannot ride an ids-only payload and is counted `fanout_unkeyed`). Per agency: one flag per item of a live
  trip (an AA option in a draft / published / sent builder version, a held / quoted / booked AA line; dead lines
  left out), one task `aa_tour_discontinued` per trip with a new flag (root plan D10: the trip owner while an active
  member, else the agency's first active owner; normal priority when only booked lines are hit, else urgent). The CRM
  never changes a booking line, an option or a proposal for it (Booking keeps every hold and booking). Reinstated:
  the flags clear, a trip left without an open flag and with the open task gets an internal note in the agency's
  language; the agent closes the task. The trip page card (`aa_tour_retired` of `GET /trips/{id}`), the card badge
  and the pipeline filter `issue=aa_tour_retired` read the open flags; the builder option badge reads the live
  `no_longer_offered`.
- **The AA tour a trip came from** (AA-1089, S275 study rank 48; `app/catalog/trip_source.py`): `GET /trips/{id}`
  carries `aa_source` (null when the trip names no AA tour), computed on each read, nothing stored (no migration):
  the "Book now" attempt that made the trip (`crm.public_booking_attempt` `created`: its tour, its departure, the
  start of the proposal it sent; `origin` `web_booking`), else the AA booking line still standing with the earliest
  service date (not cancelled, not refused by Booking: the `app.catalog.retired` rule; `origin` `aa_line`). The title
  is the catalogue cache's (`crm.aa_catalog_tour`; null when not cached), `page_url` the public tour page on the
  client host (`<first INTAKE_PAGE_ORIGINS entry>/trip/<catalogue key>`, only while the tour is served and the key
  is a uuid; CIS answers a catalogue key with a 301 to the tour's current version since AA-1089). The web shows it
  under the trip title (`components/pipeline/TripSourceLine.tsx`: "AA tour", the title, "Departs <date>", "Booked
  online", "Tour page" in a new tab).

## Sales partners and their commission (AA-1071)

S275 study items crm-28 and crm-29 (root `docs/research/2026-11-10-odoo-tour-travel-plugin-comparison.md`, behaviour
only); migration crm-056 (contract). Code: `app/partners/` (`service`, `public`), `app/routers/partners.py`,
`app/routers/partner_pages.py`, `app.tenancy.partner_link_tx`; web `app/(crm)/partners`, `components/partners/`,
`app/c/r/[token]`, `app/c/a`; decisions in `docs/implementation-notes/AA-1071.md`.

- **Partners** (`crm.sales_partner`): sub-agent, referrer, freelancer or online agency; name and contact under the
  vault DEK; commission terms (percent / fixed per traveller / net rate, rate, basis revenue or margin, payout days).
  The owner manages them (`sales_partner_manage`, DB guard CRM54); every member lists the names (the trip picker);
  owner and agent see the terms and the open totals. A partner a trip or a mail names is deactivated, not deleted.
- **The trip's partner** (`PUT /trips/{id}/sales-partner`, every member; the intake link sets it on a new trip with
  lead source `sales_partner`). A booked trip (booked, pre_departure, travelling, completed) with a partner accrues
  one `crm.partner_commission` through the database trigger, whatever path booked it; leaving the booked stages,
  the trash or another partner cancels an accrued row; approved and paid rows stay. The trip cancel cancels the open
  ones unless the member keeps them (`keep_partner_commission`). The commission is a cost in `crm.v_trip_pnl`
  (`partner_commission_base`) and the profit cube's `sales_partner` dimension.
- **Commissions** (`GET /partner-commissions`, owner / agent, with the trip title since AA-1334; `POST .../approve|unapprove|pay|cancel`, owner only:
  `partner_commission_approve`); approve recalculates first; `POST /trips/{id}/partner-commission/sync` refreshes an
  accrued row; `GET /sales-partners/{id}/statement` is the partner's CSV (trip reference, never a name).
- **Partner links** (`POST /sales-partners/{id}/links`, owner): the intake link `/c/r/<token>` (an agency inquiry
  form stamped with the partner) and the partner page `/c/a/<token>` (signed link + e-mail code from the agency's
  mailbox through the dispatcher: `conversation.sales_partner_id`, `dispatch_queue.sales_partner_id`, codes on
  `crm.sales_partner_otp`, purged after 24 h by `crm_stage_rules`). Route class row above.
