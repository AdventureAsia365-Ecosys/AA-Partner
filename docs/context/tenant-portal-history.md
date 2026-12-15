# Tenant portal (history)

> Detail page of [CONTEXT.md](../../CONTEXT.md): how the tenant portal moved here and into the agency app.
> Moved from CONTEXT.md on 15/12/2026 (AA-1353), unchanged except that relative links now start from this
> folder; edit it here and keep CONTEXT.md short.

## Tenant portal (`portal/`, AA-979 CRM-P2a) — history

**Retired in AA-1036 R3 slice 2.** The studio code lives in `web/` since slice 1 (section "One agency app"): the
`portal/app/portal/**` pages are `web/app/(studio)/portal/**`, `portal/app/_kit/local/` is
`web/app/_kit/local/studio/`, the BFF keeps its `/api/*` paths under `web/app/api/`, the studio helpers are in
`web/lib/studio/`, the draft legal pages are `/legal/partner-terms` and `/legal/privacy`. `portal/`, its CI jobs, its
deploy and the Fargate service `aa-crm-dev-portal` are deleted. The text below describes the separate app as it was;
read its `portal/...` paths through that map.

The Content studio of the tenant agencies, moved here from AA-CIS-App (`portal/`, AA-885) with its history (root ADR
0010 §6, stage P2a: `git log --follow` reaches the pre-split CIS commits; the trailer `Imported-from:` names each
original CIS commit). P2a moves the code only:

- **Host and deploy**: the Fargate service `aa-crm-dev-portal` on the agency host `portal.lumiguides.it.com`, shared
  with the CRM web (P2b, below). The Vercel project of P2a (`aa-cis-portal`) was the rollback target of the cutover and
  was deleted at the P2b clean-up (AA-979 §4.5) with its workflow, `portal/vercel.json`, the root `.vercelignore` and the
  repo values `VERCEL_PORTAL_PROJECT_ID`, `VERCEL_PORTAL_BYPASS_SECRET`, `VERCEL_TOKEN`, `E2E_TENANT_API_KEY`. There are
  no portal PR previews: Portal Build and Portal Docker Build Check are the pre-merge checks, the Fargate smoke the
  post-deploy one.
- **Sign-in**: the partner pool (MFA) through the CRM web on the same host, exchanged at CIS for a short studio token
  (P2b, below). The people-facing API-key sign-in (`/tenant-login`, BFF `portal/app/api/auth/tenant-login`, CIS
  `POST /auth/tenant-login` with `client: "portal"`, unmetered, AA-760) is OFF unless `PORTAL_API_KEY_SIGNIN=true`
  (a local studio only): `/tenant-login` answers 308 to the web's sign-in with `next=/portal/dashboard`, the BFF 404.
  Tenant API keys were removed in AA-1036 R3 slice 3 (section "One agency app"). The studio token lives in the host-only cookie `cis_tenant_token`; the gate is
  `portal/proxy.ts` (tenant only).
- **Business logic stays in the CIS API** (ADR 0010 §7): the portal is a client of CIS `/v1/*` and `/auth/*` through
  its BFF (`portal/app/api/tenant/[...path]`, cross-site writes refused first, AA-911). It never reads the `crm`
  schema or calls `/crm/*`; the sidebar only links the CRM home, same origin `/` (`NEXT_PUBLIC_CRM_URL` overrides).
- **UI kit** (AA-994 S2a, root ADR 0016): `portal/app/_kit/core/` is a byte copy of AA-CIS-App
  `frontend/app/_kit/core/` (full profile), written only by the root `tools/kit/kit-sync.sh portal` and pinned by
  `portal/kit.lock.json`; never edit it here (edit the CIS core, merge, then sync). `portal/app/_kit/local/` holds the
  portal's own parts: `api.ts` (the fetch helpers, portal-owned since the CIS file of that name is CIS-local), the theme
  binding (key `cis_theme`) and the portal shell (`PortalShell`, `PortalSidebar`, `PortalTopbar`, `PortalBottomNav`,
  `PortalCommandPalette`, `SessionWatch`, `portalNav`, `useShellData`; moved from `app/portal/_shell`).
  `portal/app/_kit/index.ts` is the portal's barrel. The `--aa-*` palette is `core/tokens.css`, imported by
  `globals.css`; no other CSS file may define an `--aa-*` variable. Portal Build checks integrity and provenance (as
  in the CRM web). `portal/lib/{sameOrigin,crossSiteGuard,bffPath,proxyResponse}.ts` stay byte copies of AA-CIS-App
  `frontend/lib/` (CI "Vendored CIS copies", `PORTAL_COPIES`).
- **Guards**: `api/tests/unit/test_portal_guards.py` (no admin secret or staff session in `portal/`, tenant-only gate,
  security headers, the 308 map of the old slugs, draft legal pages outside the gate, muted-text contrast, the
  unmetered portal session, cross-site write refusal, lockfile tracked, deploy on `portal/**` only).
- **Smoke**: `e2e/smoke-portal/` with `e2e/playwright.portal.config.ts` (host checks always; logged-in pages after
  `auth.setup.ts` signs the e2e studio user in through the partner pool with its authenticator code, secrets
  `E2EPORTALEMAIL` / `E2EPORTALPASSWORD` / `E2EPORTALTOTP`: a synthetic partner identity with a Content studio
  membership on the E2E tenant). `ui-smoke-portal.yml` always checks the Fargate studio and takes `resolve_via` and
  `require_tenant_login` on dispatch and on call; the Fargate deploy calls it with the sign-in required (AA-993 V3).
  A local run sets `PORTAL_TARGET` empty and signs in with the same partner-pool values (AA-1036: no API-key path).
- **Account pages (AA-761)**: Billing = plan card, rewrite meter (used / quota and reset date from CIS `GET /v1/quota`,
  overage so far from `GET /v1/billing`) and an invoices empty state (CIS stores no invoices yet). AA-1116 (option B,
  contract 1.9): the plan prices, the amount due (the CIS `quote.monthly_total`) and the Dashboard spend tiles are shown
  in the agency's `billing_currency` (`web/lib/studio/billingMoney.ts`: VND whole with ₫, USD with $, never a literal
  "$"); the rewrite overage stays USD (a VND agency sees it apart). AA-1191: CIS serves the currency the agency is
  billed in now, USD while VND is not enabled, so the studio shows no VND then. AA-1370 (launch pricing, contract
  1.13): while CIS serves the plan fees as reference prices only (`quote.launch_free`, CIS setting
  `cis.billing.plan_fees_mode`), the bill card keeps every line at its reference price, adds a "Free at launch" row
  with the waived amount as a minus (subtotal − discount − waived = the 0 total, S303) and a 0 total with no yearly
  price, and the plan card, the Dashboard plan fee and "Compare plans" say "reference
  price · free at launch"; any overage CIS reports still counts in the amount due, as before; Activity = kit
  DataTable with server paging over CIS `GET /v1/account/activity` (type and UTC-date filters) and a CSV export of the
  whole filtered set (`GET /v1/account/activity/export`); Integrations = each channel's health and test (Publish only
  shows a summary that links here; the API key card went with the tenant API keys, AA-1036). Pure helpers in `portal/lib/account.ts`, tested by `npm test` (node --test, in Portal Build).
- **Put back online (AA-1039 option A, S275)**: when AA serves a retired tour again, a WordPress page the retirement
  moved to draft stays in draft until the tenant clicks. Publish (`/portal/content/publish#put-back`) shows
  "Pages to put back online" (`PutBackList`, CIS `GET /v1/publish-log/put-back`; hidden when empty or refused), and the
  bell's `tour.pages_to_put_back` row lists the same pages (`PutBackNote`); each "Put back online" sends one CIS
  `POST /v1/publish-log/{publish_id}/put-back` (`putBackApi.ts`) and shows the outcome: online again, already online,
  or changed on WordPress and left as is. Nothing is published without that click.
- **Posts about tours no longer offered (AA-1039 follow-up, tech lead decision S276; root ADR 0019 d20 amended)**: when
  AA retires a tour, nothing changes on the agency's site by default. Publish (`/portal/content/publish#retired-pages`)
  shows "Posts about tours no longer offered" (`RetiredPagesList`, CIS `GET /v1/publish-log/retired-pages`; hidden when
  empty or refused): each WordPress page has one "Move to draft" (CIS `POST /v1/publish-log/{publish_id}/move-to-draft`,
  `retiredPagesApi.ts`; a repeat click answers "already a draft"), a Facebook post says to edit it on Facebook. The
  bell's `tour.pages_to_review` row lists the same WordPress pages with the same button (`ReviewPagesNote`, its own EN /
  VI sentence). Account › Settings has the owner-only opt-in "Automatically move posts about a discontinued tour to
  draft" after N days (`TourRetirementSettingsCard`, CIS `GET` / `PATCH /v1/account/tour-retirement`, 1-30 days,
  default 7, off by default; hidden when the read fails); a page of an opted-in agency shows its draft date. A page
  drafted either way is put back with "Put back online" after a restore.
- **Marketplace (AA-671)**: one page at `/portal/tours` for the tours a tenant can pick and the tours it picked (was
  two pages, Browse Tours and Tour overview). View "All tours" (default): CIS `GET /v1/tours/pool` as a card grid with
  server paging and filters (name, country, length; newest first, "New" for the last 14 days), the kit Drawer for one
  tour and the (bulk) rewrite with the Billing quota note (`lib/tours.ts` `rewriteQuotaNote` over `usageMeter`). View
  "In my catalog" (`?view=mine`): CIS `GET /v1/marketplace` (price, status, version); a card opens the tour in My Tours.
  AA-1029: the "All tours" card and drawer show AA-Booking's "from" price (contract `price.from.v1`, the pool row's
  `from_price`, read by CIS) as "From US$X per person" with the caveat "Suggested retail (RRP) for 2 travellers, not
  your agency's price" (AA-1188, D10); AA-1188: "In my catalog" shows the same line from the rollup's `from_price`, and
  every view shows "Price on request" when a tour has no from price; the source price text `price_raw` is never shown
  as a price (root ADR 0005 d7) and CIS no longer sends it to an agency (AA-1188, DB-01). AA-Partner reads no `booking.*` itself.
  `/portal/tours/marketplace` and `/portal/marketplace` answer 308 to `?view=mine`. Activity / intensity filters wait
  for the CIS pool API to expose them (implementation notes AA-671).
- **Agency approval for the TripPlanner site (AA-1372, root ADR 0019 d10 S303 amendment)**: AI-written tour text goes
  live on the agency's TripPlanner site only after the agency approves it, unless an AA administrator switched the CIS
  setting `cis.content.t2_requires_agency_approval` off for that agency (default on; CIS 521 applies the rule in the
  database). My Tours shows, per version, the site state CIS computes (`site_state` / `site_reason` on
  `GET /v1/tours/my-versions` and `/v1/tours/versions/{id}`; `lib/studio/siteState.ts`, `_components/SiteState.tsx`):
  "Live on my site", "Waiting for my approval" or "Not on my site" with the reason, in place of "Ready" in the status
  column; the drawer's "My TripPlanner site" panel offers "Show on my site" (asks first; waits for unsaved edits to be
  saved) and "Reject" (CIS `PATCH /v1/tours/versions/{id}` action approve / reject) to the owner and editors only (a
  viewer reads a note; CIS answers 403 `studio_role_forbidden`, 409 `version_not_ready` on a version not ready for the
  site: still being written, failed, or held by AA's checks, which CIS never tells the agency). Only text AA's checks
  cleared can wait for approval: approval adds the agency's step after AA's QA, never instead of it. TripPlanner caches
  its catalogue reads for up to 30 minutes, so a decision reaches the public site within 30 minutes (the toasts and the
  confirm say so). The dashboard's My Tours line counts the tours waiting for approval. No state from CIS = the work
  status alone, no buttons.
- **The AA-CIS-App copy** of `portal/` was deleted at the P2b clean-up (a CIS guard keeps it gone). Portal changes are
  made here only.
- **P2b (AA-979, prepared S252; `portal.` cut over to Fargate in S253, 27/10/2026)**: the studio runs as the
  Fargate service `aa-crm-dev-portal` (`portal/Dockerfile`: standalone, Next assets under `/portal-assets/`, `/healthz`, the same body
  at `/api/healthz` for the post-deploy verify; deploy
  `.github/workflows/deploy-portal-dev.yml`, CI "Portal Docker Build Check") behind the agency host `portal.` (AA-CIS-Infra
  `crm_agency_edge.tf`: its own CloudFront distribution; the ALB sends `/portal*`, `/api/*`, `/tenant-login*`, `/terms`,
  `/privacy`, `/assets/*` to the studio, `/crm*` to the API, everything else to the CRM web). The cutover switch is the
  `portal.` CNAME only (`crm_agency_live`). Configuration (`portal/lib/config.ts`): `PORTAL_HOSTS` (Host guard),
  `PORTAL_PUBLIC_ORIGIN` (redirects and the write guard `portal/lib/writeGuard.ts`, never the bind address),
  `PORTAL_API_KEY_SIGNIN` (off; on only for a local studio), `WEB_SESSION_SECRET` (the CRM web's session key), `API_URL`,
  `SENTRY_DSN`. **Sign-in** (`portal/proxy.ts`, `portal/lib/tenantSession.ts`): the CRM web's partner session (its sealed cookie, read only: `portal/lib/session.ts` and
  `seal.ts` are byte copies of `web/lib/`, guarded by `test_portal_guards.py`) is exchanged at CIS `POST
  /auth/tenant-session` for a tenant JWT of at most 15 minutes in the same `cis_*` cookies; several studios ->
  `/portal-access/select`, none -> `/portal-access/none` (both show the CRM sign-in, read live from the web's
  `GET /bff/identity` on the same origin, always 200, and Adventure Asia's address only labelled as a contact, AA-1025 S264); no
  session -> the web's `/auth/refresh`. The BFF renews an
  expiring exchanged token itself and answers 401 + `x-aa-session: expired` when it cannot (the shell reloads once).
  One sign-out: the studio clears its cookies, then posts the web's `/auth/sign-out`. The studio cookies are bound to
  the partner sign-in they were exchanged for (`cis_partner_ref` = 16 hex of SHA-256 `iss|sub`, AA-1025 S264): the
  gate and the BFF never use a studio token made for another person than the CRM web's live session (exchange again,
  without the old agency choice), so a second sign-in on the same browser never sees the previous person's studio. Sentry (`instrumentation*.ts`):
  only with a DSN, no PII. **Clean-up (AA-979 §4.5, S256)**: API-key sign-in off, Vercel deleted, the CIS copy deleted,
  `partner-dev.` answers 301 to `portal.` except `/crm/*` (AA-CIS-Infra CloudFront Function), the CRM API's join-link
  and mail OAuth origins on `portal.`.
