# Proposals, holds, invoices and payments

> Detail page of [CONTEXT.md](../../CONTEXT.md): the proposal model and builder, client accept and hold, AA lines from the hold set, agency invoices, payments, claims and the text proposal.
> Moved from CONTEXT.md on 15/12/2026 (AA-1353), unchanged except that relative links now start from this
> folder; edit it here and keep CONTEXT.md short.

## CRM-21a proposal model + day-list builder (AA-949)

Design v3 §6.3 CRM-21a (M3 agent side, spec rule 5, §11.2 concurrent edits, R33, R38 slot; Fix B10, E1, A5 / D1);
migration crm-019; code in `app/proposals/` (`builder.py`, `rules.py` pure, `aa_options.py` the live quote), routes in
`app/routers/builder.py`; decisions in `docs/implementation-notes/AA-949.md`.

- **A builder version is a `crm.proposal` row with `kind = builder`** (AA-946's text versions are `kind = text`); its
  days (`proposal_day`, day 0 = "Before you go", IANA `tz` per day), option blocks (`option_block`, default option,
  "client may swap" on by default), options (`option`: agency items, or AA items priced by a live Booking quote) and
  rules (`option_rule`, requires / excludes: the Advanced section). Picks (`selection`) exist only on a published or
  sent version (CRM-21b writes them through `builder.record_pick`).
- **Skeleton from Stage 1/2** (`POST /crm/v1/trips/{id}/builder`, every role): one day per date (or nights + 1), day 0,
  a Lodging block per night, the day zone from the destination, the rooms from the party (the agent edits them, Fix
  B10), 30 % deposit; the lodging default follows the lead's Stage 2 accommodation tier until the agent picks a
  default by hand (`option_block.default_pinned`: then no add / edit / delete moves it). Or a working copy of an
  earlier version (`from_proposal_id`). One builder draft per trip.
- **Every write sends the `edit_seq` it read**: another value is 409 `version_conflict` (`reason: edited`). Publish of a
  working copy whose base version got client picks since the copy is 409 `version_conflict` (`reason:
  client_selected`, the picks listed) until the agent sends `acknowledge_selection_seq`; the picks then carry over
  (`carried`). A rule the defaults (or a pick) break is 422 `option_conflict` (card R).
- **Publish vN** (`PROPOSAL_PUBLISH`, owner / agent): checks (a default per block, none sold out, rules hold, something
  to charge, a balance date exactly when a balance is left, AA quotes valid, every AA item priced), the amounts from the defaults (pay-on-arrival items listed, never charged),
  the price hash, status `published` (one per trip, the previous one superseded). The database keeps a published
  version's rows unchanged (CRM35) except an option's availability. Sending it (the C-03 link) is CRM-21b (AA-950):
  `sent_at` is set-once so a published version can still be sent.
- **AA items**: the drawer searches the catalog cache and Booking's product look-up (AA-947 routes), then
  `POST .../blocks/{id}/aa-options` quotes live (`proposal_ref crm-proposal:<id>`, the version, `line_ref` = the
  option) between two transactions; net = b2b price, availability from the quote, sold out cannot be added, Booking
  down = 503 and nothing stored. A hotel room needs its nights (`option.aa_nights`, 422 `invalid_nights`). Without a
  sell in the request the sell stays 0 (never the b2b price: the assistant reads the sell) and Publish waits for an
  owner / agent to price it (`aa_item_unpriced`). "Refresh AA prices" re-quotes with the same nights, the oldest quote
  first, 40 a run; an item left over is reported `refresh_limit` (`refresh.skipped`), an undated one
  `day_has_no_date`. No hold, no AA line, no money row: those come after the client accepts (CRM-21b).
  AA-1332 (S300 UI audit T5 / T6), AA-1243: the drawer's tour field is the kit `TourPicker` (`components/proposals/
  AaTourField.tsx` words an AA tour as its option; `GET /aa/catalog?priced=true`: each tour's country, length and an
  "Agency price" badge from
  Booking's product list, `aa_priced` null when AA cannot be reached), and before "Add AA item" the drawer shows the
  live quote preview (`GET .../blocks/{id}/aa-quote-preview`: the add's plan and quote, no lock, no `seq`, nothing
  stored): agency net, AA's RRP (party and per person), the suggested selling price an add without a sell would store
  and its margin; net, margin and the suggestion for owner / agent only. A tour or part AA cannot price, a tour outside
  the assortment or a full block is worded with its next step, never the generic line.
  AA-1369 (`booking.b2b.v1` 1.16 `QuoteLine.warnings`): when the live quote of an added or refreshed AA item carries a
  `double_dinner` warning (a hotel night on HB / FB / AI and a dinner priced the same day), the answer carries it
  (`aa_warnings` on the add, `refresh.warnings` with each `option_id`) and the page says "Possible double dinner
  (<night> <board>)" once (amber; the price is as quoted, AA checks with its supplier). A warning entry that does not
  read is left out, never a quote failure. Not stored: no CRM column holds it, so the synced AA line (lines panel)
  does not show it yet.
  AA-1086 (S279 rehearsal): a whole tour (`trip_plan`) also copies the tour's days from the catalog cache
  (`aa_catalog_tour.body` `days`: title, place names, zone) into the block's day and the following ones
  (`app/proposals/aa_days.py` `after_add`): only when it is the block's only whole tour, only empty titles / places
  (the zone goes with a copied place), never the Before you go day, never a new day; the agency edits the copied text
  like its own (drawer hint `builder.aa.daysHint`). A second, different whole tour in the block (alternatives) clears
  what was copied, so the portal later shows the client's confirmed pick; removing a tour (or its block) clears its
  copied text, and the one tour left is copied again (`after_delete`, `before_block_delete`).
- **Roles**: every role builds; sell / net / deposit share need `MONEY_FIELDS_EDIT`; net and margin are built only for
  owner / agent (and stripped by the serializer).
- **Web**: `/pipeline/<trip>/proposal/<proposal>` (`components/proposals/BuilderPage.tsx`, the drawer
  `BuilderAaDrawer.tsx`, helpers `lib/builder.ts`), started from the trip's Proposal tab (section "Day-by-day proposal");
  BFF lines card AA-949; EN + VI. Dev E2E: `e2e/tests/proposal-builder.spec.ts`.

## CRM-21b client proposal + accept + hold (AA-950)

Design v3 §6.3 CRM-21b (M3 client side, R4, R19, R26, C31; Fix A3, B9, B11; cards R / E); migration crm-021; code in
`app/proposals/` (`client_page.py` the choice and the client view, `holds.py` the hold set, `events.py` events / bell /
nudge, `public.py` the client page), `app/proposals/service.py` (send of a builder version, re-issue, client
activity), routes in `app/routers/client_pages.py` and `app/routers/proposals.py`; decisions in
`docs/implementation-notes/AA-950.md`.

- **Send** (`PROPOSAL_PUBLISH`): a published builder version -> sent; the version sent before is superseded. When its
  link is live (same lead, 3+ days left) the new version takes over that link (`link_reused`, no path returned) and the
  client's page shows one bundled notice of what changed; otherwise a new link, its path returned once.
  **Re-issue link** revokes the link (every device loses it) and moves every version on it to the new one.
- **Link cookie (Fix B11)**: `/c/p/<token>` (web route handler) sets `__Secure-aa_proposal_link` and redirects to `/c/p`; the
  page calls `/crm/public/v1/proposal` with same-origin credentials. The token stays valid until it expires: a second
  device that opens the link gets in (card E). `/p/{token}` GET / accept stay for old links.
- **C-03**: one option per block (the pick, else the default; a sold-out pick falls back), the sell difference per
  option (D1; nothing for `total_only`), confirmation classes (R26), rule clashes greyed with the reason, "Choose
  later" = the default marked for later, agency items only (Fix B9). Never a net, margin or per-line price.
- **Hold set (Fix A3)**: one Booking hold per version covering the chosen AA options (one multi-line quote, then
  `POST /holds`, `Idempotency-Key crm-proposal:<id>:v<N>:a<attempt>`: a fresh key per new request, since Booking
  refuses a used key with another quote), reused while it covers the choice and is live; every later hold is a
  re-check: at most 3 a UTC day per version, the 4th refused before Booking (429 `recheck_limit`, "Ask your agent");
  a re-hold rings the trip owner's bell. The old hold is released only after a clean quote; when it was released and
  no new hold came, the row's hold columns are cleared (never a hold Booking no longer has); when the release itself got
  no answer the hold moves to `hold_release_id` (not shown, not accepted) and the next request releases it again
  first (a no-op when done), so Booking never keeps a second set for the version. A hold stored on the row (a replay too)
  clears `hold_release_id`: Booking made it only once no other set of the version was active. Booking's quote leaves the
  version's own live hold out of its seat count (AA-Booking, AA-950), so seats this client holds never read as sold
  out to them. The request in flight
  (`hold_pending_*`, written before `POST /holds`) is replayed with the same key and quote when its answer was lost,
  which recovers the hold Booking made (before any reuse of the row's hold: that request may have released it); a
  replay that stores no hold (refused, gone, no answer) moves the row's hold to `hold_release_id` for the same reason,
  so it is never answered "held" or sealed by accept; another screen meanwhile gets 409 `hold_in_progress`. A chosen option Booking
  answers sold out -> marked sold out, the pick dropped, 409 `option_sold_out` with the fresh page (card E); a choice
  that then breaks an agency rule is neither held nor accepted (409 `option_conflict`). Booking down -> 503, one bell
  an hour.
- **Withdraw releases the hold** (AA-1383, the B2B pipeline rehearsal of 06/12/2026): `POST /proposals/{id}/withdraw`
  moves the version's hold to `hold_release_id` in the same update, then, after the commit (no connection held while
  Booking answers), `DELETE /holds/{id}` at Booking and `hold_release_id` cleared once Booking no longer holds it
  (released, or already gone / expired / confirmed). Booking then withdraws the supplier requests only that hold needed
  (no more reminders to the DMC). No answer or no Booking client: the hold stays parked and runs out at Booking, whose
  expiry ends the requests the same way; the Booking sync releases such a parked hold again on its next proposal
  check. **A trip marked Lost (or cancelled) releases its sent version's hold too**: past the stage Undo window
  (`aa_lines.RELEASE_DELAY_S`) the Booking sync (`BookingSync.version_holds`, nudged by `close_trip` after the window,
  else the proposal check backstop) parks and releases it the same way; an Undo inside the window leaves the trip open
  and the hold kept.
- **Accept**: price hash, terms, rooms confirmed (Fix B10), `selection_hash` (409 `choice_changed`), the agency's rules
  (409 `option_conflict`), no hold request of the version in flight (409 `hold_in_progress`: another screen may be
  releasing the hold this page shows; `hold_required` when that request lost its answer), a live hold over
  the AA choice (409 `hold_required` / `hold_expired` + `requote`, card R); the schedule follows the accepted picks; the
  `collect_deposit` task is due at the hold expiry (C31). AA lines from the accepted hold set: CRM-23 (AA-952) below.
- **Agent side**: the lifecycle list carries viewed / hold / accepted total; `GET /proposals/{id}/client-activity`
  (R19 choices, events); `GET /bell`, `POST /bell/seen` (the caller's unseen `crm.metric_event` items, bundled per
  proposal and event). R4 nudge: the hourly `crm_stage_date_rule` gives the owner one `proposal_follow_up` task and a
  bell item 2 days after the first view without a pick.
- **Web**: `app/c/p/[token]/route.ts` (exchange), `app/c/p/page.tsx`, `components/proposals/ClientBuilderProposal.tsx`
  (phone first, 390 px), `components/proposals/BuilderClientRow.tsx` (Send / Re-issue / viewed / choices),
  `components/BellMenu.tsx` (top bar), `lib/clientProposal.ts`, `lib/bell.ts`; BFF lines card AA-950; EN + VI. Dev E2E:
  `e2e/tests/client-proposal.spec.ts`.

## CRM-23 AA lines from the accepted hold set + confirm after the deposit (AA-952, C-M3 "confirmed")

`app/booking/proposal_lines.py`, run by `crm_booking_sync` (`app/booking/sync.py`, `BookingSync.proposal_sets`, before
the request queue; accept and a paid deposit nudge it). No migration.

- **Lines**: an accepted builder version with `accepted_hold_id` and no AA line of its options gets one AA line per held
  option, written by the job (the client link never writes an AA line: crm-014 CRM24). **The line id is the option
  id** = Booking's `line_ref`, so the confirm answer and the feed events name the line without a mapping. Booking's
  `GET /holds/{id}` (`booking.b2b.v1` **1.2**: the held quote's `price_hash`, `currency`, `fx`, each line's
  `b2b_price`) gives the net (cost, the quote's FX lock, `crm.booking_line_aa_money`); the sell is the option's (the
  agency's price). `bk_hold_id` = the accepted hold, `aa_price_hash` = its quote's hash, `aa_quote_version` = the
  version. Booking says expired / released -> lines `expired` + urgent task `aa_hold_expired` (re-quote); unknown hold
  -> lines `failed` (`hold_not_found`) + task `aa_lines_failed`; a 1.1 answer -> nothing written, retried next run.
- **Confirm**: once the accepted proposal's deposit row is `paid` and the trip is booked / pre-departure / travelling,
  one `confirm` request (`crm.aa_request`) on the set's first line, only while the hold is live and no confirm of the
  set was ever queued; sent with `Idempotency-Key crm-confirm:<request id>` (stable on retries; Booking also answers a
  confirmed hold with its booking). A confirm, its refusal and a release act on the whole hold, so `apply` writes them
  on every line sharing the hold in the trip (`SET_LINES_SQL`). A refused confirm -> lines `failed` (or `expired` /
  `sold_out` / `not_served`) with Booking's code + urgent task `aa_confirm_failed`; not re-sent by itself; the trip
  stage never moves back. Money stays behind the margin serializer: the assistant sees the lines, never cost or sell.

## CRM-23 agency invoices (AA-952 slice 2)

Design v3 group F (M7, R27), A-10 Receivables, the trip's Invoices card; migration crm-024; code in `app/invoices/`
(`service.py`, `render.py`), routes in `app/routers/invoices.py` (`/crm/v1`); decisions in
`docs/implementation-notes/AA-952.md` (slices 2 and 3).

- **From a schedule row** (owner / agent `PAYMENT_MARK_RECEIVED`): a due deposit / balance row of the accepted proposal
  -> a draft with one charge line of the row's amount and currency (always tax-inclusive: it bills what the client
  accepted) and "included" lines = the titles of the trip's live agency and AA booking lines, no price (design §2.9
  rule 3). One live invoice per row (409 `invoice_exists`; a void one frees it).
- **Typed** (`adjustment`, or `service_fee` when Settings > Invoices and payment schedule turned service fees on, 409
  `service_fee_disabled`): charge lines quantity x unit amount, the agency's tax setting (inclusive or on top).
- **Draft -> issue -> void**: a draft is edited (memo, due date, tax; a typed one's lines); issue takes the agency's next
  number (`<prefix>-<6+ digits>`, `crm.invoice_sequence` +1 under the row lock: gapless), today in the agency timezone,
  a due date never before it (default + `invoice_due_days`); the database checks the lines against the totals (CRM39)
  and seals the invoice (CRM31; 409 `invoice_not_draft`). Void a draft or an unpaid invoice with a reason (409
  `invoice_has_payments` / `invoice_not_voidable`). The trip's `crm.trip_commitment` row (kind invoice) follows the
  status (a paid one blocks the trip delete).
- **Document** (`GET /invoices/{id}/document`, every role): JSON `{html, filename}`; the HTML escapes every value and
  carries a CSP `<meta>` (inline styles only: no script, no remote load). The agency's display name heads it; the
  bill-to is the trip lead's display name, read through the vault at render time (no name is copied into an invoice).
  The web opens it in a new tab (print / save as PDF).
- **Receivables** (`GET /invoices`, every role): issued and unpaid by default, by due date, overdue flagged; status
  filter. Settings: `GET / PUT /settings/invoices` (owner `PAYMENT_SETTINGS`): prefix, tax label / rate / inclusive,
  due days, service fees.
- **Aging** (AA-1334): the same answer carries `aging` (not due, then the overdue buckets of the platform setting
  `crm.payments.aging_bucket_days`, crm-110: count and what is still owed per currency, never two currencies added) and
  `counts` (invoices per status), both over every invoice; `?bucket=<key>` lists one bucket (`app/invoices/aging.py`).
  The list itself stops at 200 rows and says so (`truncated`). `GET /refund-requests` names the trip lead
  (`client_name`, audited as a list view), so a refund decision names the client.
- **Web**: the trip's Invoices card (`components/invoices/InvoicesPanel.tsx`), A-10 `/payments`
  (`app/(crm)/payments/page.tsx`), Settings > Invoices and payment schedule "Invoices" (`components/invoices/InvoiceSettingsForm.tsx`);
  helpers and refusal wording in `lib/invoices.ts`; BFF lines card AA-952 in `lib/bff.ts`. New forms use the kit form
  controls (`Field`, `Input`, `Select`, `Textarea`, `Checkbox`, now in the `app/_kit` barrel).

## CRM-23 payments, refunds and payment methods (AA-952 slice 3)

Design v3 group F (M7), §4.6 (refund approval), §6.3 (BYO providers), A-10; migration crm-024; code in `app/payments/`
(`service.py`, `providers.py`), routes in `app/routers/payments.py` (`/crm/v1`); decisions in
`docs/implementation-notes/AA-952.md`.

- **The agency is always the merchant.** Money moves between the client and the agency's own account (its bank, cash
  desk, own card terminal, later its own provider account). No Adventure Asia account holds, receives or refunds
  client money; the CRM records what moved.
- **Record a payment** (`POST /invoices/{id}/payments`, owner / agent `PAYMENT_MARK_RECEIVED`) on an issued invoice:
  amount (partial payments; 422 `amount_above_balance`), method, the day (today or earlier), the agency's own
  reference (never card or bank numbers). One append-only `crm.payment` row (provider `manual`, `invoice_id`, the
  invoice's schedule row), its `trip_commitment` (payment succeeded). The payments reaching the total make the
  invoice paid (commitment invoice paid) and a deposit / balance invoice settles its schedule row through
  `app.proposals.service.settle_schedule` (the CRM-18 effects: Proposal -> Booked, portal invites, the Booking
  confirm). One row is settled through one path: the schedule's own "Mark paid" and the row's void are refused while
  an issued invoice bills the row (409 `invoice_issued_for_row`; a draft invoice is voided with the row), and a
  schedule invoice takes no payment once its row is not due (409 `schedule_not_due`). An invoice whose payments were
  all refunded can be voided (409 `invoice_has_payments` while it holds money net of refunds, `refund_pending` while
  a request is open), which frees the row for a new invoice. Every invoice view carries `payments`, `refund_requests`, `paid_amount`,
  `refunded_amount`, `balance_amount` (total - payments; a refund never reopens an invoice).
- **Refunds** only from an approved `crm.refund_request`: proposed (owner / agent, never more than is left to ask back
  on the payment: 422 `amount_above_refundable`) -> approved / rejected (`REFUND_APPROVE`: the owner any amount, an
  agent up to `tenant_settings.refund_owner_threshold_base` on the invoice's approved refunds plus this one, converted
  to the base currency with the ledger's FX resolution (a split refund still reaches the owner; a rejection is judged
  on the request alone); no rate = only the owner; 403 `above_threshold`; an agent never approves a request they
  made, 403 `refund_self_approval`) -> executed (`PAYMENT_MARK_RECEIVED`): the
  payment's provider refunds (manual: the member records the money returned) and a refund entry (`entry_kind`
  refund, `refund_of`) joins `crm.payment`; a fully refunded payment's commitment reads `refunded` (still
  `has_money`). Every money step of an invoice runs under its row lock.
- **Payment methods** (`/settings/payment-methods`, owner `PAYMENT_SETTINGS`): the manual method's name and pay-by
  instructions (printed on the agency's unpaid invoices), disconnect. `app/payments/providers.py` is the BYO
  abstraction (`PaymentProvider`: `refund`, `takes_cards`, `needs_external_account`, `currency`); `manual` and (AA-1072)
  `vn_gateway` have code, `stripe` (Connect Standard on the agency's own account, paused: root ADR 0019 b14) answers
  409 `provider_not_available`.
- **Web**: `components/invoices/InvoiceMoney.tsx` (record payment, payments, request refund) and `RefundActions.tsx`
  (approve / reject / mark refunded) on the trip's Invoices card; `RefundsPanel.tsx` on A-10 `/payments`;
  `PaymentMethodsForm.tsx` on Settings > How clients pay; BFF lines card AA-952 in `lib/bff.ts`.
- **Money pages as worklists** (AA-1334): `/payments` opens with "Needs a decision" (`RefundsPanel.tsx`), then the
  receivables in aging tabs (`?bucket=<key>`, the days from the API's `aging`) with what each still owes per currency.
  Every money decision on these pages and on the trip (approve / reject / mark refunded, record payment, void, not
  received, supplier bill paid / void, commission received / written off, partner paid) goes through the kit confirm
  (`components/useConfirm.tsx`), names the amount, the currency and the client, supplier or partner, and shows a refusal
  beside its button.

## CRM-23 claim, hold extension, re-hold and reminders (AA-952 slice 4)

Design v3 §3.5 "Deposit link (C31, Fix A3, Fix A8)", F6 step 5, WF-9, U8; card CRM-23 R / E; migration crm-028; code in
`app/payments/claims.py` (pay window, claim, extension), `app/booking/rehold.py` (the re-hold, run by the Booking sync),
`app/payments/reminders.py` (run by the hourly date rule); decisions in `docs/implementation-notes/AA-952.md`.

- **The pay link is the client's proposal link.** An accepted page (`GET /crm/public/v1/proposal`) lists the issued
  deposit / balance invoices of that version under `payments`: number, total, what is left, due date, the **pay window**
  and, only while it is open, the agency's own manual pay-by details. The window is derived, never stored: a deposit
  invoice of an accepted builder version with an AA hold is payable until `crm.proposal.hold_expires_at`; past it the
  state is `expired` (no details, no claim, no card session). While the client still has newer booking terms to
  re-accept, a deposit's open window reads `terms` instead (same: no details, no claim, no card session; R34). Other
  invoices have no window. The agency's trip invoice list and receivables carry the agency `timezone`: the claim
  note's deadline is printed in it with a zone label. The invoice status
  `expired` stays unused (crm-024 has no expired -> paid transition for the money that still arrives).
- **"I have paid"** (`POST /crm/public/v1/proposal/invoices/{id}/claim`, the link cookie): open -> `payment_claimed`
  (`claimed_at`), the trip owner's urgent task `verify_transfer` (due at the hold's expiry, else in 2 days), bell
  `invoice.payment_claimed`; then, outside any transaction, **one** `POST /holds/{id}/extend` (reason payment_claimed,
  Idempotency-Key `crm-invoice:<id>:extend`; Booking adds its length, 72 h, once per hold) and, in a second
  transaction, `hold_extended_at` + the proposal's hold expiry + the task's due time (or Booking's code in
  `hold_extend_code`; `booking_unavailable` is retried by the Booking sync). 410 `pay_link_expired` past the window; 409
  `terms_reaccept_required` before any write while newer terms wait (no task, no bell, no extension used). A
  second press answers the same. The agent: record the payment, or "Not received" (`POST /invoices/{id}/reject-claim`:
  back to open, task skipped; a claimed invoice is not voided: 409 `invoice_claimed`).
- **Card button** (`POST /crm/public/v1/proposal/invoices/{id}/card`): the window is checked before any provider: 410
  `pay_link_expired` past it (never a payment session), else 409 `card_not_offered` without an online account of the
  agency's own / `provider_not_available` (Stripe, paused); AA-1072: with the agency's VNPay account, a hosted payment
  (section "Book now and online payment" below).
- **Money after the hold ran out** (also after the extension): `record_payment` that completes such a deposit sets
  `rehold_requested_at` and settles nothing (`rehold_pending: true`). The Booking sync (`invoice_holds`, after the
  accepted sets) reads Booking's hold (still active: `hold_live`), else quotes the same AA lines and holds them again
  (`crm-invoice:<id>:rehold`, the quote written down first so a lost answer replays) only when none is sold out and the
  new net total is not above the expired hold's. Held: the proposal's hold columns and the AA lines move to the new
  hold (cost from its prices), the invoice is paid, its row settled (Booked, portal, confirm; the confirm query takes
  the proposal's current hold too), bell `invoice.reheld`. Not held (`sold_out`, `price_higher`, `price_changed`,
  `not_found`, ...): `paid_unfulfillable`, one refund request per payment for what is left to ask back (proposed by
  `job:crm_booking_sync`, decided under the §4.6 matrix), urgent task `payment_unfulfillable`, bell
  `invoice.unfulfillable`; the row stays due, the trip does not move. Booking's `rehold_limit` waits for the next UTC
  day (26 h at most). A late `hold.expired` of a hold the lines left no longer marks them expired.
- **Overdue reminders** (agent first, U8): the hourly `crm_stage_date_rule` gives the trip owner a bell
  `invoice.overdue` and one open task `invoice_overdue` for an issued, open invoice with money due past its due date:
  the day after, then every 3 days, at most 5 (`last_reminded_at`, `reminder_count`). Claimed and re-holding invoices
  are not reminded; the CRM never writes to the client by itself. The task is closed (`done`) once the trip has no
  invoice left to chase: at once when an invoice is paid in full (also sent to the re-hold, and the re-hold's
  answer) or voided (`reminders.settled`), and by the date rule's sweep for any other way (`reminders.close_settled`).
  A claimed invoice keeps it open ("Not received" resumes the chase).
- **Web**: `components/proposals/ClientPayBox.tsx` (accepted text and day-by-day pages), the claim note and "Not
  received" on the trip's Invoices card, the note on A-10 `/payments`; BFF line `invoices/{id}/reject-claim`.

## CRM-22 text proposal + Before you go (AA-951)

Design v3 §6.3 CRM-22 (M4, R38, R9; F4 / WF-5 A-05; Q1 2.3); migration crm-022; code in `app/proposals/`
(`text_render.py` the pure renderers, `text_proposal.py` preview and send, `prep_packs.py` the day 0), `app/mail/templates.py`
(the library), `app/catalog/content.py` (the CIS content sync), routes in `app/routers/proposal_text.py`; decisions in
`docs/implementation-notes/AA-951.md`.

- **Text proposal** (`GET /proposals/{id}/text?format=email|whatsapp&locale=en|vi&template_id=`, every role): one version
  rendered from one snapshot (defaults, sell amounts, D1 deltas, rooms, days with zone offsets, the day 0, the price
  block; never a net or a margin) with the version's `price_hash` (reference = its first 12 hex digits, in every text).
  A builder version renders once published, a text version as a draft (its hash computed as Send fixes it).
- **Send** (`POST /proposals/{id}/text/send`, owner / agent; e-mail also `MESSAGE_SEND`): the body names the hash the
  preview showed; **another hash is 409 `price_hash_mismatch`** (card R) before any write. A version not yet sent goes
  out through the link send (AA-946 / AA-950) in the same transaction and the text carries
  `<first INTAKE_PAGE_ORIGINS entry>/c/p/<token>`; a sent version keeps its link unless the body asks for `new_link`
  (the link is re-issued into the text: the page does so after the agent undid the e-mail that carried the only copy
  of the link). E-mail = one message through the AA-945 composer (send-as, Undo; no mailbox = 409 and nothing is
  sent); WhatsApp = the final text returned for the agent to paste (no WhatsApp channel), audit `proposal_text_send`.
  `{{traveller_first_name}}` = the first word of the lead's display name (never the F1 `given_name`: reveal only).
- **Before you go** (day 0, R38): the builder view's `before_you_go` lists CIS prep packs whose `applies_to` names a
  country / tour of the version's AA options or the trip's live AA lines (**none without an AA item**, card E: no
  suggestion, a pick is 422 `no_aa_items`, no pack rendered); `PUT /proposals/{id}/before-you-go` (draft, `seq`) copies
  every locale of each picked group into `crm.prep_pack_selection` (a working copy copies them). Rendering keeps only
  the official `https://` links of a visa section (Q1 2.3), adds the insurance reminder, and the fitness warning when an
  AA tour is challenging / strenuous or a trek / high-altitude. Day 0's priced items are listed in the texts too. The
  client page C-03 carries the same section (`before_you_go` of `GET /crm/public/v1/proposal`,
  `prep_packs.client_view`; both go through `prep_packs.rendered`, the card E gate).
- **Templates** (R9, `GET|POST /message-templates`, `PATCH|DELETE /message-templates/{id}`,
  `POST /message-templates/import-aa`): owner writes (`WORKFLOW_EDIT`), every role reads; the import copies the CIS
  starter templates once per group and locale. Merge fields: the CIS seed names plus `{{proposal}}`.
- **Web**: `/pipeline/<trip>/proposal/<id>/text` (`components/proposals/TextProposalPage.tsx`), the builder's day 0
  (`components/proposals/BeforeYouGoPanel.tsx`), Settings > Message templates (`components/settings/MessageTemplates.tsx`),
  helpers `lib/textProposal.ts`, BFF lines card AA-951; EN + VI.
