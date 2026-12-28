# CRM core modules

> Detail page of [CONTEXT.md](../../CONTEXT.md): Slice 1, Modules 1 and 2, the agency-line ledger, commission and cancel, finance, agency items and the service catalogue.
> Moved from CONTEXT.md on 15/12/2026 (AA-1353), unchanged except that relative links now start from this
> folder; edit it here and keep CONTEXT.md short.

## Slice 1: intake, pipeline, LLM gateway (AA-936)

- **Inquiry form (C-01)**: `web/app/c/f/[publicKey]` on the client host renders the Stage 1 form from
  `GET /crm/public/v1/forms/{key}` (field codes from `app/intake/stage1.py`, the server's validator; the web words
  them in English unless the form definition sets `locale`, AA-936). The browser posts to `/crm/public/v1/forms/{key}/submissions` on its own origin, so the API's limits
  key on the real viewer address. The proxy's CSP `frame-ancestors` for that page = `'self'` + the form's
  `allowed_origins` (60 s memo; missing keys memoised apart, at most 20 memo misses per viewer per minute before the
  API is asked, the last good definition served when a refresh fails). Honeypot filled -> 202, nothing stored; no
  contact consent -> 422 `consent_required`, nothing stored; each drop is one count-only log line
  (`intake_dropped reason=...`).
- **Intake job** (`crm_intake_process`): dedupe by e-mail then phone blind index under per-agency advisory locks (no
  unique index on blind indexes); the consent ledger is append-only and `traveler_profile.marketing_ok` follows the
  latest marketing row. Form consent is unverified: marketing needs double opt-in before anything is sent (CRM-17 /
  CRM-29).
- **Board and trip** (`web/app/(crm)/pipeline`, API `app/pipeline.py`, router `app/routers/pipeline.py`): one
  `list_view` audit per board load (display name only, no contact data in lists, design §4.4), one `view` event per
  trip page, one `reveal` event per contact field click. Moves: `inquiry <-> qualifying`, either -> `lost` with a
  fixed reason (R23), `lost -> inquiry`; the DB enforces the edges (409 `transition_not_allowed`). Assign: the owner
  assigns anyone; others may take an unassigned trip. Settings > Forms (`web/app/(crm)/settings/forms`): hosted
  link, embed code, owner-only create / on-off / allowed origins.
- **Board without a mouse** (AA-1331, WCAG 2.5.7): every card has a Move menu beside its link
  (`components/pipeline/CardMoveMenu.tsx`, one item per `MOVES[stage]` except cancelled; Lost asks its reason in the
  bulk dialog for that one trip); dragging still works. State, dialogs, Undo and the focus after a move are in
  `useBoardMoves.ts`, the optimistic columns in `web/lib/boardMoves.ts`. The row (`BoardColumns.tsx`) fits 1440 px: the
  six open stages at 160 px or more, an empty stage as a 44 px rail, and a Completed rail (count, drop target, opens
  the Closed group). `?view=list` shows the same loaded cards on the kit DataTable (`BoardList.tsx`), sortable;
  switching asks the server nothing. **USD values** (`api/app/pipeline_value.py`): a trip is worth the client price of
  its live USD proposal (accepted, else sent, else published; never a draft, never converted). Owner and agent
  (`VIEW_MARGIN`) get `value_usd` per card, and `value_usd` + `value_missing` per stage over all its trips under the
  filter (with an issue filter: the cards left); the assistant's answer has no such key and no query runs.
- **Trip page in five tabs** (AA-1329, `web/components/pipeline/TripPanel.tsx`, rules in `web/lib/tripTabs.ts`):
  Overview, Quote (a frame: Tour and Price sections over the Proposal card), Bookings, Money, Travellers & documents,
  on the kit Tabs with the open tab in `?tab=` (read on the server; `tripHref` links to a tab). The header is the kit
  PageHeader with the stage stepper and ONE primary action, the nearest forward move the API allows; moves back, Mark
  as lost, Cancel trip and Delete trip sit under More. Every tab stays mounted (`hidden`), so drafts survive a switch.
- **Client record in four tabs** (AA-1337, `web/components/clients/ClientProfileView.tsx`, rules in
  `web/lib/clientRecord.ts`): Overview, Travel profile, Relationships, Documents (`?tab=`, every tab mounted, so one
  `view` event per load), one header with ONE primary (New trip; Bring back when archived) and the kit RowMenu. Edit
  sends a hidden field only when a real value was typed; health codes on file are revealed before they can be edited.
  The directory (`ClientsTable`) is the kit DataTable; its sort is client-side and offered only on a one-page list.
- **New trip by a member** (AA-1262, S300 audit journey T4): `POST /crm/v1/trips` (`app/intake/member_trip.py`,
  action `trip_edit`, every role) for an existing client (`traveler_id`, an archived one is unarchived) or a new one by
  name (e-mail and phone optional; a known e-mail or phone is 409 `duplicate_traveler` with that client's id, R6).
  `source` is one of the agency's choices, the admin-editable setting `crm.intake.member_trip_sources` (crm-095,
  platform + agency, `app/intake/trip_sources.py`, `GET /crm/v1/trip-sources`; default `phone` / `walk_in` / `email` /
  `whatsapp` / `agent_created` for "other"; none = the first): its code is the lead source of the trip and of a new
  client. The member records the client's contact consent (`contact_consent`, else 422 `consent_required`; the drawer's
  box starts unticked): one `crm.consent` row `contact` / `agent_recorded`, `created_by` the member. The trip starts at
  Inquiry, owned by its creator, stage history reason `agent_created`, no reply task; completeness and new-inquiry
  workflows run as for a form inquiry. Web: the kit Drawer `components/pipeline/NewTripDrawer.tsx` on the Pipeline
  header, Home and the client record's header (on an archived client: its Trips panel).
- **CIS sees the CRM** (`crm.ops.v1`): `GET /crm/ops/v1/jobs/summary` (crm.job per kind) and
  `GET /crm/ops/v1/llm/usage?from&to` (the `llm_usage_daily` rollup), WORKFORCE `cis-admin` token relayed by the CIS
  API (AA-CIS-App `AppInfo("crm")`). `crm.ops.v1` 1.4 (AA-992): `GET /crm/ops/v1/data-coverage` for the CIS admin page
  `/admin/data-coverage`: agencies per status (+ synthetic), members per status and the AA catalog cache (served /
  paused / retired, last full pass, last ok, failures, last error class). Counts only, no agency id or business
  figure; counted through one platform context per registered agency WITHOUT an `ops_read` event (no agency data is
  read; one event per agency every 10 minutes would bury the owner's access log), logged once per call instead.
- **LLM gateway** (`app/llm/gateway.py`, D12): per-agency rate cap -> month budget (`tenant_settings.ai_budget_usd`)
  and `ai_enabled` (default off), before the paid scrub -> scrub receipt (guardrail rows) -> budget again when the
  scrub wrote guard rows -> seal the placeholder map -> call -> one `crm.llm_call` row (no text) + the rollup ->
  store the map; every refusal is logged too and every non-`ok` result carries `fallback = manual_reply_needed`.
  Slice 1 shipped the stub scrubber / provider pair (a stub scrubber is refused with any real provider); AA-938 adds
  the F3 scrubber (below), CRM-33a Bedrock.
- **Not in Slice 1** (later cards): the prospect's confirmation mail and the agent alert (traveller mail leaves the
  agency's own mailbox, CRM-17), system tags from the catalog (R29), conditional forms and the Stage 2 gate (CRM-15),
  F2 views and reader grants (CRM-09), the `form_submission` 90-day redaction job (CRM-14, done in AA-942).
- **E2E** (`e2e/`, workflow `E2E Dev` on main: dispatch, nightly at 03:17 UTC and after every successful Deploy Web Dev
  / Deploy Dev, AA-1196): form -> card on the board within about a minute -> trip. A red run opens one GitHub issue
  (label `e2e-dev-red`), comments on it while red and closes it on the next green run; the engineer on duty triages each
  failure as test drift (the spec follows the intended product) or a product bug (fix + unit test).
  AA-943 adds `e2e/tests/slice2-m1m2.spec.ts` (call slot, auto-send + Undo, the client planning page, the gates, fill
  in from call, bulk preview, cancel dry run and run).

## CRM-15 Modules 1 + 2 (AA-943)

- **Stage engine** (`app/stages.py`, routes in `app/routers/pipeline.py`): every edge of crm-012 (`ALLOWED_MOVES`;
  `lost` before booked only; `cancelled` only through `POST /trips/{id}/cancel`, the generic move answers 409
  `use_cancel_flow`). Gates: qualifying -> proposal needs Stage 2 >= 80 % or an override reason (else 409
  `stage2_incomplete` `{s2, missing, override_reasons}`); proposal -> booked and booked -> pre_departure need the
  override `manual_booking` / `manual_stage3` until CRM-18 / CRM-24a / CRM-25 (409 `gate_unmet`). The override is
  passed to the DB as `app.gate_override` for the one UPDATE and logged in `trip_stage_history.override_reason_code`.
  The DB refuses on its own too (SQLSTATE CRM19).
- **Undo** (Fix B8): each move returns `undo.history_id` / `undo_until`; `POST /trips/{id}/stage/undo` within 10 s, by
  the member who moved, reverts it (`app.stage_undo`; DB rule CRM20, 15 s) and cancels what the move started in its
  transaction: dispatch rows (`cancelled` / `undone`), signed links (`revoked`), tasks (`skipped`). Later: 409
  `undo_expired`. A cancel has no undo. Bulk: `POST /pipeline/bulk-stage` (dry run -> `eligible`, `blocked`,
  `preview_hash`; the run needs the same hash, else 409 `preview_stale`; at most 200 trips; one `batch_id`) and
  `POST /pipeline/bulk-stage/undo`.
- **Cancel** (C12): `POST /trips/{id}/cancel?dry_run=true|false` `{cancel_reason_code}` (owner / agent), from
  booked / pre_departure / travelling: the dry run lists the effects (dispatch rows cancelled, open tasks skipped,
  future call slots cancelled, links revoked); AA-957 completes it (section "CRM-27" below).
- **waiting_on** is derived on every move (`derive_waiting_on`); cards register hooks for booked / pre-departure trips
  (`register_waiting_on_hook`, contract in `docs/implementation-notes/AA-943.md`). `last_activity_at` is bumped by
  moves, notes, task changes and submissions; the board flags a trip quiet after 3 days and shows a Closed group.
- **Stage 2** (`app/intake/stage2.py`): the `stage2.v1` pages with R31 branches (adventure-only questions, health after
  the consent); the server drops hidden-branch answers (counted in `hidden_answers_dropped`) and refuses health
  without consent (422 `health_consent_required`). Answers go to the F2 profile, health codes to `traveler_health`,
  free text to an encrypted `stage2_free_text` note, the set to a `form_submission` (stage `s2`, outcome `applied`).
  Sent as a signed `client_link` (14 days, SHA-256 only, a re-send revokes the old one) through the dispatcher
  (held / `no_sender` until CRM-17, so the trip page offers "Copy link" from the send answer), automatically on
  inquiry -> qualifying with `tenant_settings.stage2_auto_send` (never blocking the move: a lead that cannot be
  messaged, or a mover whose `MESSAGE_SEND` rule refuses the trip, gives `stage2_skipped`), or filled in from a call
  (`PUT /trips/{id}/stage2`). A signed link opens only the page of its own `purpose`.
- **Completeness** (`app/intake/completeness.py`): s1 / s2 / s3 percent + missing codes on `trip.intake_completeness`
  and the profile; a Qualifying trip below 80 % has an open `get_planning_info` task, closed at 80 %.
- **Call slots** (R15, `app/intake/slots.py`): weekly windows in the agency timezone (Settings > Forms,
  `GET/PUT /crm/v1/settings/pipeline`); the public form lists free starts (ISO UTC); `crm_intake_process` books one
  (`meeting_slot` requested + a `call_scheduled` task) or, when another inquiry won the race, opens an urgent
  `call_slot_taken` task and keeps the inquiry.
- **Web** (S4): the board has every crm-012 edge between its six open columns (a gated drop opens the gate dialog
  with the override reasons), each column's menu moves its trips at once (dry run -> preview counts -> run; with a
  board filter on, only the cards on screen), cards show `waiting_on`, the quiet flag and the Stage 2 percentage, and
  the Closed group sits under the board. Every move, bulk move and auto-sent form shows the Undo toast for 10 s
  (`components/pipeline/UndoToast.tsx`, the API's Undo routes). The trip page: the stage menu, the gate dialog,
  Cancel trip (owner / agent; reason -> dry-run effects -> type CANCEL; no Undo), the Traveller info panel (s1 / s2 /
  s3, missing answers, [Send planning form] with the link shown once to copy, [Fill in from call]), the timeline with
  override, date-rule and undo reasons. C-01 shows the API's page grouping as three sections on one page (it lives in
  one iframe on agency websites) and focuses the first refused field; the call-slot picker lists the free starts in
  the visitor's own timezone. C-02 (`web/app/c/s/[token]`, client host, Referrer-Policy no-referrer): the browser
  reads `/crm/public/v1/s/{token}` on its own origin (the API's limit keys on the visitor, the web server never calls
  the API with the token) and renders the paged planning form (`components/intake/PlanningForm.tsx`, shared with
  Fill in from call; branches in `web/lib/planningForm.ts`). Settings > Forms: timezone, auto-send, call windows.

## CRM-16 agency-line ledger + suppliers (AA-944)

Design v3 §6.3 CRM-16 (M6 non-AA, M15, R17, R18), lane §2.7 / §3.1 / §3.2; migration crm-014. Routes in
`app/routers/ledger.py`, services in `app/ledger/` (`suppliers.py`, `lines.py`, `fx.py`); decisions in
`docs/implementation-notes/AA-944.md`.

- **Suppliers** (`/crm/v1/suppliers`, A-13): Adventure Asia is one built-in row per agency (`crm.ensure_aa_supplier()`,
  called by `provision_agency` and the list; never changed or trashed: 409 `aa_supplier_builtin`); own suppliers with
  vault-encrypted contact name / e-mail, revealed one field at a time with a reason (`POST .../reveal`, one `reveal`
  event); one `list_view` event per list. `default_commission_pct` is a margin key (stripped for the assistant) and
  needs `money_fields_edit` to set. A supplier that live lines name is not trashed (409 `supplier_in_use`).
  AA-1144 (crm-080): an own supplier is a flight, insurance, visa or other supplier (other = the agency's own fee, a
  consolidator); a hotel, transport, activity, guide, restaurant or DMC supplier is 422 `invalid_category` (those are
  Adventure Asia's). Section "Agency items: the closed list (AA-1144)".
- **Lines** (`/crm/v1/trips/{id}/lines`, `/crm/v1/lines/{id}`, the trip's Bookings tab): status planning -> confirmed
  -> cancelled (AA-1069: planning -> requested -> confirmed, see the supplier requests section). Confirm (`POST .../confirm`) runs `crm.booking_line_confirm` (SECURITY DEFINER): the agency's level
  (Settings > Currency and exchange rates: off / basic default / strict) decides the required fields (409 `line_incomplete` + `missing`),
  the money is frozen at the rate of the confirmation day in the agency timezone (R17), strict refuses a second
  confirmed line of one supplier with one number (409 `duplicate_confirmation_no`, card R), and the assistant is never
  blocked by a missing commission: the line is confirmed and the owner gets the task `add_commission` (R18). AA lines
  are the Booking feed's (CRM-19): 403 `aa_line_read_only` for members, except `visible_to_travelers` alone on a
  confirmed AA line (AA-1086, crm-065; 422 `line_not_editable` before AA confirms). Only a planning line goes to the trash (kind
  `booking_line`); a confirmed one is cancelled (hidden from travellers, R22). Agency lines never block a trip delete.
- **Money** (`PUT /crm/v1/lines/{id}/money`, owner / agent): cost, sell, commission_expected, each a new row through
  `crm.booking_line_money_put` (frozen rows never change: card E); responses carry money as keyed objects (`cost`,
  `sell`, `commission_expected`, `margin_base`) that the margin serializer strips; the database returns no money row
  to the assistant (crm-014 RESTRICTIVE policy), so lines and the ledger have no `money` block for her.
- **Ledger** (`GET /crm/v1/bookings`, A-11): every live line of live trips (filters status, from, to; 500 max), one
  `list_view` event; owner / agent also get base-currency totals: confirmed sell, cost, margin, expected commission from
  frozen amounts, planning sell as pipeline value at today's rate (lines without a rate counted apart).
- **Ledger by trip** (AA-1334, `GET /crm/v1/bookings/by-trip`, `app/ledger/by_trip.py`): the same lines a page of trips
  at a time (`page`, `page_size` = trips), `status` active (default: not cancelled) / all / one status, `q` over trip
  title, item, supplier and confirmation number, `counts` per status within the search. Trips still to run come first.
- **FX** (`app/ledger/fx.py`): `crm.fx_resolve` decides (override of the day -> platform of the day -> latest earlier
  day within 30 days, `stale_days`; 409 `fx_rate_missing` on a confirm without any). Settings > Currency and exchange rates
  (`/crm/v1/settings/payments`, owner): base currency (default USD), validation level, FX mode (manual = overrides
  only); FX overrides (`/crm/v1/fx/overrides`, owner, append-only). A platform rate shown carries the attribution
  "Rates By Exchange Rate API"; no rates feed is exposed.
- **waiting_on**: hook `supplier_lines` (priority 50, AA-943 contract) = `supplier` while a booked / pre-departure trip
  has a planning agency line; registered when `app.ledger.lines` is imported (the router does).
- **Web**: the trip workspace's Bookings tab (`components/ledger/LinesPanel.tsx`: Day | Item | Supplier | Conf no |
  Status | Cost (owner / agent) | Sell | FX (rate @ date) | Collect; add, money, confirm, cancel, delete, and AA-1086
  "Shown to travellers" / "Hidden from travellers" with a Show / Hide switch on every line that is not cancelled, an
  AA line once confirmed), `/bookings`
  (A-11, status filter, totals for owner / agent), `/suppliers` (A-13, AA pinned, contact behind a reveal with a
  reason), `/settings/payments/currency` (owner; others see why). Refusal codes are worded in `lib/ledger.ts` / `lib/i18n.ts`
  (EN default, VI); the BFF lines are in `lib/bff.ts` (card AA-944). Dev E2E: `e2e/tests/ledger.spec.ts`.

## CRM-27 commission + one-action cancel (AA-957)

Design v3 M13, C12 (§2.7, §3.5 "Cancellation"), R17, R21, A-12; lane §2.7 `commission`, §3.1, §3.4; migration crm-035
(contract). Code: `app/commissions/` (service), `app/routers/commissions.py`, `app/cancellation.py` (called by
`app.stages.cancel` and the Booking sync), `app/booking/sync.py` (`cancel` requests); decisions in
`docs/implementation-notes/AA-957.md`.

- **Commission rows** (`crm.commission`): one live row per confirmed agency line with a positive expected commission,
  written only by `crm.commission_sync(trip)` (SECURITY DEFINER: the assistant may confirm a line, R18, but reads no
  money), run after every confirm, money change and line cancel, by the trip cancel and by the hourly date rule
  (`commissions.sweep`). The expected amount is the head of the line's `commission_expected` chain (frozen at the
  confirmation day); never copied until the receipt. Status expected -> claimed -> received, or written_off /
  cancelled (line cancelled, commission set to 0, trip cancelled); claimed / received block the trip delete
  (`crm.trip_commitment` kind commission). Due date = last service day + the supplier's `commission_due_days`
  (default 30, Suppliers form). Overdue is derived; the date rule opens one owner task `commission_overdue` per row.
- **Receipt** (R17 E): `crm.commission_receive` freezes it at the rate of the day it arrived (`fx_basis
  receipt_date`; 409 `fx_rate_missing` without a rate); `short_amount` only in the original currency;
  `fx_difference_base` only when the original amounts match.
- **Routes** (`/crm/v1`, owner / agent: `VIEW_MARGIN` reads, `PAYMENT_MARK_RECEIVED` writes; the assistant 403):
  `GET /commissions?status=open|overdue|received|written_off|cancelled|all&trip_id=` (base-currency totals), `GET /
  PATCH /commissions/{id}` (due date), `POST /commissions/{id}/claim|unclaim|receive|write-off`. The RESTRICTIVE
  policy `commission_margin_roles` hides every row from the assistant and AA staff. The trip's lines carry
  `commission` (owner / agent). Success metric `commission_unclaimed` (Module 13) is live.
- **Cancel run** (`app/cancellation.py`): the dry run lists every effect and the detail blocks (AA bookings with
  Booking's dry-run fee read outside the transaction by the route, supplier lines, payments with the refund the
  dialog proposes, expected commissions, the accepted booking terms). The run: queued sends and workflow sends
  cancelled (`register_cancel_hook` for Module 10), open tasks skipped (except `verify_transfer`), slots and links
  cancelled, unpaid invoices voided (and with them the due balance rows of the schedule no kept invoice bills, S262;
  the hourly date rule voids the same rows, with their drafts, on a trip cancelled before that,
  `app.cancellation.void_cancelled_schedule`), one `proposed` refund request per payment for the amount the member set (lower
  keeps the rest; a payment without an invoice gets the owner task `cancel_refund_review`), the owner task
  `cancel_with_suppliers` (one per trip: the trip page lists each supplier on it as one checklist line; closed by the
  date rule once no confirmed agency line is left), expected commissions
  cancelled unless `keep_commission`, AA holds released, ops release withdrawn, one `cancel` request per AA booking.
- **A cancelled trip bills no more** (S262 live finding, §2.7 items 3-4): once a trip has a `crm.trip_cancellation`
  (pending or done) or is `cancelled`, a new invoice (from the schedule or typed), the issue of a draft, "Mark paid"
  on a schedule row, a draft proposal edit, a re-issued proposal link and a portal invite answer 409 `trip_cancelled`
  (`app.cancellation.ensure_not_cancelled`); what the cancel kept stays workable (a payment the client says they made
  is recorded on its invoice, refunds go on). The trip page shows its Proposal and Invoices cards read-only.
- **A cancelled trip is closed for planning too** (S262 round 3): the same 409 `trip_cancelled` for a new AA line, an
  AA hold / confirm / re-quote (a release stays), a new or confirmed agency line, new trip dates, a document shown to
  the traveller, any builder edit, a builder send and a proposal text; a trip whose cancellation is pending cannot be
  deleted (409 `cancellation_pending`). Messages stay open (the refund and the wrap-up; §2.7 stops automated sends
  only). The trip page's cards read one closed state (`web/components/pipeline/TripClosed.tsx`), which the cancel run
  sets at once.
- **Never cancelled early** (card R): with AA bookings the trip keeps its stage and a pending `crm.trip_cancellation`
  ("Cancellation pending" on the trip and the board; moves and Undo 409 `cancellation_pending`; the date rule, the
  commission sweep and the invoice reminders skip it). An invoice the cancel kept because it held money is voided once
  its refunds executed and nothing is left on it (`app.cancellation.void_if_refunded`). `crm_booking_sync` sends `POST /bookings/{id}/cancel` (`Idempotency-Key crm-cancel:<request
  id>`, the outage queue's backoff while Booking is down), cancels the booking's lines, writes the fee as a
  `cancellation_cost` money row of the line (the quote's FX lock, else the rate of Booking's `cancelled_at` day in the
  agency timezone; ledger total `cancellation_cost_base`), and once no
  AA booking is left moves the trip to `cancelled` (also after a `booking.cancelled` event). Booking `not_found` =
  nothing left to cancel; `invalid` counts so only when the feed already cancelled the booking's lines (it is also sent
  for a booking still live at AA). Another refusal, or a cancel that ran out of attempts (`gave_up`), opens the owner
  task `aa_cancel_failed` (closed when the cancellation completes), and Cancel again on the pending trip asks Booking
  again. A pending cancellation drops queued quote / hold / refresh requests (`trip_closed`) like a closed stage.
- **Web**: A-12 `/commissions` (`app/(crm)/commissions/page.tsx`: the kit DataTable in
  `components/commissions/CommissionsTable.tsx`, a card per commission on a phone; the kit underline tabs for the
  filter, `CommissionFilters.tsx`; `CommissionActions.tsx`, success in a page toast; assistant: "not available for
  your role"), the commission and the AA fee on the Bookings tab, the cancel dialog
  (`components/pipeline/StageDialogs.tsx`: fees, supplier bookings, refunds, commissions to keep, "Ask AA again"),
  the pending badge on the trip and the board, the supplier form field "Commission paid after (days)". Strings in
  `lib/i18nCommission.ts` (EN / VI), BFF lines card AA-957.
- **Web, AA-1334**: `/commissions` and `/partners` are two link tabs under one header
  (`components/commissions/CommissionsHeader.tsx`; a member who may open one of them sees no tabs). A commission row
  shows one button, the next step of its status; the rest is in the kit row menu and the forms open in a drawer.
  `/bookings` lists the lines by trip (`GET /bookings/by-trip`), a page of trips at a time, active lines by default.
- **Not built (paid vendor)**: Stripe Checkout session expiry and Stripe refunds wait for the BYO Stripe provider.

## CRM finance: trip P&L, supplier bills, Bookings with AA, departure costs, profit cube (AA-1068)

S275 study items crm-25, crm-26, crm-30, crm-31, crm-32 (root `docs/research/2026-11-10-odoo-tour-travel-plugin-
comparison.md`, behaviour only, no plugin code); migration crm-051 (contract). Code: `app/finance/` (`pnl`, `bills`,
`aa_invoices`, `departures`, `agenda`), `app/routers/finance.py`, `app/booking/client.py` + `contract.py` (Booking 1.5
invoice reads), `app/ledger/lines.py` (the line's actual cost); web `components/finance/`, `app/(crm)/aa-bookings`,
`app/(crm)/departures/[ref]`; decisions in `docs/implementation-notes/AA-1068.md`.

- **Trip P&L** (`crm.v_trip_pnl`, security_invoker, one row per live trip, base currency now): revenue = issued
  invoices (open, payment_claimed, paid, paid_unfulfillable) **net of tax** by kind (sales = every kind but
  `service_fee` and `cancellation_fee`) minus refunds net of tax, at `crm.fx_resolve` of the issue / receipt day (no
  rate: left out, `revenue_unconverted`); a trip cancelled with a charge (`crm.cancellation_charge`) counts the charge
  net of tax at the cancel day's rate in place of its sales, their refunds and its fee invoices (`cancellation_charged`); costs = AA lines (the quote's
  frozen cost, or the AA settlement invoice of the booking once a balance / full line billed it, at the quote rate) +
  agency lines (`actual_cost` while a live supplier bill names the line, else planned) + AA `cancellation_cost` + the
  group departure share + the sales partner commission (crm-056: the trip's live `crm.partner_commission` rows, section "Sales
  partners" below); `commission_income_base` = the expected supplier commission of confirmed agency lines; margin,
  margin %, per traveller. Confirmed lines count; planning lines and money frozen in an earlier base currency are
  counted apart. The trip page's **Money** card (`GET /trips/{id}/pnl`) is owner / agent only.
- **The Money card's headline** (AA-1355, `app/finance/headline.py`; the answer's `headline` and `agreed`): while the
  accepted proposal's total is not fully invoiced, the card opens with the **expected** profit: the invoices so far
  (extras in, refunds off) + the part still to invoice (the payment schedule rows that are not void and that no issued
  invoice bills, net of the agency's invoice tax, at today's rate) - the booked costs - the current cost of the agreed
  items not confirmed yet (a text proposal has no items: every line of the trip not confirmed yet); "Invoiced so far" is
  its own line. `invoiced` = the view's own numbers (all invoiced, a lost or cancelled trip). `incomplete` = "Not known
  yet" with a note: no accepted proposal while the invoices are below the costs, a voided payment that no adjustment
  replaced while the result is a loss, no exchange rate, or an agreed item without a cost. The profit cube, the
  departure P&L and the CSV stay on the invoiced basis.
- **Supplier bills** (`crm.supplier_bill` recorded -> paid | void, paid -> void; `crm.supplier_bill_line`): a bill of an
  own supplier pays confirmed agency lines of that supplier (CRM51 guard), FX of the bill date frozen on the bill; each
  billed line gets the money kind **`actual_cost`** (`crm.booking_line_actual_cost`: the sum of its live bill lines in
  one currency, at the latest bill's FX, `fx_basis bill_date`). Never edited: void and record again (voiding puts the
  planned cost back). The line view shows `actual_cost`, `cost_variance_base`, `actual_margin_base` only while billed.
  Routes `GET/POST /supplier-bills`, `GET/PATCH /supplier-bills/{id}` (owner / agent).
- **Bookings with AA** (`GET /aa-bookings`, owner / agent): Booking contract 1.5 `GET /invoices` (up to 3 pages),
  `/billing-status` and the detail of settlement invoices not read yet (at most 20 per open) are read live outside any
  transaction; `crm.aa_invoice_cache` keeps the summary and, per AA booking, the amount invoiced and whether billed in
  full (`booking_amounts`); lines, payments and the issuer text are never kept (`GET /aa-bookings/invoices/{number}`
  reads them live). The page shows the AA lines with their quoted and invoiced B2B price (a **mismatch** once an AA
  booking is billed in full at another amount than the sum of the quotes of its confirmed lines: several lines of one
  proposal share one AA booking, so the comparison and the P&L's AA cost are per booking), the invoices, and a **past-due banner** from Booking's credit status (holds paused while
  past_due), or from the copy's overdue invoices when Booking is down (`source = cache`).
  The page is titled **My account with AA** since AA-1334: a billing strip (standing, owed per currency, paid through),
  then the live bookings (`?status=cancelled|all` for the others) and the invoices. A cancelled booking says whether AA
  invoiced it, never "Not invoiced yet" (`lib/finance.ts` `aaCheck`).
- **Group departures** (`crm.departure_cost`, `crm.v_departure_trip`, `crm.trip.group_code`): a departure ref is an AA
  `departure_id` of a confirmed AA line or the agency's own group code (`PUT /trips/{id}/group-code`); only booked
  trips (booked, pre_departure, travelling, completed) are on a departure, so a lead with only a quote takes no share;
  a cost is `per_departure` (split by pax over those trips, cumulative rounding: the shares add up exactly) or
  `per_pax`, FX of its day frozen. `GET /departures/{ref}/pnl`, `POST/PATCH/DELETE /departure-costs` (owner / agent); the simple page
  `/departures/[ref]` until the departure roster card takes it over. A supplier named by a departure cost is not
  trashed (409 `supplier_in_use`).
- **Profit cube** (`GET /reports/profit?period=&owner=&dimension=`, owner / agent; CSV: `GET /reports/export?section=
  profit&dimension=`): booked trips (and cancelled ones) travelling in the window (start date, else the month), by
  `lead_source`, `sales_partner`, `product` (AA tour vs own services, from the confirmed lines' sell and cost),
  `travel_month` or `owner_member`. **Home "today" tiles** (`GET /reports/agenda`, every role, counts only): open
  proposals, deposits due this week, overdue schedule rows, trips leaving within 60 days with a traveller's passport
  number or expiry missing (presence only, nothing decrypted), overdue AA invoices (owner / agent), next group
  departures (AA's guaranteed status is null until the roster card stores the feed's `departure.guaranteed`).
  AA-1129: a departure is dated by its AA lines' service date (as on `/departures`; the trip's own start date only for
  a group code with no AA line) and carries the AA tour `title`; `needs_you` is the caller's own (overdue / due-today
  open tasks in the `/tasks` "mine" scope, live trips waiting on the agency that the caller owns or nobody owns): Home's
  "Needs you" panel lists those with the overdue schedule rows, each linking its page (`components/home/NeedsYou.tsx`).
- **Margin policy**: the four new tables carry a RESTRICTIVE `*_margin_roles` policy FOR ALL (owner / agent, or a job /
  seed actor), every money route asks `view_margin` / `money_fields_edit` first, and the money keys (`*_cost`, `*_b2b*`,
  `margin*`) are stripped by the serializer for any other role.

## Agency items: the closed list (AA-1144)

Business rule of 19/11/2026 (S285 decisions B5, B6, B9, B10, B11, T19; root ADR 0019 b6 as amended): every product
(hotel and extra nights, transfer and vehicle, guide, ticket and entrance, meal, activity, DMC) is Adventure Asia's
and its suppliers'; an agency only sells it. Migration crm-080; code `app/ledger/agency_items.py` (the one list the
API uses), `app/booking/extra_nights.py`; web `lib/agencyItems.ts`, `components/proposals/AgencyBlockNote.tsx`,
`components/staff/ExtraNightsBoard.tsx`; decisions in `docs/implementation-notes/AA-1144.md`.

- **The agency's own items** are a closed list, typed by hand, no external integration, never sent to AA: `flight`,
  `visa`, `insurance` (travel insurance), `fee` (the agency's service fee). `crm.option.category` and
  `crm.booking_line.category` hold it (NULL = an AA item, or an agency item made before crm-080: read and edited as
  before). A new agency option (`POST .../blocks/{block}/options`, "From catalogue") and a new agency line
  (`POST /trips/{id}/lines`) need one: anything else (a transfer, `other`, none) is 422 `invalid_category` with the
  reason and `allowed`; `PATCH /lines/{id}` takes the same list.
- **Builder blocks**: a lodging, activity, transport, meal or guide block takes Adventure Asia items only (the AA
  drawer); an agency item there is 422 `agency_item_not_allowed`, and a block that holds agency items keeps its type
  `other` (the same 422 on a type change). The web drawer shows the agency and catalogue tabs on an Other block only,
  with the item type select.
- **Suppliers and the catalogue**: an own supplier is flight / insurance / visa / other; a service is flight / visa /
  insurance / fee (sections above). crm-080 re-typed the older own suppliers of a blocked category to `other`, moved
  the ones nothing names to the trash and the live transfer services too (never a DELETE; the counts are the file's
  NOTICE lines).
- **Ask AA for extra nights** (B11; `GET/POST /crm/v1/trips/{id}/aa-extra-nights`, `POST
  /crm/v1/aa-extra-nights/{id}/close` `{reason: quoted | not_needed}`, `TRIP_EDIT` to write, every role): instead of an
  agency hotel, the agent sends the place, before / after the tour, the check-in day, nights, rooms, adults and
  children (no traveller name, no other free text) from a lodging block of the builder. A cancelled trip asks nothing
  (409 `trip_cancelled`). Each request raises the ops check `aa_extra_nights_requested` (one AA ops e-mail) and shows
  on the staff console's Ops page (`GET /crm/staff/v1/aa-extra-nights`, group `crm-ops`, read with `ops_tx` one agency
  at a time, one `extra_nights_list` audit event per agency listed). AA quotes the nights from an AA supplier hotel in
  Booking; the agent then adds the AA room from the AA drawer and closes the request ("AA quoted").
- **Facts Entries** (B6, D7, the Content studio's Brand > Facts): the agency writes only its sale / booking terms
  (`booking_terms`); prices, seasons, visas, transfer times and other tour facts are Adventure Asia's (the agency's
  markup is a CRM price rule). "Use my own" shows only on an Adventure Asia fact of that kind. The tenant proxy
  (`app/api/tenant/[...path]/route.ts`, `lib/studio/facts.ts` `factWriteRefusal`) refuses a facts create of another
  kind and an edit that sets one (422) before CIS, and CIS refuses the same itself; an older own fact of another kind
  is read only (CIS `read_only`, `factReadOnly`: shown, deletable, never edited) and no CIS writer reads it.
- **AA item names in a quote** (D9, crm-081; `app/proposals/option_fields.py`): an Adventure Asia item keeps the name
  AA books (`PATCH /crm/v1/proposals/{id}/options/{option}` with another `title` is 403 `aa_title_read_only`; the same
  name, spacing aside, passes); every item may carry one display note line (`display_note`, 1..200 characters, "" or
  null removes it), shown under the name in the builder (`components/proposals/OptionTitle.tsx`, "Add note") and on
  the client page (`note`), and carried into the next version of the quote.
- **The agency's tour copy** (D8, Content studio > Tours): CIS refuses an edit that changes a tour fact (422
  `fact_locked`, CIS `services/content_generation/t2_fact_lock.py`); the studio shows the `factLocked` sentence.
- **From the accepted proposal to the invoice** (AA-1147, T18; crm-083, settings crm-084; `app/ledger/agency_lines.py`,
  `agency_due.py`, `agency_extras.py`): the client's accept writes one planning agency line per chosen agency item
  (a block left "for later" waits) in the accept's transaction through `crm.agency_lines_from_proposal` (the client
  link has no member role): title, type, supplier, `bundled`, `option_id`, the day's date, sell = the item's share of
  the accepted total (after the discount), cost = its net. A line needs no supplier: none = "Handled by the agency"
  (`handled_by_agency` in the line view; supplier requests and bills skip it; the voucher and the confirmation PDF
  name the agency). A line carries a deadline (`due_at`: ticketing time limit, visa file, insurance purchase); the
  hourly workflow tick opens one urgent task (`agency_flight_due` / `agency_visa_due` / `agency_insurance_due` /
  `agency_line_due`, `booking_line_id` set) when a planning or requested line comes within
  `crm.agency_lines.due_lead_days` (default 3, per agency), once per line and deadline; one open task per kind and
  trip. A file can name one line of its trip (`POST /documents` `booking_line_id`; kind `visa_letter`).
- **Bundling rule** (T18): only a flight or the agency fee may be folded into the tour price (`bundled`, builder item
  and line; 422 `bundle_not_allowed` otherwise): it stays in the total and shows no price of its own. Visa (money
  passed through) and insurance (the client sees the premium) are always their own priced line.
- **The client's documents**: the client page (`agency_services`), the proposal text and PDF and the invoice
  (printable page and PDF) show the group "Services provided by <agency>": each agency item with its price ("Included
  in the trip price" when bundled) and the disclaimer of `crm.agency_lines.disclaimer` ({en, vi}, per agency). This is
  the one place a client document prints a price per item (decision T18 over D1 / design §2.9 rule 3 for the agency's
  own services only); an invoice's included `agency_line` rows carry that price and are never summed.
- **Never sent to AA**: the Booking sync, the hold, the confirm and the ops release read `supplier_kind = 'aa'` lines
  only (`tests/integration/test_aa1147_agency_extras_api.py` checks every request body). Structured flight legs wait
  for pilot-agency feedback (advisory item g).

## Agency service catalogue and supplier booking requests (AA-1069)

S275 study items crm-23 and crm-24 (root `docs/research/2026-11-10-odoo-tour-travel-plugin-comparison.md`, behaviour
only, no plugin code); migrations crm-052 (expand) and crm-053 (contract). Code: `app/catalogue/service.py`,
`app/routers/catalogue.py`, `app/proposals/builder.py` (`add_catalogue_option`), `app/ledger/requests.py`,
`app/routers/ledger.py`, `app/mail/conversations.py` + `sender.py` (the supplier thread); web `/services`,
`components/catalogue/`, the builder drawer's "From catalogue" tab, the Bookings tab; decisions in
`docs/implementation-notes/AA-1069.md`. Defaults are the proposed ones (the business owner may adjust them).

- **Catalogue** (`GET/POST /services`, `GET/PATCH/DELETE /services/{id}`): every role reads it; `unit_net` and the
  tiers only for owner / agent (built only for `view_margin`, stripped by the serializer as a backstop); writes are
  `MONEY_FIELDS_EDIT` (owner / agent) and CRM52 in the database. Categories are the agency items only (AA-1144,
  crm-080: flight, visa, insurance, fee; transfers are AA's, the older transfer services went to the trash); a service names a live own supplier (never the AA row) or none (the agency's own
  fee). Delete is a hard delete: options added from a service are copies.
- **Add from catalogue** (`POST /proposals/{id}/blocks/{block}/catalogue-options`, `PROPOSAL_DRAFT`, every role: the
  prices are the owner's): the quantity follows the basis against the proposal's party (its room list, else the trip
  party: travellers, adults, rooms) and nights (typed, else the trip's `nights`, else the builder's days - 1), unless
  the member types one; the unit net is the tier of the party size. The option is an ordinary agency option (title
  "<name> x <qty>", supplier, sell, net, the service's category), a **snapshot** with no key to the service; on an
  Other block only (AA-1144); a service in another currency is
  converted at today's rate (409 `fx_rate_missing` without one); a switched-off service is 409 `service_inactive`, one
  not offered on the block's day 409 `service_not_valid`.
- **Supplier requests** (`POST /trips/{id}/supplier-requests`, `TRIP_EDIT`): the trip's planning (or requested) agency
  lines grouped per supplier; each supplier with an e-mail gets one draft (the member's earlier request draft for that
  supplier is replaced) in the trip's **supplier request thread** (`crm.conversation.agency_supplier_id`: no client,
  never the thread `app.mail.threads.conversation_for` picks for the client): travel dates, travellers by type, rooms
  (the latest builder version's room list), each service with its dates, and traveller display names when asked (by
  default for flight, insurance and visa suppliers). EN, or VI for an agency whose default locale is Vietnamese. A
  supplier without an e-mail gets no draft (`supplier_no_email`).
- **Send** (`POST /trips/{id}/supplier-requests/send`, `MESSAGE_SEND`): the normal send path (`conversations.send`: the
  member's mailbox else the agency's, 10 s Undo, held while disconnected); the dispatch row names the trip's lead (the
  gate drops it once that client is trashed or archived); the sender writes to the supplier's
  `contact_email_enc`, decrypted at send time (none -> `failed` / `no_supplier_address`); sender table row
  `supplier_request`. The lines it names become `requested` (`requested_at`, `request_ref` = the message id).
- **The answer**: the supplier's reply threads on the supplier thread by its headers (the normal forward-in); the trip's
  lines show `supplier_thread` (`replied` once the supplier wrote after the request). "Record confirmation"
  (`POST /lines/{id}/confirm` with `confirmation_no`) saves the number and runs `crm.booking_line_confirm` in one call
  (a requested line is confirmed like a planning one); "Back to planning" (`POST /lines/{id}/back-to-planning`) clears
  the request. No automatic number parsing.
- **Where `requested` counts**: pipeline value in the ledger totals (with planning), `waiting_on = supplier`, the
  cancel run's supplier checklist and its task closing (with confirmed), the trip P&L's "not counted yet" note. Only a
  planning line goes to the trash; a requested one is cancelled.
