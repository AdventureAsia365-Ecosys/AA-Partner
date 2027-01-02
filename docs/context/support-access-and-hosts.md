# AA support access, staff console and other hosts

> Detail page of [CONTEXT.md](../../CONTEXT.md): support access L2 and break-glass L3, the AA staff console, the installable app, the Academy host and the Dev seeder.
> Moved from CONTEXT.md on 15/12/2026 (AA-1353), unchanged except that relative links now start from this
> folder; edit it here and keep CONTEXT.md short.

## AA support access L2 + break-glass L3 (AA-971, CRM-13b)

Design v3 §4.8 (L2, L3), §2.3 "Support banner", S-04, WF-12; root ADR 0006b decision 6; crm-033.

- **Owner grant (L2)** (`app/support/grants.py`, `/crm/v1/support-access`): every role reads the state (the banner);
  the owner allows AA support for 1 to 7 days (default 1), read only, "show identity" off by default, and ends it any
  time ("End now": the grant is revoked and the live support session with it; the next staff read is 403). One live
  grant per agency; a grant's window and scope never change (end it, grant again). Web: Settings > Data and privacy >
  AA support access (`components/settings/SupportAccessView.tsx`) and the shell banner
  (`components/support/SupportBanner.tsx`: amber for support, red for emergency, not dismissible, [End now] for the
  owner on support only).
- **Staff side** (`app/support/sessions.py`, `app/routers/staff.py`): `crm-support` lists the agencies that allow
  support now and starts a session with a ticket (`SUP-1042` pattern; one staff member at a time per agency; the
  session ends with the grant or after 8 hours); `crm-ops` opens **break-glass (L3)** without a grant: a reason code
  (`security_incident`, `data_corruption`, `legal_request`, `owner_unreachable`, `service_outage`), a ticket, 15
  minutes to the setting `crm.staff_console.breakglass_max_minutes` (60 at most, the crm-033 CHECK; a longer request is
  422 `breakglass_minutes_over_max`, an open session keeps its end time), an active or locked agency, identity **never**
  shown (crm-033 CHECK: the in-app path has no MFA step-up and
  skips the owner's consent, so F1 names wait for the AWS-level role below). After the commit: the structlog warning
  `crm_breakglass_opened` (ids and codes) with the ops check `breakglass_opened` (one AA ops e-mail per session, S263;
  `breakglass_owner_not_mailed` when no owner could be mailed) and the AA
  system mail `breakglass_notice` to every active owner (`owner_notified_at` once sent). The owner cannot end an
  emergency session; it closes by itself.
- **Names and times (AA-1340)**: an agency or trip without a name reads as words with its short reference as a second
  detail, never as a piece of its id; staff times are in the viewer's own zone, labelled (`useDisplayZone(null)`,
  `components/LocalTime.tsx`; UTC until the page is live). Calendar dates carry no zone.
- **Reads** (`app/support/reads.py`, `support_tx()`): `GET /crm/staff/v1/agencies/{id}/overview | trips | trips/{trip}`;
  ids, codes, dates, the agency name, trips without their title; the party's display names only when a support
  session shows identity (one `reveal` event naming the travellers). One `support_read` event per call (a list names the ids
  shown). There is no export, send, role, integration or settings route on the staff class (unit test), and the reader
  role has no write privilege (crm-033 guard, integration test).
- **Audit**: actor kinds `support` / `breakglass` (the owner's access log filters "AA support" / "AA emergency
  access"); actions `support_grant`, `support_revoke`, `support_session_start`, `support_session_end`,
  `support_read`, `breakglass_open`, `breakglass_close`, `breakglass_owner_notice`, plus `reveal` and `decrypt`
  denials as usual.
- **Staff UI (AA-1019)**: `/staff/support` (agencies that allow support + start with a ticket; break-glass picker by
  name from `GET /crm/staff/v1/breakglass/agencies`, reason, ticket, minutes, a confirmation) and
  `/staff/support/<agency>[/trips/<trip>]` (amber / red banner with End session, overview, trips, the caller's
  sessions), section "AA staff console".
- **Not built here** (follow-ups): the AWS-level break-glass of design §4.8 L3 (IAM role `aa-crm-<env>-breakglass` with MFA and a
  `tenant_id` session tag; the KMS statement `CrmBreakGlassOneAgency` already waits for it in AA-CIS-Infra
  `crm_data.tf`; CloudTrail Decrypt copied into the agency audit).

## AA staff console (`web/app/staff`, AA-1019)

S-02 and S-04 for AA staff, on the agency host under `/staff`, signed in with the WORKFORCE `crm-staff` client (root
ADR 0006b decision 6). Decisions: `docs/implementation-notes/AA-1019.md`.

- **Own session** (`web/lib/staffSession.ts`): cookies `__Secure-aa_crm_staff_s` (Path `/staff`), `_r` and `_tx` (Path
  `/staff/auth`), sealed with `STAFF_SESSION_SECRET` (never the agency key, which the Content studio also holds) and the
  seal purposes `staff-*`; the access token must belong to the crm-staff client; the token's staff groups are kept for
  the pages. The agency session is never read on `/staff`, the staff session never on agency pages, `/bff` or `/auth`.
  Routes `/staff/auth/{sign-in,callback,refresh,sign-out}` (sign-out POST, same-origin only, ends the WORKFORCE
  managed-login session and leaves the agency session alone); `/staff/signed-out` (`?reason=failed|unavailable|no_group`).
  A WORKFORCE user without `crm-ops` / `crm-support` is signed out at the callback.
- **Gate** (`web/proxy.ts`): `/staff*` is decided before the agency rule and only by the staff session; no valid staff
  token -> `/staff/auth/refresh?next=`; the client host never serves `/staff`. The CSP `form-action` adds the WORKFORCE
  login domain on staff pages.
- **Staff BFF** (`web/lib/staffBff.ts`, `web/app/staff/bff/[...path]`): listed (method, path) pairs onto
  `/crm/staff/v1` only, each with its groups (403 `missing_group` before any upstream call), query parameters allow-listed
  per path, 8 KiB bodies, cross-site writes refused first. Every call, GET included, must be the console's own fetch:
  header `x-aa-staff-console: 1` (`web/lib/staffClient.ts`) and a `Sec-Fetch-Site` of `same-origin` when sent, else 403
  before any cookie is read — some staff GETs act (a release view is counted and audited, the manifest export is
  audited, S-04 reads are access-log lines) and the Lax staff cookie rides on navigations and same-site subresources.
  Server components call the same list (`web/lib/staffApi.ts`); the pages that count or audit on render (one release,
  one agency, one trip) show an "Open" step instead of reading when reached from another origin
  (`components/staff/OpenStep.tsx`, `Sec-Fetch-Site` cross-site / same-site).
- **Configuration** (task environment, AA-CIS-Infra `crm_web.tf`): `STAFF_COGNITO_DOMAIN`, `STAFF_COGNITO_CLIENT_ID`, and
  from the web secret `STAFF_COGNITO_CLIENT_SECRET` (`staff_cognito_client_secret`), `STAFF_SESSION_SECRET`
  (`staff_session_secret`). Any missing = the console says it is not set up; `/healthz` reports `staff_auth_configured`
  and the web post-deploy verify requires it. AA-1390: `STAFF_CIS_ADMIN_URL`, `STAFF_BOOKING_ADMIN_URL` (admin origins);
  one missing or malformed = that app is left out of Today and the Apps menu, its name is logged once
  (`crm_web_staff_peer_host_missing`), sign-in is unaffected.
- **Pages** (kit only: `app/_kit/local/StaffShell.tsx` over `PageFrame`, DataTable, Field controls, ConfirmModal; EN with
  VI in `web/lib/i18nStaff.ts`): `/staff` (Today, both groups), `/staff/ops`, `/staff/ops/<agency>/<trip>`, `/staff/assistant` (AA-704, `crm-ops`), `/staff/support`,
  `/staff/support/<agency>`, `/staff/support/<agency>/trips/<trip>` (sections above).
- **Today (AA-1340)**: `GET /crm/staff/v1/today` (`app/routers/staff_today.py`, `app/staff_today.py`; contract
  `crm.staff_today.v1`, the row shape of `crm.today.v1`): what waits on this person over every agency, counts, times and
  links only. A person gets the rows of their groups: `crm-ops` = `releases.missing` (leaving within 21 days with
  traveller details missing; late or due today on each agency's own calendar day), `extra_nights`,
  `releases.withdrawn` (the `crm.staff_console.board_past_days` look-back); `crm-support` = `support.waiting` (a live
  grant under which nobody has started); either group = `sessions.mine`. **One database call reads every
  agency** (`app/staff_counts.py`, `crm.staff_today_counts`, crm-116): SECURITY INVOKER, `crm_app` under RLS, one agency
  at a time, behind the gates of `ops_tx` / `staff_tx`; no tenant setting stays on the connection. `today_counts` in
  `app/ops_release/staff.py` and `app/support/sessions.py` add the rows up. The function has the `WHERE` text of the
  lists (`tests/unit/test_aa1340_counts_where.py`), so a count is the number of rows on its page (the lists stop at 200
  rows per agency, the counts do not); a list that changes its `WHERE` needs a new version of the function.
  `GET /ops-releases?view=missing|withdrawn` is the board of one row; `started` on `GET /support/agencies` tells which
  grants still wait. **No audit event**: only counts leave the agency, and the audited lists would otherwise write into
  every agency's access log on each landing. The log line `crm_staff_today` holds ms, agencies and rows, never a count.
  The page (`/staff`, `web/components/staff/StaffToday.tsx`, `web/lib/staffToday.ts`) reads it in the browser on open,
  Refresh and Retry, never by polling, and draws the kit `NeedsYouNow`; a failed or malformed answer is never "All
  clear". No link in it is prefetched: rendering the board or an agency page writes audit events. `/staff/ops?view=`
  names its filter from the board's answer (not the URL) and offers "Show all"; `/staff/ops#extra-nights` is the open
  requests; `/staff/support` puts the agencies nobody has started on first and lists the caller's live emergency
  sessions above the form.
- **CIS and Booking on Today, and the Apps menu (AA-1390, root ADR 0025 decision 6)**: `GET /crm/staff/v1/today/peers`
  (`app/routers/staff_today_peers.py`, `app/workqueue_peers.py`) asks both apps for the signed-in person's counts
  (`workqueue.counts.v1`) with the person's own verified `crm-staff` token: the STAFF guard keeps it on
  `request.state.workforce` after every check, for this class only; `Caller` still holds no token. It is sent to two
  fixed origins, without redirects, and never logged or cached. An answer is kept per person and sign-in (60 s), a last
  one is shown as old for up to 15 min, each app is asked once at a time per person. Five settings
  `crm.ops.workqueue.relay_*` (crm-NEXT_crm); off when the settings were never read or the last read failed, and outside
  dev / test / local until Phase B (`PHASE_B_LIVE`). The answer is 200 with one state per app, whatever the apps do.
  Web: `components/staff/StaffPeers.tsx` holds the one read per console load (Refresh and Retry read again, never
  polled), which starts after the CRM's own rows; `lib/peerRows.ts` turns it into rows, sources and the menu's totals
  (names and paths follow the workqueue registry, tested); `components/staff/StaffAppsMenu.tsx` is the menu. An unknown
  count is never 0: the row says "not available", the source "could not refresh", the menu "–". An app that answers
  `none` is left out. Links open the other app in a new tab. CIS and Booking show no CRM number: the CRM serves none yet.
- **Dev E2E staff user**: AA-CIS-Infra `tools/identity/crm_dev_identity.py e2e-staff` (root ADR 0006a A10c), synthetic
  agencies only and never the pilot agency, current or former (route classes table). AA-1086 G9: on Dev every agency
  is created synthetic, the pilot included, so `crm_entitlement_pull` clears `is_synthetic` for good the first time it
  sees the pilot marker, and `app.tenancy.E2E_SYNTHETIC_SQL` and the studio relay's `SYNTHETIC_AGENCY_SQL` both read
  `is_synthetic IS TRUE AND is_pilot IS NOT TRUE` (the marker CIS sets and the feed projects, crm-044).

## Installable agency app (CRM mobile Phase 0, AA-1386)

Root advisory `AA-Ecosys/docs/audits/2026-12-05-S305-mobile-app-advisory/` (web first, Web Push later, native only
through a measured gate). Findings and the go / no-go for Phase 1: [`docs/operations/mobile-phase0-findings.md`](../../docs/operations/mobile-phase0-findings.md).
Implementation notes: `docs/implementation-notes/AA-1386.md`.

- **Manifest** `GET /app.webmanifest` (partner host; public path in `lib/hosts.ts`, 404 on the client and academy
  hosts; `lib/agencyApp.ts`): "Adventure Asia Partner", `id` `/home`, `start_url` `/home?launch=app`, `scope` `/`,
  `display` `standalone`; icons `web/public/assets/app/agency-*.png` (the CRM mark, `tools/pwa/pwa_icons.py <dir> agency`).
- **Behind the preview switch**: `components/pwa/AgencyAppHead.tsx` (rendered in the `(crm)` layout) links the
  manifest and the iPhone tags only when `previewOn(me, "home.installable-app")`; off (the default), iPhone's "Add to
  Home Screen" makes a plain Safari bookmark and Android offers no install. No service worker yet: Phase 1 adds one for
  push only (no fetch handler, no cache).
- **Sign-in spike logs**: the start URL's `launch=app` survives the proxy -> `/auth/refresh` -> `/auth/sign-in` hops in
  `next`; the sign-in then prefixes the OAuth `state` with `a.` and logs `crm_web_sign_in_started {launch: "app"}`. The
  callback logs `crm_web_sign_in_done {launch: "app"}` on success, and every refused callback as
  `crm_web_sign_in_failed {code, launch}` (`provider_error`, `tx_missing`, `params_missing`, `state_mismatch`, or the
  token endpoint's code), `launch` read from the state Cognito returns. No person, e-mail or address in these lines.
- **Phone measurement**: `e2e/playwright.mobile.config.ts` + `e2e/mobile/` (on demand, never in CI; iPhone 13 and
  Pixel 7 profiles; taps, scroll depth, TTFB / FCP / LCP / longest interaction / CLS, tap targets, iOS zoom fields,
  off-screen elements, screenshots and the report baselines into the gitignored `e2e/results/mobile/<run>/`).
- **Bell on a phone**: when the right-aligned bell panel would leave the screen (the bell is not the right-most button),
  it is fixed to the screen with 16 px margins (`lib/bell.ts` `bellPanelPlacement`).

## AA Academy host (`web/app/academy`, `web/app/verify`, AA-1105)

Root ADR 0022 decisions 2 and 6 (D17): one learner front door on its own host `academy.<zone>` (Dev
`academy.lumiguides.it.com`), a second alias of the agency distribution whose ALB rule `crm_academy_default` (AA-CIS-Infra
`academy_edge.tf`) sends every path to this web. The pages talk only to the CIS learning API `learn.http.v1` (root
`docs/contracts/`), never to the CRM API. Decisions: `docs/implementation-notes/AA-1105.md`.

- **Host isolation** (`web/lib/hosts.ts`, `web/proxy.ts`): `WEB_ACADEMY_HOSTS` makes the host kind `academy`, checked
  first; there only `/academy/*`, `/verify/<code>`, `/prefs/locale` and static files are served (`/` goes to
  `/academy`), every agency, studio, staff-console, client or `/crm/*` path is 404; `/academy` and `/verify` are 404 on
  the partner and client hosts (served on localhost in local / test).
- **Own session** (`web/lib/academySession.ts`): cookies `__Secure-aa_academy_s` (Path `/academy`), `_r` and `_tx`
  (Path `/academy/auth`), host-only on the academy host, sealed with `ACADEMY_SESSION_SECRET` (never the agency or the
  staff key) under the seal purposes `academy-*`; the access token must belong to the WORKFORCE `academy-web` client.
  Routes `/academy/auth/{sign-in,callback,refresh,sign-out}` and `/academy/signed-out`. No group is required: CIS
  decides who is a learner (403 `not_a_learner`), and the pages say so.
- **Reads and BFF**: server components read `/learn/v1/*` of `CIS_API_URL` with the session token
  (`web/lib/academyApi.ts`); the browser calls `/academy/bff/<path>` (`web/lib/academyBff.ts`: the learner routes only,
  `lang` the only query, header `x-aa-academy: 1` on every call, cross-site writes refused first). Captions are proxied
  from the academy origin (`/academy/captions/<lesson>/<lang>`: fresh presigned URLs, S3 hosts only, WebVTT only); the
  video plays straight from S3.
- **Public verify page** `/verify/<code>`: no sign-in, no Referer, not indexed; the web limits its own visitors
  (`web/lib/academyVerify.ts`, per CloudFront viewer address) with the CIS setting
  `cis.learn.verify_visitor_requests_per_minute` as CIS reports it in `X-Learn-Visitor-Limit` on every verify answer
  (contract `learn.http.v1` 1.1; CIS clamps it below its per-address limit `cis.learn.verify_requests_per_minute`, which
  all the web's visitors share); until CIS has said it, one call per visitor per minute and none while one is in flight.
- **Pages** (kit only: `app/_kit/local/AcademyShell.tsx` over `PageFrame`; EN with VI in `web/lib/i18nAcademy.ts`):
  catalogue `/academy`, module, lesson reader (cited sources, video, progress), module and final quiz (started on
  click, graded on the server), spaced review (ts-fsrs in the browser), certificates with a share link.
- **Configuration** (AA-CIS-Infra `crm_web.tf`): `WEB_ACADEMY_HOSTS`, `ACADEMY_COGNITO_DOMAIN`,
  `ACADEMY_COGNITO_CLIENT_ID`, and from the web secret `ACADEMY_COGNITO_CLIENT_SECRET`, `ACADEMY_SESSION_SECRET`; with
  `CIS_API_URL`. `/healthz` reports `academy_auth_configured` and the web post-deploy verify requires it.

## Dev seeder (`api/app/seed/`, AA-935)

`python -m app.seed` inside the API container (ECS Exec on `aa-crm-dev-api`; it has the `crm_app` DSN): DRY RUN by
default (reads state, writes nothing), `--apply` creates or converges the synthetic agencies of
`app/seed/catalogue.py` (fixed UUIDv5 ids, one with a Vietnamese name, default locales vi-VN / en-AU / en-US; AA-1086
G1: plus the pilot rehearsal agency `pilot-rehearsal-01`, owner + agent, whose id is the one AA-CIS-App's
`e2e_fixtures rehearsal-tenant` provisions the CIS tenant under, root `docs/ops/runbooks/pilot-rehearsal.md`) and the
members given as `--member KEY:ROLE:SUB` (the subjects the AA-CIS-Infra e2e user script prints; issuer = partner pool;
no EXTERNAL fallback since AA-979 P2b, `--issuer` otherwise). Faker EN/VI travellers (`app/seed/travellers.py`,
deterministic, NFC, `.invalid` e-mail) are
generated and counted. AA-936: `--apply` makes sure each agency has the inquiry form `Website (synthetic)` (its
public key is printed); `--apply --travellers` stores the travellers as Stage 1 inquiries through
`app.intake.public.store_submission` (encrypted submission + `crm_intake_process` job, idempotent per traveller),
so they reach `crm.traveler` only through `app.vault` (needs the key provider). Refuses to run
outside `dev` / `test` / `local`. Output: one JSON line per agency, ids, labels and counts only.
