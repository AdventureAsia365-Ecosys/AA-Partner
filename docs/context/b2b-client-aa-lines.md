# B2B client and AA lines

> Detail page of [CONTEXT.md](../../CONTEXT.md): the B2B client of the Booking API, AA lines and their supplier and confirmation steps.
> Moved from CONTEXT.md on 15/12/2026 (AA-1353), unchanged except that relative links now start from this
> folder; edit it here and keep CONTEXT.md short.

## CRM-19 B2B client + AA lines (AA-947)

Design v3 §6.3 CRM-19 (M3 supply, M6 AA lines, R17, R18, R23; checklist: M2M client, catalog cache, lines from quote /
hold / feed only, "from"-price warning, AA-aware Lost reasons, outage queue); migration crm-017; code in `app/booking/`
(`client.py`, `contract.py`, `aa_lines.py`, `sync.py`, `views.py`, `products.py`, `checker.py`) and `app/catalog/`
(`client.py`, `store.py`, `sync.py`), routes in `app/routers/aa.py`; decisions in `docs/implementation-notes/AA-947.md`.

- **M2M client**: `booking.b2b.v1` 1.1 (1.2 `GET /holds/{id}`, 1.4 `GET /tariff`) and `catalog.http.v1` 1.2 over the aa-m2m pool with one `TokenProvider` for the
  process (one cached token per scope; the scope each call needs only). Booking calls carry `X-AA-Tenant-Id` (Booking
  checks its `b2b_partners` row; an agency AA has not activated is 409 `aa_partner_not_active` / a failed request
  `unknown_partner`). Answers are read tolerantly (unknown fields and event types never stop the CRM).
- **Lines from quote / hold / feed only** (card R): the agent asks, never types. `POST /crm/v1/trips/{id}/aa-lines`
  (tour from the catalog cache, a Booking component, date or a fixed departure, pax counts, quote currency, owner /
  agent: a sell amount) -> `crm.aa_line_request()` creates the line `planning` / "AA pending" titled from the cache and
  the quote request; `POST /crm/v1/lines/{id}/aa/{hold|confirm|release|requote}` queue the asks the line's `aa.actions`
  list (confirm: a held line once the trip is booked or later; release: anything AA has not booked). Editing, money,
  cancel, confirm and trash of an AA line stay 403 `aa_line_read_only` (route, crm-014 guard, money functions).
- **Outage queue** (card E): `crm.aa_request` rows are sent by `crm_booking_sync`; a transient failure keeps the row
  pending (attempts, `next_attempt_at` 30 s doubling to 15 min, `last_error_class`) and the line reads "AA pending" with
  the next try; no duplicates: one live request per (line, kind), stable `Idempotency-Key` per request (and quote
  version), a quote owns its one line, a repeated quote writes no new money head. A hold answered `price_changed` is
  re-quoted once and held at the new price. Final refusals become the line's sub-status / `aa_result_code`. When
  Booking gives no answer at all (timeout, unreachable, 5xx, token pool down) the rest of the agency's batch goes back
  unsent and the feed waits: one timeout per agency and run. An answer is applied to the line as it is under the lock,
  not as claimed: a hold that lands after its line was released keeps only its hold id and queues the release.
- **Money of AA lines**: cost = the quote's `b2b_price`, sell = the agency's, frozen at once (`aa_quote_lock`,
  `quote_lock`; a non-USD base crosses USD through `crm.fx_resolve`). Only the job writes it.
- **Feed**: per agency with a `crm.booking_feed_state` row, `GET /events` pages into `crm.inbox_events` (each event in
  its own transaction, a replay applies nothing): `hold.expired`, `hold.extended` (refresh), `line.confirmed`,
  `line.declined` (cancelled / declined + an urgent `aa_line_declined` task), `booking.cancelled`; `departure.*`
  recorded only (the incident banner is a later card).
- **"From"-price warning**: `GET /price-parity` in the quote currency for a whole-tour line; `below_from_price` = sell
  per person (adults + children) below it. Warns, never blocks (ADR 0005a decision 1); the add form warns before
  asking too (`GET /crm/v1/aa/products/{source_id}?currency=`).
- **Suggested retail price** (AA-1030, crm-046; root ADR 0019 b15): Booking's quote already carries the agency's tier
  or contract rate card (the `b2b_price`). The builder suggests a sell for every AA option (`aa.suggested_sell`,
  `aa.suggested_basis`, `app/proposals/retail.py`): the owner's markup for the product type
  (`tenant_settings.retail_markup_pct`, Settings > Markup and rounding, `GET` / `PUT /crm/v1/settings/retail-markup`, owner only)
  on the B2B price, rounded up to the cent; else, for a tour, AA's RRP ("from" price) x party; else none. A markup-based
  suggestion is derived from the B2B price, so only owner / agent see it. An owner or agent who adds an AA option
  without a sell gets the suggestion as the sell (an assistant's option still waits at 0); "Use" on the option sets
  it later. The below-"from" warning applies to it like any sell.
- **Rounded agency prices and the planner "from" prices** (AA-1152, crm-086 / crm-087; S285 decision B2 option C, root
  ADR 0019 b5 as amended; `app/proposals/rounding.py`): every price the CRM suggests is rounded **up** per traveller to
  the agency's step of the currency, then times the party (`rounding.suggested_total`, applied once at the end of the
  builder's suggestion, after the price rules; 82.18 for 2 at step 1 suggests 84). The step is the owner's choice
  (`tenant_settings.price_round_step`, `GET` / `PUT /crm/v1/settings/planner-prices`, owner only, Settings > Markup and rounding
  "Prices on my planner and rounding") among the platform list `crm.agency_defaults.price_round_steps`, else the
  platform default `crm.agency_defaults.price_round_step` (USD 1, VND 10,000), else 1. An AA add-on without a markup
  takes AA's RRP like a tour (`retail.suggest`: the add-on's quote carries its RRP as `aa_from_price`).
  The same function (`rounding.from_price`: AA's B2B price x (1 + the agency's markup of the product type), else AA's
  RRP, then the rules with a date, one round up) makes the agency's own "from" prices on its TripPlanner pages: the job
  `crm_tp_price_publish` (`app/tripplanner/prices.py`, one run per hour slot for every agency whose planner leads come
  here, and one run for one agency after its owner changes markups, steps or the switch) reads `GET /tariff` (the lowest
  per-traveller price of the bands holding 2; a tour with price options: of its default option only, named by
  `GET /products`, which is read only when a tariff row has a `price_option_ref`; no default marked = the lowest of all
  options; a default option without a tariff row = no price for that tour) and `GET /add-ons` (2 adults), and `PUT`s the final numbers and the
  switch to TripPlanner (`tripplanner.agency_prices.v1`, scope `tripplanner.leads/manage`); never AA's B2B price, the
  markup, the RRP or a supplier. Switch off = empty lists, TripPlanner hides every price of the agency.
- **AA add-on drawer** (AA-1152; S285 advisory PR-29 T6; `app/proposals/aa_addons.py`, `app/booking/addons.py`,
  `web/components/proposals/BuilderAddonTab.tsx`): the builder's drawer tab "AA add-on" lists the optional activities
  AA sells on the block's day (`booking.b2b.v1` 1.11 `GET /add-ons` for the day's date and party) at a place of the AA
  tour on that day (S291 follow-up, the TripPlanner day cards' rule; `app/proposals/aa_addon_places.py`: the CIS
  destination ids of the tour day that falls on the block's day in the catalog cache, its stops and, from CIS
  `catalog.http.v1` 1.4, its overnight destination (`days[].overnight_destination_id`, S292), the first day before the tour and
  the last day after it, every place of a tour only there as parts; none known = nothing offered), the ones whose CIS
  place name matches the day's place first, each with the agency's suggested price per traveller (the margin rule of
  AA-1030: a markup suggestion and AA's price only for owner / agent). `POST /crm/v1/proposals/{id}/blocks/{block}/
  aa-addons` adds one as an AA option (the AA item's two steps, AA's name read again from Booking, its RRP as the "from"
  price) on the whole AA tour nearest that day, else the proposal's first AA tour (`crm.option` keeps the tour key); 409
  `aa_addon_needs_tour` without one, 409 `aa_addon_not_offered` when Booking no longer sells it that day, 409
  `aa_addon_not_on_tour` when Booking sells it at none of the tour day's places (checked before the quote). A
  traveller's ticked add-ons arrive with the TripPlanner lead (`lead.submitted.v1` 1.2 `day_plan[].addons`) as
  "Day N AA add-on: <name> (sv:...)" lines of the inquiry message. No party-size condition is shown (AA-1355, S308,
  Jira PR-35 item 1: AA runs for any party, one traveller included): the row never says "From N travellers"; the
  supplier's usual minimum (`min_pax`) stays in the answer for AA's own use and Booking quotes a smaller party.
- **Retail pricing** (AA-1066, crm-048; `app/proposals/pricing.py`, `app/proposals/discount.py`; decisions in
  `docs/implementation-notes/AA-1066.md`):
  - *Price per traveller type*: `PUT /crm/v1/proposals/{id}/options/{option}/prices` (`MONEY_FIELDS_EDIT`: owner /
    agent) replaces an option's rows (`adult`, `child`, `infant`, `single_supp`), `[]` removes them, `use_suggested`
    takes the grid the page shows; the option's sell becomes their sum (an agency item's net the sum of its unit nets
    when every row has one; an AA item never takes a unit net: 403 `aa_net_from_quote`); a typed sell or net is 409
    `amount_from_prices` while rows exist. The builder view carries `prices` (unit net for owner / agent only),
    `suggested_prices` (the suggestion, else the current sell, shared per adult and child head; infants and the
    supplement at 0) and `pricing.party` (the party by the agency's age bands, Settings > Pricing; AA's own quote keeps
    infants under 2). The client page lists the types and counts (`price_lines`), never a unit price. The price hash
    covers the rows (and the discount) only when a version has them, so older hashes are unchanged.
  - *Retail price rules*: the owner's `crm.retail_price_rule` rows (Settings > Pricing, `GET` / `PUT /settings/pricing`,
    `POST /settings/price-rules`, `PATCH` / `DELETE /settings/price-rules/{id}`, `PAYMENT_SETTINGS`, at most 50) change
    the AA-1030 suggestion of an AA option: every matching `add` rule sums, of the matching `best_only` rules only the
    first by priority applies, never below -90 %, rounded up to the cent; the service date is the option's day. The
    rules used go to `option.price_rules` when the sell comes from the suggestion (an owner / agent adding an AA option
    without a sell, `PATCH .../options/{id}` `use_suggested`, or the suggested grid); a typed sell clears them.
    Agency items get no rule (they have no base price to adjust).
  - *Discount*: `PATCH /proposals/{id}/builder` `discount_pct` (a money field) comes off the charged total (never the
    pay-on-arrival items); every total, the deposit, the client page and the accept follow it (`builder._charged`).
    Above `tenant_settings.discount_owner_limit_pct`, or with the discounted total below the net, a non-owner's
    Publish is 409 `discount_needs_approval` (check `discount_needs_approval`) until an approved
    `crm.discount_approval` of the trip covers that percent (and the loss): `POST /proposals/{id}/discount-approval`
    (owner / agent) asks (an urgent `discount_approval` task for an active owner), `POST
    /proposals/{id}/discount-approval/{approval}` (`DISCOUNT_APPROVE`, owner only; the DB guard CRM48 too) decides. A
    raised discount is no longer covered (the approval re-opens); an owner's Publish records their own approval.
    The AA ledger lines an accepted discounted version writes carry each option's share of the discount
    (`builder.line_sells`), so the line sells add up to the accepted total.
- **Retail payments** (AA-1067, crm-049 / crm-050; `app/payments/schedule_plan.py`, `app/payments/schedule_settings.py`,
  `app/cancel_policy/`; decisions in `docs/implementation-notes/AA-1067.md`):
  - *Instalments*: a builder version carries `proposal.schedule_plan` (deposit first, at accept; 0..10 instalments,
    each a share and a date; at most one balance, last, the rest); `deposit_pct` / `balance_due_on` mirror its deposit
    and last line. A new version starts from `tenant_settings.schedule_template` (Settings > Invoices and payment schedule, `GET` / `PUT
    /settings/payment-schedule`, owner; NULL = the AA default 30 % now, 40 % at T-60, the rest at T-30), dated from day
    1 (a line keeps `days_before` while it follows the template). `PATCH /proposals/{id}/builder` `schedule` (lines,
    `null` = the deposit / balance pair), `schedule_reset` (a money field each). Publish blocks on
    `schedule_dates_required` / `_order` / `schedule_after_start` / `schedule_amount_zero`; the price hash and the seal
    (CRM31) cover the plan. Amounts round half up per currency (whole units for VND, JPY, ...), the deposit at least one
    unit, the last line the rest: the accept writes one `crm.payment_schedule` row per line (`kind` deposit |
    instalment | balance, `seq`, `percent`) adding up to the accepted total. Text proposals keep the pair. The stored
    status stays due | paid | void; `crm.v_schedule_status` derives `live_status` (partial / overdue) and the money on
    each row (trip overview, client page, portal). An instalment is invoiced, paid, voided and cancelled like a balance;
    the stage gate keys on the deposit row only.
  - *Reminders to travellers*: workflow `date_anchor` values `schedule_due_soon` (offset -60..0) and `schedule_overdue`
    (1..60) start one run per open row of the accepted proposal (`schedule:<row>:<anchor>:<offset>:<due date>`), never
    for a row paid in full, at most one per row every 3 days; the engine skips a row paid meanwhile (`skipped_paid`)
    and fills `{{payment_amount}}` / `{{payment_due_date}}`. Library templates `payment_due_soon` (T-7) and
    `payment_overdue` (+3) install **paused** (opt-in; `starter_mail: true` copies an EN / VI starter message into the
    agency's templates); mail goes from the trip owner's mailbox, else the agency's.
  - *Cancellation policy*: `crm.cancellation_policy` versions + `crm.cancellation_policy_tier` ("N days or more before
    departure: X %, at least M"), owner-managed (`/cancellation-policies`, every role reads; CRM49: a published
    version never changes, a new version retires the old one and takes its default flag). A version going out (builder
    Publish, text Send) pins the agency default unless the agent chose one (`proposal.cancellation_policy_id`, sealed,
    in the price hash); the client page shows it and booking terms merge it (`{{cancellation.policy}}`, also on the
    portal signing pages).
  - *Charge and refund*: the cancel dry run's `charge` block = days before departure, the frozen policy (else the
    default, `policy_not_frozen`), tier, charge, paid, kept, refund due, fee invoice; `charge: {mode policy | override
    | waive, amount, reason}` on `POST /trips/{id}/cancel`; an agent lowering the policy charge past
    `refund_owner_threshold_base` is 403 `cancel_charge_owner_only`; `charge_below_aa_fee` warns when the charge is
    below Booking's dry-run fees. The run prefills each refund request with what is left of the payment once the charge
    is kept from the oldest payments, issues a `cancellation_fee` invoice for the charge not covered by money kept, and
    records `crm.cancellation_charge` (`GET /trips/{id}/cancellation-charge`; the trip P&L seam of crm-30: fee =
    `charge_amount`).
- **The agency's text on the hosted tour page** (AA-1486, `app/intake/trip_text.py`): `GET
  /crm/public/v1/forms/{key}/tour-text?tour=<catalogue key>` answers `{agency_name, text | null}`. The agency comes from
  the form key in `intake_tx`; the text from `catalog.http.v1` 1.8 `getTenantTourText` after that transaction closed (an
  answer for another agency or tour is a contract break, 503). No tenant id, tour id, version or status leaves the API.
  Works with "Book now" off. Kept in process per (agency, tour) for the setting `crm.trip_page.agency_text_cache_s`
  (crm-115, default 60, 0 to 600; "no text" too). The web asks for every visitor from one address, so there is no
  per-address limit on every call: unknown keys (`TRIP_KEY_MISSES_PER_MINUTE`) and tours outside `crm.aa_catalog_tour`
  (`crm.rate.public_per_minute`) count per address, in a bucket each, and never reach CIS; CIS reads count per agency
  (`public_price_per_minute`, never under the platform's default, own `text:<tenant id>` bucket, half for one address,
  429 `agency_rate_limited`), except reading again a text already shown (at most one read per window), so other tours'
  reads cannot take it off the page. The web stops a visitor after 20 unknown keys and after 20 different agency tours
  a minute.
- **Book now and online payment** (AA-1072, crm-057, items crm-02 / crm-03 of the S275 study; `app/intake/booking.py`,
  `app/intake/booking_settings.py`, `app/payments/gateway.py`, `app/payments/vnpay.py`; decisions in
  `docs/implementation-notes/AA-1072.md`):
  - *Book now*: the public AA tour page books for the agency whose **inquiry form key** its link carries
    (`/trip/<tourId>?f=<key>`), so `/crm/public/v1/book/{key}` opens `intake_tx` like the inquiry form (unknown,
    disabled, locked = 404 `form_not_found`; the form's honeypot, page origins and default owner apply). The owner's
    switch `tenant_settings.public_booking_enabled` (Settings > How clients pay "Online booking", `GET` / `PUT
    /settings/online-booking`, `PAYMENT_SETTINGS`) is **off by default** (404 `booking_not_offered`). The AA tour is
    the link's `p` catalogue key, else the page id when it is a catalogue key (a tour without versions); CIS adding
    `source_id` to `GET /v1/trip/{id}` is a follow-up the web already reads. Only fixed departures from today + 1,
    with seats, of a product Booking sells the agency (404 `tour_not_bookable` otherwise: the page shows "Ask the
    agency"). `POST .../price`: a Booking quote (no hold, nothing stored) and the agency's retail on it, the builder's
    own suggestion (owner markup on the B2B price, else AA's RRP, then the price rules), shared per head and rounded
    **up** to the currency's unit (whole dong): the per-traveller grid; no suggestion = 409 `no_retail_price`; a
    retail under the quote's B2B price (no markup, AA's RRP per head under the B2B price of the party, e.g. one
    traveller's single supplement) = 409 `price_on_request` at the price check and at the booking (never sold below
    cost: the public path has no owner to pass the builder's discount gate). The price check has its own per-address
    bucket (`RATE_LIMIT_BOOKING_PRICE_PER_MINUTE`, 20), not the intake one the booking, hold, accept and "Pay online"
    share (S277 live check). AA-1092 (crm-062): and a ceiling per agency for every address together, before Booking is
    asked: the agency's `tenant_settings.public_price_per_minute` (default 60, 10..600, the owner sets it in "Online
    booking", `PUT /settings/online-booking` `{price_checks_per_minute}`; audited by field), 429 `agency_rate_limited`
    with `Retry-After` (the page says it is busy). Counted in each API task's memory (no shared limiter store), so N
    tasks give an agency up to N times its value. The widget (`GET /book/{key}`) is bounded the same way: its
    departures come from a 30 s cache per (agency, tour, date window) (`ProductCache.departures`, at most 2048 answers,
    errors never kept), and a read that does reach Booking takes one of the agency's reads a minute (the same value,
    its own `widget:<tenant id>` bucket), else 429 `agency_rate_limited`; the price check and the booking still read
    departures live. `POST
    .../bookings`: origin, honeypot (202, nothing written), consent, answers, at most 5 attempts an hour per address
    and agency (`ip_hash`; a `price_on_request` refusal does not count), one `crm.public_booking_attempt` (a repeated press = `already_created` /
    `booking_in_progress`); the departure and the quote with no transaction held; then one transaction: **always a new
    client** (the typed e-mail is not verified and the answer is a live client link, so an existing client with the
    same e-mail or phone is never reused or unarchived; the trip gets an `internal` note to confirm and merge them on
    Clients > Duplicates, audit `public_booking_known_contact`), a trip at **Proposal** (`lead_source` and
    stage reason `web_booking`, the party, the departure's dates, the country's destination), a builder v1 (day 0, day
    1 with one "Tour" block holding the AA option at the retail sell, its traveller rows, the agency's schedule
    template), published and sent by the builder's own `publish` / `send` (price hash, terms, cancellation policy),
    the attempt `created`; the answer is `/c/p/<token>` (201). The client page's payment dates follow its schedule:
    before the accept a plan date already past reads as today, after it the summary's balance date is the schedule
    rows' (the accept dates a past line on its own day). A Booking refusal marks the attempt
    `refused` with the code (409); another failure rolls back and marks it `failed`. The client holds, accepts and pays
    on the existing client page; **a web booking's deposit invoice is issued at the accept** (actor the client link).
    A booking also takes one of the agency's hourly ceiling (AA-1092: setting `crm.rate.intake_form_per_hour` per form key,
    its own bucket `book:<key>`, charged after the origin, honeypot and answers): 429 `form_rate_limited`.
  - *Online payment (BYO VNPay)*: Settings > How clients pay "Online payment (VNPay)" (`GET` / `PUT
    /settings/payment-methods/vn-gateway`, owner): the merchant code on the agency's `payment_provider_account`
    (`external_account_id`, `charges_enabled`, VND) and the hash secret + mode in its `vn_gateway`
    `integration_credential` (sealed; never answered back); modes `sandbox`, `live`, `stub` (dev / test / local only, 422
    `mode_not_allowed` elsewhere). Connected = an **active** `vn_gateway` account with its credential: a disconnect
    (Settings > How clients pay) keeps the credential for the webhooks of sessions already started, but the status reads
    "Not connected" and the client page offers no "Pay online"; a reconnect reactivates the agency's last
    `vn_gateway` account row (never a second row). The client page offers "Pay online" (`pay_online`) on a payable
    invoice in the gateway's currency; the card button creates a `crm.payment_session` for the invoice's **open amount computed on the
    server** (15 minutes) and answers the signed gateway URL; the return page `/c/p/paid` drops the gateway's query and
    opens `/c/p?payment=returned` (the box reads itself again once). The IPN (`GET /crm/public/v1/hooks/vnpay/ipn`,
    `payment_session_tx`; AA-1092: a notice without a `vnp_SecureHash` of the SHA-512 hex shape is `97` before any
    lookup and spends its address's misses, as `01` / `99` do; a well-formed but wrong signature spends
    `IPN_REF_REFUSALS_PER_MINUTE` of the pair (client address, merchant reference), then 429 for that address on that
    reference only: never the address alone, which VNPay shares, and never the reference alone, so a forger cannot keep
    VNPay's genuine notice out)
    checks the HMAC-SHA512 signature with the agency's own secret first (`97`), then the merchant
    code, the amount (`04`), the session state (`02`); a failure closes the session `failed`; a success goes through
    the same code as "Record payment" (method `online`, provider `vn_gateway`, the gateway's number as reference,
    once per reference: `payment_provider_ref_uq`): the invoice paid, the row settled (Booked, portal, Booking confirm)
    or the re-hold of a late deposit. **Never blocked by a business error**: money the invoice cannot take (paid or
    void meanwhile, above what is left, newer terms, late money of a failed session) is still recorded on the invoice
    without a schedule row, the session goes to `review` and the trip owner gets an urgent `payment_review` task; the
    gateway is answered `00`. The stub (`/crm/public/v1/pay/stub`) checks the signed URL like VNPay, shows Pay /
    Cancel, and sends a VNPay-shaped IPN signed with the agency's own secret through the same handler; it never
    simulates a sandbox or live account. Refunds of an online payment are made in the agency's VNPay portal and recorded
    as today (the gateway's refund API is a follow-up).
- **AA prices** (AA-1030, `booking.b2b.v1` 1.4 `GET /tariff`; `app/booking/tariff.py`, web `/aa-tariff`): the
  agency's own AA tariff, AA's B2B price per tour, season (departure window) and pax band with its tier or contract
  rate card discount and AA's RRP per person, read live from Booking. `GET /crm/v1/aa/tariff?currency=&format=json|csv
  &source_id=` needs `aa_tariff_view` (owner, agent); AA-1395: the assistant reads the JSON while the owner's "AA
  prices for every member" switch is on (`app/aa_prices.py`, see "Agency Today" below), never the CSV (403
  `role_forbidden`): the margin serializer does not cover the CSV bytes, so the action is the guard. JSON renames Booking's `price` / `price_per_person` to
  `b2b_price` / `b2b_price_per_person` so the serializer would strip them too (defence in depth); `format=csv` passes
  Booking's own file on (its `tariff.CSV_COLUMNS`, its file name when it is a plain `.csv` name), never a second CRM
  file shape. One `aa_tariff_view` audit event per read (currency, format, tour asked; no amount);
  `Cache-Control: no-store`. Errors: `unknown_partner` / `forbidden` -> 409 `aa_partner_not_active`; `invalid` -> 422
  `aa_tariff_invalid`; another refusal -> 422 `aa_tariff_refused`; Booking down, throttled or a contract break -> 503
  `booking_unavailable` + `Retry-After`. Both tariff calls are bulk reads (8 MiB body cap, 25 s; every other Booking
  call 2 MiB / 10 s), and the route reaches Booking only through `TariffReader`: at most 2 tariff reads in flight per
  API task and 1 per agency (else 429 `aa_tariff_busy`, `Retry-After: 5`, Booking not asked), the same ask in flight
  joined, a finished answer kept 60 s as its bytes (24 MiB in all; the browser still gets `no-store`). `/me` answers
  `permissions.aa_tariff_view`, which hides the page's links
  (Settings, the builder's AA drawer) from the assistant. The page: table, currency select, Download CSV (BFF route
  marked `download`: the API's file name passes on), Print (print CSS); prices are indicative: every AA price is
  provisional until AA confirms it with its suppliers (AA-1359; the page never calls a quote binding).
  S270 (AA-1029): the select offers USD plus the quote currencies AA has an approved FX rate for today:
  `GET /crm/v1/aa/tariff/currencies` (same `aa_tariff_view` gate, no audit event: no price; a server-only web route)
  answers `{currencies, rate_date, checked}` from Booking `GET /fx-rates` (`BookingClient.fx_rates`,
  `contract.fx_rates`), one answer per API process for 10 min (`TariffCurrencies`; FX rows are global); Booking down,
  refusing or not connected -> every quote currency with `checked: false`, never a 5xx. A `?currency=` not offered
  shows USD with a `role=status` notice; Booking's 422 `invalid` for a currency without a rate (the tariff read)
  is `aa_tariff_invalid` -> "AA does not price in this currency today. Pick another currency." The BFF passes the
  API's `Retry-After` on for a 429 or 503 only when it is 1 to 4 digits (`lib/retryAfter.ts`; `lib/proxyResponse.ts`
  still forwards Content-Type only), and the download's busy message names those seconds.
  AA-1188 (`booking.b2b.v1` 1.12, S295 decisions D5 / D10): the price per person is the **twin share** and the page
  shows the single supplement, child and infant prices beside it (`b2b_single_supplement_per_person`,
  `b2b_child_price_per_person`, `b2b_infant_price`: B2B names, stripped by the margin serializer like the adult
  price); a row AA confirms by hand (`availability: on_request`; since 1.14, AA-1356, only a provisional price, never
  the number of travellers: AA tours are private, FIT) reads "On request" with the computed amount kept as a guide; a row whose dates hold a departure with its own
  price adjustment says so (`departure_adjusted`); the meta line adds "Priced tours N of M" (`tours_priced` /
  `catalog_tours`) and notes under the table say twin share + supplement, the early-booking days and that a departure
  can carry its own price (AA-1356: no group-size note; the band column reads "Travellers (private tour)"). The reader (`contract.tariff`) takes an older answer without these fields
  as before. The page sits in the sidebar's **Money** group ("AA prices", owner and agent, `lib/nav.ts`).
  AA-1369 (`booking.b2b.v1` 1.16; the business owner's answer of 2026-12-02: an AA tour price includes its hotels and
  meals and is a reference for the buyer): each row carries `includes` (`app/booking/tariff_includes.py`, no price in
  it, so no `b2b_*` name; the Content studio's AA prices get it unchanged): the hotel nights per board (RO, BB, HB, FB,
  AI), the meal services by kind, `source` (`components`, or `none` for a tour AA prices as a whole) and AA's CIS
  included / not included lines. Read tolerantly: a block that does not read, or an older Booking without it, is
  `null` and the row shows as before (display text never fails the tariff; a broken price still does). The page shows
  "Includes: 4 nights BB, 2 dinners" under the tour (worded from the counts in the member's language,
  `lib/aaTariff.ts includesText`) and "What's included" opens a kit Drawer with the boards, the meals and AA's lists.
- **No end date and tours left out** (AA-1477, `booking.b2b.v1` 1.27): a tariff row without an end date comes as
  `valid_to: null` (an older Booking sent `9999-12-31`; `app/booking/contract.py` reads both as None) and the CRM view
  says null; the AA prices table (CRM and Content studio) and the studio's CSV read "no end date"
  (`web/lib/aaTariff.ts` `validToText`), never 9999. Booking's `skipped` (tours it could not price right now and left
  out) is passed on and said in one note above the table (`tariffNotes`); null or absent from an older Booking. When
  every tour was left out (Booking 1.27 answers 503 then; a tariff with `skipped` and no row from any other build), the
  hourly TripPlanner price publish sends nothing and counts an error (`tariff_all_skipped`), so the agency's last
  published "from" prices stay up.
- **Simulated price label** (AA-1471, `booking.b2b.v1` 1.25 `simulated_label` on a product, a tariff row and a quote
  line): AA's own words ("simulated - rehearsal", Dev rehearsal prices) for an invented price; null = a real price.
  Read tolerantly (`app/booking/simulated_label.py`: one line of text, at most 64 characters, never a refusal) and shown
  as sent, as plain text, in one warning pill (`web/components/AaSimulatedPill.tsx`): the AA prices table and drawer
  (CRM and Content studio, with a "Price label" column in the studio's CSV when a row has one; the CRM's CSV is
  Booking's own file), "What you sell" on Today, the picked tour of both add forms, and the builder's status line after
  an AA item is added (`aa_simulated_label` of the answer). The tour pickers, an AA line of a trip and an AA item of the
  builder keep a tour id and no label, so the web asks `GET /crm/v1/aa/simulated-labels?source_id=` (every role, 1 to 50
  tours, `{labels, checked}` from the 5-minute product list, always 200 for a member; Booking down = `checked: false`
  and no pill). That label is the tour's today, not the stored quote's.
- **Booking conditions with AA** (AA-1188, `booking.b2b.v1` 1.3 `GET /terms` + 1.12 `quote_rules`;
  `app/booking/aa_terms.py`, `contract.partner_terms`): `GET /crm/v1/aa/terms` (every role: no price and no margin;
  membership checked by `tenant_tx`, then Booking live, `Cache-Control: no-store`, no copy kept) answers the deposit %,
  balance days and invoice due days, the default cancellation fee tiers (largest first), AA's approved clauses (title,
  text, free-cancel days), the quote rules (quote validity days, child and infant ages; `group_on_request_min_pax` is
  read null or absent since 1.14 and never shown, AA-1356)
  and `holds_paused`. Errors as the tariff: 409 `aa_partner_not_active`, 422 `aa_terms_refused`, 503
  `booking_unavailable` + `Retry-After`. The AA prices page shows it under the table (`AaTermsPanel`, a server-only
  read; a failed read shows one line and never hides the prices).
- **AA-aware Lost**: `GET /trips/{id}/lines` answers `lost_reason_hint` (declined -> `aa_on_request_declined`, or
  `aa_sold_out` when Booking said sold out); the Lost picker pre-selects it. Lost (and cancel) holds the waiting
  quote / requote / hold / refresh requests back by the Undo window and queues a release of every line AA has not
  booked, sent after the window; Undo cancels the release and the waiting requests then run as asked; without an Undo
  the sync drops them (`trip_closed`, Booking not called). AA
  bookings are left to the cancellation card (CRM-27, Booking's fee) and listed in the cancel dry run.
- **Catalog cache**: `crm.aa_catalog_tour` (platform, no tenant), refreshed hourly; `GET /crm/v1/aa/catalog?q=`
  searches served tours; a retired tour's lines read "no longer offered". **Agency assortment (AA-1189 D2, booking.b2b.v1
  1.13)**: AA-Booking owns which AA tours an agency sees and sells and already filters `/products` (so the add form's
  product look-up), the tariff, quotes and holds (409 `not_offered` → `aa_tour_not_offered`, a line's sub-status
  `not_served`). The platform cache is the one read Booking cannot filter: `app.catalog.store.search`, the one
  catalogue search (`GET /crm/v1/aa/catalog` and the campaign editor's AA tour picker), applies the agency's rules in
  SQL before the LIMIT (`OFFERED_SQL`; a tour without a known country is left out while a country is denied). The
  rules come from `GET /assortment` through `app.booking.assortment` (`member_offer`: the membership check first,
  then Booking outside the transaction; `AssortmentCache`: one minute per agency, stale-if-error on any failure or
  refusal, 503 `booking_unavailable` with no answer ever; only `unknown_partner` and an environment without Booking mean
  every tour).
- **Web**: the Bookings tab (`components/ledger/LinesPanel.tsx`: AA status, retry note, warning, the listed asks) and
  "Add AA item" (`components/ledger/AaItemForm.tsx`), helpers `lib/aa.ts`, BFF lines card AA-947 in `lib/bff.ts`, EN
  default with VI strings; the trip page passes `lost_reason_hint` to the Lost picker. Dev E2E:
  `e2e/tests/aa-lines.spec.ts` (needs the AA-973 seed tour in `E2ECRMAATOUR`, a Booking partner row for the synthetic
  agency and a per-person price hint on the seed plan; card E stays in the integration tests).

### Waiting for supplier on an AA line (AA-1357, crm-093; Jira PR-33 pipeline steps 1 to 3)

Before an agency quotes an AA line, AA asks its own suppliers (hotel, transport, guide) to confirm (Booking bk-081,
contract `booking.b2b.v1` 1.15). Decisions in `docs/implementation-notes/AA-1357.md`.

- **Ask.** Every AA line quote and requote the CRM sends (`app/booking/sync.py` `quote_body`) carries
  `request_suppliers: true`; Booking makes one request per supplier for the on-request parts and reuses it on a
  requote that asks the same, so a requote never asks a supplier twice.
- **Store.** The quote answer's `supplier_request {state, due_at}` is read tolerantly (`contract.supplier_request`:
  an unknown state or an older Booking reads as none) and written with the quote on `crm.booking_line`
  `aa_supplier_state` / `aa_supplier_due_at` (`QUOTED_SQL`). Each later answer comes as the feed event
  `line.supplier_status` (`app/booking/supplier_status.py`, dispatched through `sync.OWN_HANDLERS` like the departure
  incidents in `app/booking/incidents.py`): it changes only those two columns of the named AA line, never its status,
  price or hold, and only while the line still holds the quote the event names (`quote_id`): an answer about a quote
  a requote has replaced is `supplier_status_stale` (the requote's answer already set the state); `unknown_line`,
  `supplier_status_incomplete` otherwise.
- **Show.** The line view's `aa.supplier` (`app/booking/views.py`, null when no supplier was asked) drives
  `web/components/ledger/AaSupplierNote.tsx` under the AA status on the Bookings tab: "Waiting for supplier · due
  <time>" in the agency timezone, then "Supplier confirmed", "Supplier confirmed at a new price: AA prices the final
  quote once every supplier confirmed" (AA-1359, below: the agency is not sent to requote) or "Supplier declined";
  nothing for `not_requested`. The deadline and the reminder cadence are Booking
  settings (Pricing > Policy); the CRM only shows them.

### AA confirms before the client books (AA-1358; Jira PR-33 R2, pipeline step 3 to 4)

AA confirms an agency booking only once every supplier of it said yes (Booking 409 `supplier_not_confirmed`,
contract `booking.b2b.v1` 1.17). The CRM never offers an unconfirmed AA item as bookable. Decisions in
`docs/implementation-notes/AA-1358.md`. No migration.

- **The client's choice asks the suppliers.** The hold set of a sent builder version (`app/proposals/holds.py`) quotes
  with `request_suppliers: true` (1.15): Booking asks the suppliers of the chosen on-request AA items and reuses the
  request on a re-check that asks the same. Each chosen AA option then takes what the hold answer means
  (`holds.aa_answer`, both ways, never out of `sold_out`): `instant` when the hold holds AA's own space (hold line
  `available`) or every supplier confirmed (`confirmed` / `price_changed`); `on_request` while a supplier is open
  (`waiting`, `not_requested`) or the hold holds it on request without a departure and nobody was asked (a room the
  quote answered available whose allotment was used up before the hold). An option confirmed earlier goes back to
  `on_request` when a re-check asks anew (Booking superseded the request that had confirmed, e.g. pick A, B, then A).
  An on-request line on an AA departure keeps its availability. `declined` reads as sold out (card E fallback).
- **The feed** (`app/booking/supplier_status.py`): a `line.supplier_status` that names no AA line but an AA option of an
  open version whose hold is that quote (`crm.proposal.hold_quote_id`) moves the option: `confirmed` /
  `price_changed` → `instant`; `waiting` / `not_requested` → back to `on_request` (only from `instant`);
  `declined` → `sold_out`, the pick dropped and the trip owner's bell (`proposal.option_sold_out`, source
  `supplier_declined`). Outcome `option_supplier_status`.
- **The client page** (`app/proposals/client_page.py`): an AA option `on_request` is the class `aa_confirming` ("AA is
  confirming availability", replacing "confirmed by our partner within 1 business day"); while a chosen AA item waits
  the hold box reads `confirming` (no button; the page shows the answer when it comes) and accept is 409
  `aa_not_confirmed`. An item AA cannot ask a supplier about (a hand-priced tour) stays not bookable on the page: the
  agent books it with AA (Bookings tab).
- **The agency's AA line** (`app/booking/views.py`, `aa_lines.ask`): "Confirm with AA" is offered only when no supplier
  was asked or every supplier confirmed (`aa_supplier_state` null, `confirmed`, `price_changed`); otherwise 409
  `supplier_not_confirmed`. A confirm Booking refuses with `supplier_not_confirmed` (a supplier withdrew later) marks
  the lines failed with that code and opens the urgent task, like any refused confirm.

### AA's final price after its suppliers confirmed (AA-1359, crm-094; Jira PR-33 rule R3, step 3 to 4)

Every AA price is **provisional** until AA confirms. When every supplier of an AA hold confirmed and one confirmed at
a new net, Booking prices the hold again from the confirmed nets with the same margin (contract `booking.b2b.v1`
1.18, Booking bk-083) and **applies it at once, whether it is lower or higher** (business owner meeting of
04/12/2026, decision D4b = C: "apply it at once and report it to the agency, both when it rises and when it falls").
There is no acceptance step; the CRM tells the agency. Decisions in `docs/implementation-notes/AA-1359.md`; code
`app/booking/final_quote.py`.

- **Read**: `contract.hold` reads the quote the hold holds (`HoldQuote`) and its `final_quote` (`FinalQuote`: status
  applied, direction, final quote id, hash, both totals, each line's final and provisional price; both tolerant); the
  feed event `hold.final_quote` (`final_status`, `quote_id` = the final quote).
- **An AA line**: the event marks `crm.booking_line.aa_final` (status, final quote id), queues a `refresh` and rings
  the trip owner's bell once per final quote (`booking.aa_final_price`; a repeated event rings none); every hold
  answer stores the line's `aa_final` (status, quote id, hash, direction, `b2b_price`, `b2b_provisional_price`,
  currency) and the line takes the final quote id, hash and AA cost (`crm.booking_line_aa_money`), so the confirm
  presents the final hash and the "Bookings with AA" mismatch flag compares AA's invoice with AA's final price. The
  Bookings tab shows "AA updated the price after the supplier confirmed: +50.00 USD (first quote 500.00 USD, now
  550.00 USD)" (`AaSupplierNote`; the line view's `aa.final.b2b_change` is signed; amounts only for owner / agent:
  `b2b_*` keys, the assistant reads the direction only). No accept / decline action, `confirm` stays offered.
- **A builder version's hold set** (the client's choice, AA-1358): the event sets `crm.proposal.hold_final_status`
  (applied) and moves `hold_quote_id` to the final quote (later supplier events name it), and rings the owner's bell
  once per final quote (`proposal.aa_final_quote`); the options stay bookable. The builder row (`BuilderAaFinal`)
  reads the amounts live (`GET /crm/v1/proposals/{id}/aa-final-quote`) and says "AA updated the price of the client's
  AA items after the supplier confirmed: +X (first quote A, now B). Review your client price."
- **An accepted version's header** (AA-1355, `app/proposals/accepted_net.py`): its sell is the client's accepted choice
  and its net and margin follow the current cost of the trip's AA lines (line id = option id), with one line "AA's price
  changed after this version was sent: A to B" when they differ (`totals.aa_net_sent` / `aa_net_now`, margin data). Read
  only: the stored version, the client's price and the client's page do not change. Every other status keeps its price.
- **The agency decides; no free cancel** (tech lead decision S305, 05/12/2026, superseding the same day's "legal
  guard"): the CRM tells the agency the first quote and the new price, up or down, and nothing more: no threshold, no
  "cancel at no charge" sentence, no free-cancel bell. A cancellation afterwards follows AA's normal cancellation terms
  and fees. The CRM ignores the deprecated contract 1.18 fields (`free_cancel`, `free_cancel_above_pct`) and keeps
  neither them nor the rise in `aa_final` (an older line that still holds them never shows them). An unseen bell row
  of the retired event `booking.aa_free_cancel` reads as the AA price update (`web/lib/bell.ts` `RETIRED_EVENTS`); the
  audit reason `free_cancel_reported` is no longer written (its words stay in the append-only access log catalogue
  for older lines).
- **The hold kept at the new price, and a rise never confirmed unseen** (AA-1355, contract 1.20, root ADR 0024
  decisions 7c, 7d and 12; no migration; notes `docs/implementation-notes/AA-1355-hold-kept-409.md`): Booking keeps
  the hold at the final price for its Pricing > Policy hours (48 by default, never past the DMC's stated price hold)
  and says until when (`FinalQuote.hold_kept_until`, read tolerantly by `contract_final`). The CRM keeps it in the
  line's `aa_final` (`hold_kept_until`, a time, not margin data) and the hold's `hold_expires_at`; the Bookings tab
  shows "AA holds this price until <time>; releasing the hold before then is free" (`AaSupplierNote`, agency
  timezone; "Held until" now shows the time too) and the builder row "AA holds this price until <time>."
  (`BuilderAaFinal`, from `GET /proposals/{id}/aa-final-quote`, which also carries the hold's `hold_expires_at`); both
  show the later of the kept time and the hold's end (`lib/aa.aaHeldUntil`: an extension can run the hold past it). **Zone (AA-1355, S307 finding):** every AA hold time (the builder header, the trip's builder rows "AA places
  held until", the Bookings tab) shows in the agency's zone (Settings > Pipeline, `tenant_settings.timezone`: the
  builder view's `agency_timezone`, the trip page's invoices read), else the browser's zone once hydrated, else UTC,
  always with its zone label (`components/useDisplayZone.ts`, `formatInstant`); before, the builder header printed UTC. A confirm that presented the hash from before AA's
  final price rose is refused by Booking with 409 `final_quote_changed` (nothing booked); the refresh path
  (`app/booking/refusal_apply.py`): the sync re-reads the hold at once, the line takes the final quote's hash and AA
  cost, keeps `held` (so "Confirm with AA" is offered again), shows "AA's price went up after its supplier confirmed,
  so AA did not confirm yet. The line now shows the new price: check it with your client, then confirm again."
  (`aa.result.final_quote_changed`), the other lines of the hold set (or the line when the re-read failed) get a
  `refresh`, and the trip owner gets the urgent `aa_price_rose` task ("AA's final price rose: tell the client, then
  confirm again"; not "AA could not confirm": nothing failed). An expired or released hold stays 410 `hold_expired`
  (Booking checks it before the rise), so this path only meets a live hold. Booking 1.20 also refuses a confirm with
  `supplier_not_confirmed` (line `waiting`, no due time) when a DMC's price hold lapsed before AA passed the price on,
  and an extension never runs past the DMC's price hold (409 `extend_limit`): both read as before here.
- **Data filter, both ways** (root `docs/architecture/data-standards/02-data-management.md`, "B2B data filter
  policy"): what the CRM sends AA (quote, hold, confirm requests) carries party size, ages, dates, room set-up and
  services, never a traveller's name, e-mail, phone, passport or address; what it reads from AA never carries a
  supplier net, AA's margin, the supplier's contact, notes or answer reference (the root contract field policy guards
  `booking.b2b.v1`; Booking's `tests/unit/test_b2b_data_filter.py` guards its answers). The service documents after AA
  confirms (vouchers) name the provider and its confirmation number for the traveller.

### A price option AA withdrew before a hold (AA-1466, booking.b2b.v1 1.26; S318 audit BK-06)

The agency picked one of a tour's AA price options (AA-1456, `aa_pax.price_option_ref`) and AA later stops offering it
(staff changed the tour's DMCs). Tech lead rule (S318): the quote never fails as a whole, the price never switches by
itself, AA never absorbs a difference. Decisions in `docs/implementation-notes/AA-1466.md`; code
`app/booking/repick.py`. No migration.

- **Read.** Booking prices nothing for the line: its quote answer lists it in `Quote.lines_to_repick` (reason
  `price_option_withdrawn`, the options the agency may pick now; `repick.read`, tolerant: opaque refs only, a
  malformed option dropped). A hold of the older quote is refused 409 `price_option_withdrawn`.
- **The line** keeps its price and quote (no money head), reads `aa_result_code` `price_option_withdrawn` (a line never
  quoted reads `failed`), `aa.price_option_withdrawn` true; `hold` is not offered (the route's 409 says why), `requote`
  and `release` stay. The next quote that prices the line clears it.
- **The agency is told**: the trip owner's bell `booking.aa_price_option_withdrawn`, once per withdrawal. The Bookings
  tab (`AaRepickNote`) lists the prices AA offers now (live `GET aa/products/{id}`, by short code, AA's default
  marked, the agency's own "from" price per person when its AA prices are readable) and says how to pick one: add the
  AA item again with that price, then release this line (a "change price" action on the line is a follow-up).
- Booking's other 1.26 refusal, `not_operable` (409 at a hold or a confirm: AA's can-operate check fails since the
  quote), reads as the line's result code ("AA can no longer run this tour as quoted. Ask AA.").
