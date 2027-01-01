# Web and the one agency app

> Detail page of [CONTEXT.md](../../CONTEXT.md): the Next.js agency web, its BFF and host routing, and the one agency app.
> Moved from CONTEXT.md on 15/12/2026 (AA-1353), unchanged except that relative links now start from this
> folder; edit it here and keep CONTEXT.md short.

## Web (`web/`, AA-935)

- **Hosts** (`web/lib/hosts.ts`, `web/proxy.ts`): the partner host serves the agency app; the client host
  (`WEB_CLIENT_HOSTS`, later `go-dev.`) serves `/c/*` and `/trip/*` only (both 404 on the partner host); any other
  Host is 404; `/healthz` answers any Host (the ALB health check sends the task IP). Cookies are host-only, so the two
  hosts never share a session.
- **Security headers** (AA-885; AA-1111 S284 after the ZAP baseline, `web/lib/securityHeaders.ts`):
  `next.config.ts` sends HSTS (two years, sub-domains, no preload), `nosniff`, `Referrer-Policy`, `X-Frame-Options:
  DENY`, `Permissions-Policy`, `Cross-Origin-Opener-Policy: same-origin` on every path. `web/proxy.ts` sends the full
  CSP on every response it handles, 404s and sign-in redirects included: `frame-ancestors` first (`'none'`, or a
  form's allowed origins on `/c/f/<key>`), `default-src 'self'`, scripts only with a per-request nonce
  (`nonceFor(request)`, `'strict-dynamic'`, no `'unsafe-inline'` for scripts), `style-src` keeps `'unsafe-inline'`
  (kit inline styles), images and media from any https host (academy videos play from presigned S3 URLs),
  `connect-src` self + the Sentry DSN origin, `form-action` self + the managed-login domain of the host. The nonce
  reaches the page as `x-nonce` (`app/layout.tsx` restore scripts) and in the request CSP (Next's own scripts). The
  paths the proxy skips (`/_next/*`, `/favicon.ico`, the mail import upload) get the policy without a nonce from
  `next.config.ts`.
- **JSON answers name their charset** (S294 hardening, `web/lib/jsonResponse.ts`): every JSON answer the web builds
  (route handlers, `lib/respond.ts` `json()`, the studio 401, the cross-site refusal set in `lib/writeGuard.ts` because
  `lib/crossSiteGuard.ts` is a vendored copy) uses `jsonInit()`, so it says `application/json; charset=utf-8`, like
  the API. The BFF proxies pass the upstream content type through unchanged. `web/tests/jsonResponse.test.ts` refuses a
  new `NextResponse.json` / `Response.json` in `app/` or `lib/` without `jsonInit`.
- **Client host is white-label** (AA-1129 P5): the inquiry form `/c/f/<key>` shows the agency's name as the brand
  mark and tab title; an unknown key answers HTTP 404 (`app/c/f/[publicKey]/not-found.tsx`); the visitor switches EN /
  VI with `?lang=` for that visit (the client host has no `/prefs`); an agency with no privacy link gets a short
  fallback line on what the details are for. The client host 404 has no brand mark and no Home link (the host has no
  home page) and its default tab title is neutral (root `generateMetadata` by `x-aa-host-kind`). The trip page turns a
  "Day N — title" line into a day heading (`lib/tripPage.ts` `dayBlock`). AA-1129 follow-up (S285): `/c` has no
  catch-all placeholder any more (it answered 200 with the partner brand), so an unknown `/c/<path>` is a real 404 on
  that page; any other path of the client host is rewritten by `proxy.ts` to `CLIENT_NOT_FOUND_PATH` (`/c/_not-found`,
  served by no route), so it renders the same neutral 404 page with HTTP 404 instead of a plain-text "Not Found".
- **Book now on the trip page** (AA-1072): a link with an agency's inquiry form key (`/trip/<tourId>?f=<key>[&p=<AA tour
  key>]`) shows that agency's booking widget (`web/components/booking/BookNowWidget.tsx`, `web/lib/bookNow.ts`; words
  EN by default, VI by the visitor's cookie, `web/lib/i18nBookNow.ts`) instead of the AA contact button; section "Book
  now and online payment".
- **Trip page** (AA-979 P2b §4.3, `web/app/trip/[tourId]`, `web/lib/tripPage.ts`): the public AA tour page moved from
  the CIS admin host (which answers 307 to it). Server side it reads CIS's public `GET <CIS_API_URL>/v1/trip/{id}`
  (no token; CIS stamps `url_alive` for its T10 gate): CIS 301 (superseded version) -> 308 to `/trip/<current id>`,
  410 / 404 -> not-found page, a CIS fault or an unset `CIS_API_URL` -> 500. Indexable (page metadata overrides the
  root `noindex`; `public/robots.txt` allows `/trip/` only). Next data cache 1 h.
  **The agency's version** (AA-1486, root ADR 0019 d10; `web/lib/tripText.ts`): a link with `?f=<form key>` whose
  agency has a publishable text of the page's tour shows the agency's name in the header, its title, text and search
  fields, the AI mark of that text, and `noindex, follow`. No text, an unknown or disabled key, or any fault = AA's page
  under AA's name; the two are never mixed. The tour asked for is the page's own catalogue key, never the link's `p=`.
  Both redirects (current version, lower-case id) keep a valid `f` and `p` and drop every other parameter
  (`tripPath`).
  AA-1033: under the AI-written summary, highlights and itinerary it shows the kit `AiNotice` traveller line
  (English; "may contain mistakes … confirmed in your official quote").
  **AA-979 P2b window**: the agency host `portal.` is a partner host too (`WEB_PARTNER_HOSTS` lists both
  `partner-dev.` and `portal.`), and each partner host answers with its OWN public origin (`lib/config.ts`
  `forHost` / `requestConfig`): redirects, the OAuth redirect / logout URIs and the same-origin write guard stay on
  the host the person is on, so the DNS cutover of `portal.` needs no web or API change. `WEB_PUBLIC_ORIGIN` is the
  fallback for any other Host. On `portal.` the Content studio link is the same-origin `/portal/dashboard`, a person
  with no CRM agency goes straight to it (a Content-studio-only member), and sign-out also expires the studio's
  `cis_*` cookies (`lib/studioCookies.ts`): one host, one sign-in, one sign-out.
- **Sign-in**: Cognito managed login, authorization code + PKCE, confidential client: the partner pool's `partner-web`
  client (MFA required) once AA-CIS-Infra `crm_partner_signin_enabled` is on, the EXTERNAL `cis-portal` client before
  (design v3 Fix C10). The web reads the domain and client from its environment only. The portal itself still signs in with its tenant API key, so there is no
  shared session until AA-979 P2b (design-final §4.4).
- **Server session** (`web/lib/session.ts`, `web/lib/seal.ts`): sealed (AES-256-GCM, HKDF key per purpose) httpOnly
  cookies `__Host-aa_crm_s` (access token, identity, agency picked) and `__Secure-aa_crm_r` (refresh token, Path
  `/auth` only); no token reaches page JavaScript. The proxy sends a page without a valid access token to
  `/auth/refresh`, which renews it or falls back to sign-in.
- **Ended sessions** (AA-1399, `web/lib/reauth.ts`, api `app.session_revocation.refuse_revoked`): an authenticator reset by the
  owner or AA support records the person in `crm.session_revocation` (crm-102, per `(iss, sub)`, every agency) besides
  Cognito's global sign-out; `tenant_tx()` and the memberships lookup refuse a token whose `auth_time` is before it
  (401 `session_revoked`; no `auth_time`, or no Cognito session id `sid`, = refused once a revocation exists). S311:
  Cognito stamps a token it issues silently from a managed-login session with a fresh `auth_time`, so AA-CIS-Infra
  turned on Cognito session management on the partner pool: the reset's global sign-out also ends the managed-login
  session in every browser, and `partner-web` never answers silently from one (SSO reuse 0 minutes), so every CRM
  sign-in asks for the password and the authenticator and `auth_time` is always a real sign-in; tokens carry `sid`,
  and a token without it means session tracking is off (fail closed). The web clears its session cookies and
  sets the sealed marker `__Secure-aa_crm_reauth` (Path `/auth`) when the BFF gets that answer, when Cognito refuses a
  refresh token, or when `/auth/refresh?revoked=1` (sent by the server pages: `crmContext`, `/start`,
  `/select-agency`) renews into the same refusal (then it also revokes the refresh token). `/auth/sign-in` with the
  marker asks managed login for `prompt=login` (kept as a request; the server-side guarantee is the Cognito session
  configuration above) and `login_hint` (the person's own e-mail); the callback drops it. A
  first sign-in is unchanged. Not covered: the Content studio's CIS API, which checks partner tokens itself (an access
  token lives at most 30 minutes there).
- **Your password** (AA-1276, root ADR 0006f, the partner-pool form of ADR 0006d;
  `docs/implementation-notes/AA-1276.md`): Settings > Your password (`/settings/password`, every role) lets a member
  change their own password. "Confirm it's you" (`GET /auth/password/start`) starts a step-up sign-in: code + PKCE,
  `prompt=login`, scope `openid email profile aws.cognito.signin.user.admin` (AA-CIS-Infra lets the `partner-web` client
  hand it out); the sealed attempt carries `p: "password"` and its start time `t`, and its OAuth state starts with
  `pw.`. `/auth/callback` accepts it only with the scope, the same `sub` as the live everyday session and an `auth_time`
  at most 5 minutes old and not before `t` (60 s clock skew; `prompt=login` is only a request) and a Cognito session
  id `sid` (AA-1399: without session tracking a silent managed-login answer carries a fresh `auth_time`;
  `session_untracked`), and keeps the tokens
  only in two sealed cookies, `__Secure-aa_crm_pw` (access token) and `__Secure-aa_crm_pwr` (refresh token, AA-1397:
  sealed together they made a 4,470-byte cookie that Chrome drops, limit 4,096) (httpOnly, SameSite=Strict, Path
  `/auth/password`, at most 15 minutes); a step-up whose cookie would pass 4,000 bytes is refused (`cookie_too_large`,
  logged with the cookie sizes; the `ok` line carries them too). It never replaces the everyday session and revokes the
  tokens of a refused step-up. Every refused step-up (Cognito's
  `error` such as `invalid_scope`, a missing or expired attempt recognised by the `pw.` state, a state mismatch, a
  refused token) goes back to `/settings/password?confirm=failed` with the everyday session kept. An everyday sign-in
  whose token carries the scope is refused. `POST /auth/password/change` (same origin, session with an agency picked
  (409 `agency_needed`) + step-up of the same person) refuses the same password (400 `password_same`) and one of the
  3,000 most common passwords of 14+ characters (422 `password_common`, `web/lib/commonPasswords.ts`, list generated by
  `web/scripts/build-common-passwords.mjs` from SecLists, stored as SHA-256 prefixes), then calls Cognito
  `ChangePassword` with the step-up token (the endpoint is the token issuer's region): 400 `wrong_password`, 422
  `password_rejected`, 429 `try_later`, 401 `confirm_again`, 502 `unavailable`. A change revokes the step-up; "Done"
  (`POST /auth/password/end`) too. `GET /auth/password/status` answers `{confirmed, expiresAt}` only. Each decided
  attempt is one agency audit row `password_change` (`allowed`, or `denied` with the outcome as reason; `POST
  /crm/v1/audit/password-change`, server-only BFF route, exempt from a lapsed plan like `audit/sign-in`, since
  `/auth/password/*` stays open then) and one log line `crm_web_password_change` with the outcome only: never a
  password. The pool requires MFA, so a step-up token can never leave a password-only sign-in. Sign-out also expires the
  step-up cookie but cannot revoke its refresh token (the cookie is sent only to `/auth/password`): it stays valid in
  Cognito until its own expiry, unusable without the server's sealing key.
- **First password on the join page** (AA-1276 S311, root ADR 0006f amendment A1; setting `WEB_FIRST_PASSWORD_CHECK`,
  on unless `"false"`, plus the Region ECS sets in `AWS_REGION`): a new account's claim answer is not shown; the
  invitation page asks "Choose your password" (twice). `POST /join/password` (public, same origin) refuses two
  different fields, under 14 characters and a common password (422 `password_common`) without calling Cognito, then
  calls the public Cognito API with the sealed one-time password (`InitiateAuth` `USER_AUTH` + `PASSWORD` +
  `SECRET_HASH`, `RespondToAuthChallenge` `NEW_PASSWORD_REQUIRED`; Cognito answers `MFA_SETUP`, whose session is
  dropped: no token, no `Admin*` call) and reseals the claim cookie without the one-time password, marked "password
  set". "Continue to sign in" is `GET /join/sign-in` (managed login with `login_hint`, back to `/join/accept`), where
  the person types the chosen password and sets up the authenticator. 410 `temporary_expired`, 422
  `password_rejected`, 429 `try_later`, 502 `unavailable`; a second submit answers `already_set`. One log line
  `crm_web_first_password` with the outcome only (`web/lib/firstPassword.ts`). Setting off = the one-time password
  page, as before.
- **Own "Forgot password" page** (AA-1276 S311 slice 2, root ADR 0006f amendment A2; setting `WEB_OWN_PASSWORD_RESET`,
  on unless `"false"`, plus the Region): `/auth/forgot` (public, `?next=` kept for the sign-in after) instead of managed
  login's reset page; every "Forgot your password?" (join page, signed-out page, `/auth/sign-in?forgot=1`) leads there.
  `POST /auth/forgot/code` `{email}`: the throttle, first per visitor in the web (keyed on the browser's
  `CloudFront-Viewer-Address`, IPv6 per /64, in each web task's memory; the limit is the setting
  `crm.rate.password_reset_per_ip_per_hour`, which the API states in the `X-CRM-Reset-Visitor-Limit` header of every
  throttle answer: behind the web's NAT the API sees every visitor as one address, so it counts none), then the CRM API
  `POST /crm/public/v1/password-reset/attempt` (step + the SHA-256 of the lower-cased address, never the address; per
  address per step per hour, setting `crm.rate.password_reset_per_address_per_hour`, crm-106; 429 = `try_later`, an
  outage fails closed), then Cognito `ForgotPassword` with `SECRET_HASH`: every Cognito refusal of this
  step answers `sent` like a success (no account enumeration; one Cognito call on every path past the throttle).
  `POST /auth/forgot/confirm` `{email, code, password, repeat}`: a malformed code, two different fields, under 14
  characters and a common password are refused first (no throttle slot, no Cognito call), then the throttle, then
  `ConfirmForgotPassword`: 422 `code_wrong` (also an unknown address), `code_expired`, `password_rejected`, 429
  `try_later`, 502 `unavailable`. No cookie, no token: the page then offers "Sign in" (managed login, password and
  authenticator). A strength meter (display only, `lib/passwordStrength.ts`) under the new password here and on the
  join page. One log line `crm_web_password_reset` (step, outcome, and Cognito's error type when a code request was
  answered `sent` anyway). Setting off = managed login's page, as before. Residual: managed login's own "Forgot your
  password?" link stays (it cannot be hidden or pointed elsewhere; disabling self-service recovery would also refuse
  the API `ForgotPassword`), and it sets a password without the list (`lib/passwordReset.ts`).
- **Authenticator reset** (AA-1397, root ADR 0006b amendment A2; `docs/operations/member-account-recovery.md`):
  (a) Settings > Your password "Replace my authenticator app" (`POST /auth/password/authenticator`, same origin,
  agency picked, live step-up of the same person; `lib/authenticatorReset.ts`): `{action: "start"}` calls Cognito
  `AssociateSoftwareToken` with the step-up token and answers the setup key and an `otpauth://` link (no QR yet);
  `{action: "verify", code}` calls `VerifySoftwareToken` (Cognito replaces the old authenticator on SUCCESS) then
  `SetUserMFAPreference` TOTP enabled + preferred, clears the step-up cookies and writes one audit row through the
  server-only `POST /crm/v1/audit/authenticator-reset` (`member_mfa_reset`, `self`, or `denied` with `wrong_code` /
  `confirm_again` / `try_later` / `reset_failed` / `unavailable`; lapsed-plan exempt). TOTP off is never used: Cognito
  refuses it while the pool requires MFA. (b) The owner, Team page "Reset authenticator"
  (`POST /crm/v1/team/members/{id}/authenticator-reset`, `team_manage`, lapsed-plan exempt, confirm step, never
  oneself: 403 `self_reset`) and AA support (`POST /crm/ops/v1/tenants/{tid}/members/{mid}/authenticator-reset`,
  `crm-platform-admin`, ticket required, crm.ops.v1 1.19): `app/members/authenticator.py` reads the member in the
  agency's own transaction (another agency's member: 404), refuses an inactive member (409 `member_not_active`;
  AA-1399: AA support may reset a removed, `disabled` member, for a person invited back; never one who did not join)
  or one of another pool (409 `not_partner_account`), calls `AdminDeleteSoftwareToken` (503 `reset_not_configured`
  before the Infra grant, 502 `reset_failed`, 404 `account_not_found`; no token registered counts as reset), ends every
  session of the person (AA-1399, "Ended sessions" above: the CRM revocation, then Cognito's global sign-out) and
  mails them (`authenticator_reset_notice`, best effort); the next sign-in answers `MFA_SETUP` and managed login enrols
  a new app. One `member_mfa_reset` row (`by_owner` / `by_aa_support`, or `denied` with the refusal) and, after a
  reset, one `member_sessions_end` row (`signed_out_everywhere`, or `crm_sessions_only` when the Cognito sign-out
  failed). The password is never touched.
- **Client-host cookies** carry the `__Secure-` prefix (S294 hardening; they are path-scoped, so `__Host-` does not
  fit): `__Secure-aa_proposal_link`, `__Secure-aa_portal_link`, `__Secure-aa_portal_s`, `__Secure-aa_partner_link`,
  `__Secure-aa_partner_s` (`api/tests/unit/test_aa1111_cookie_prefixes.py`).
- **BFF allow-list** (`web/lib/bff.ts`): the browser calls `/bff/<path>` on its own origin; only listed (method, path)
  pairs are forwarded to `/crm/v1/<path>`, with the session's token and the session's agency (`X-AA-Tenant-Id` never
  comes from the browser). Cross-site writes are refused first (vendored `lib/crossSiteGuard.ts`, AA-911 rule).
  Adding a browser call = adding one line there. One literal route beside the catch-all: `GET /bff/identity`
  (`web/app/bff/identity/route.ts`, AA-1025 S264) answers the Content studio's "who is signed in" ALWAYS with 200
  (`signed_out` / `no_agency` / `agency` with only `display_name` + `member_role` / `unknown`), because the studio
  page must not log a console error; `/bff/me` keeps its 401 / 409 for the CRM pages.
- **Agency picker**: `GET /crm/v1/memberships` -> one active agency is picked automatically, several -> the chooser;
  `/auth/agency` checks the id against the caller's own list before it goes into the session. AA-1261: the chooser
  (`/select-agency`) is the one the CRM and the Content studio share (section "One entry for agencies").
- **EN/VI and dates** (`web/lib/i18n.ts`, `web/lib/dates.ts`, R32): date locale en-AU, en-GB, en-US or vi-VN, UI
  language from it. **English by default** (owner rule S249, AA-936): the person's own choice (cookie `aa_crm_locale`,
  the language switch) -> a language set explicitly on the page's record (only a public form's `locale` today) ->
  en-AU. The agency's `crm.tenant.default_locale` does not switch the UI and neither does Accept-Language;
  `default_locale` stays the agency's data language (the API writes trip titles in it, `app/intake/stage1.py`
  `trip_title`). Dates are always shown with the month spelled ("3 Apr 2026" en-AU, "Apr 3, 2026" en-US,
  "3 thg 4, 2026" vi-VN); typed dates follow the locale's order and the field shows the reading.
- **Shell**: the whole agency IA of design v3 §2.2 in the sidebar (each section an empty state that names its card in
  `data-card`), the Content studio cross-link (`CONTENT_STUDIO_URL`), Settings with language and dates. The
  cross-link shows only when CIS `GET /auth/tenant-memberships` (the person's partner access token, `CIS_API_URL`)
  lists the current agency among the person's studios; kept when CIS cannot answer; memoised 5 min per person and
  agency, CIS throttles that route (`web/lib/studioAccess.ts`, AA-1025 S264). The portal
  sidebar (`portal/`, AA-979) links back ("Open CRM").
- **UI kit** (AA-994 S2a, root ADR 0016): `web/app/_kit/core/` is a byte copy of AA-CIS-App `frontend/app/_kit/core/`
  (full profile), written only by the root `tools/kit/kit-sync.sh crm-web` and pinned by `web/kit.lock.json`; never
  edit it here. `web/app/_kit/local/` holds the app's own parts (the theme binding, key `cis_theme`, `CrmShell` and the
  one agency sidebar and top bar, AA-1450);
  `web/app/_kit/index.ts` is the CRM's barrel, which pages import. The `--aa-*` palette is `core/tokens.css`, imported
  by `app/layout.tsx` before `globals.css`; no other CSS file may define an `--aa-*` variable. Web Build checks
  integrity (`core/check-kit-copy.mjs`, also `--css`) and provenance (`api/scripts/check_kit_provenance.py`: the copied
  manifest is CIS's at the lock's `ref`, and that `ref` is on CIS `main`). `web/lib/{sameOrigin,crossSiteGuard,bffPath,
  proxyResponse}.ts` stay byte copies of AA-CIS-App `frontend/lib/` (CI "Vendored CIS copies").
- **Map engine** (AA-948, CRM-20; the root ADR 0016 pattern): `web/lib/map-engine/` is a byte copy of the shared map
  engine, canonical in AA-TripPlanner-Web `frontend/lib/map-engine/` (framework-free core + a thin React binding),
  written only by that folder's `check-map-engine.mjs --sync` and pinned by `web/map-engine.lock.json`; never edit it
  here. The proposal builder's map (`components/proposals/BuilderMap.tsx`) draws the builder view's `days[].map_points`
  (API `app/proposals/day_map.py`: the places of the version's served whole AA tours). Web Build checks integrity, the
  import guard (no TripPlanner app import; `mapbox-gl` only through the engine) and provenance
  (`api/scripts/check_map_engine_provenance.py`). The public Mapbox token is runtime config: `MAPBOX_PUBLIC_TOKEN`
  (`web/lib/mapConfig.ts`, `pk.` only), mapped by AA-CIS-Infra from `crm/dev/web` while `crm_web_mapbox_enabled`;
  without it the builder shows "Map not set up yet". Notes: `docs/implementation-notes/AA-948.md`.
- **Theme and hydration** (S262): `app/layout.tsx` renders no `data-theme` (the restore script alone sets it before
  paint) and mounts `_kit/local/ThemeKeeper`, which applies the stored choice again whenever React rebuilds the
  document (a failed hydration re-renders the root on the client and drops `<html>` attributes). Times on agency pages
  print in the agency zone (`formatInstant`), never the server's or the browser's, so server and browser agree.
- **Codes the UI words**: every `crm.task` kind and stage-history reason the API writes is listed in
  `api/app/task_kinds.py` (API unit test: complete against the code); `web/tests/tripCodes.test.ts` fails when one
  has no EN or VI label. A new task kind = one line there + `task.<kind>` in both languages.
- **Configuration** (task environment, AA-CIS-Infra `crm_web.tf`; meanings in `web/lib/config.ts`): `ENVIRONMENT`,
  `WEB_PUBLIC_ORIGIN`, `WEB_PARTNER_HOSTS`, `WEB_CLIENT_HOSTS`, `CRM_API_ORIGIN`, `COGNITO_DOMAIN`, `COGNITO_CLIENT_ID`,
  `CONTENT_STUDIO_URL`, `CIS_API_URL` (AA-979, the trip page; optional), and from Secrets Manager
  `COGNITO_CLIENT_SECRET`, `WEB_SESSION_SECRET`. AA-1019 adds the staff console's four `STAFF_*` values (section "AA staff
  console"). Missing identity values
  turn sign-in off (the pages say so) while `/healthz` stays up.
- **Deploy**: `.github/workflows/deploy-web-dev.yml` (same model as the API deploy, no job guard: the web runs no
  worker), gated by the `dev` environment variable `CRM_WEB_ENABLED` (unset = red), then the post-deploy verify
  (`app: crm-web`, section "CI and release").

- **AI notice and terms (AA-1033)**: the kit `AiNotice` (AA-CIS-App canonical core, wording in
  `core/aiNotice.messages.ts`) is the one notice under AI-written text. CRM web: every component or page that asks for
  an AI draft (`trips/{id}/ai/draft`) must render `<AiNotice lang={lang} />` (staff variant) under the draft —
  guarded by `web/tests/aiNotice.test.ts` (the trip workspace's AI draft drawer, AA-1027 F3, renders it). Settings > AI
  lists "AI can make mistakes: check facts before sending." first, shows the notice as a draft carries it and links
  `/legal/terms#ai`. `/legal/terms` (`web/app/(crm)/legal/terms`, strings `web/lib/i18nTerms.ts` EN + VI, signed-in,
  linked from the shell footer; never `/terms`: on the agency host the ALB sends `/terms`, `/privacy` and `/assets/*`
  to the Content studio, so the path and every link come from `web/lib/legal.ts`, guarded by
  `web/tests/crmTermsPath.test.ts` against the agency-host rule patterns) is a draft holding the "AI-generated content" section only (mistakes, for information, a person
  reviews and sends, the confirmed quote and booking terms bind; no liability waiver; counsel reviews later). Privacy
  wording there and in Settings > AI describes the F3 scrubber as it works (the trip's known details plus what it can
  detect, may not catch every detail), never an absolute promise.
  Portal: the `publisher` variant replaces the local `AiContentNotice` at review, publish and export, same sentence.
- **Content only, final read before publish (AA-1088, S278 audit M3 / M6 / M9)**: the My Content piece drawer
  (`ReviewDrawer.tsx`) shows only the agency's own text and the AI notice; the writer's brief (angle formula / style,
  source fact) and the search context (people-also-ask, related terms) are not shown there (the Create wizard still
  shows the angle cards the agency picks from). CIS refuses the first publish of a piece it could not fully confirm
  against the trip (409, body `code` `content_needs_final_check`, `can_publish_anyway`; the BFF drops headers, so the
  code is read from the body: `web/lib/studio/publishCheck.ts`). The studio shows its own EN / VI sentence
  (`errors.messages.ts` `needsFinalCheckOwner` / `needsFinalCheckEditor`); on the refused piece the account
  owner gets **Publish anyway**, which asks again and sends `{"publish_anyway": true}` (CIS audits it). The draft legal pages (Draft v0.8)
  describe the partner sign-in (each person's own sign-in with a second step, roles set by the owner), never an API key;
  `tests/studio/studioLegalProviders.test.ts` keeps "API key" out. Tests: `tests/studio/prepilotFixes.test.ts`.
- **AI-content mark (AA-1040, EU AI Act Art. 50)**: Content studio shows the kit badge form
  (`<AiNotice variant="publisher" form="badge" />`, "AI-assisted", the publisher sentence as its accessible name) under
  the channel of each My Content row and in the piece drawer title. The
  machine-readable mark of a piece lives in CIS (`content_piece.writer_input -> 'ai_provenance'`, `piece["ai"]`,
  `data-ai-*` / `<meta name="ai-*">` in the WordPress post). The studio BFF (`/api/tenant/*`) passes the CIS
  `X-AI-Generated` / `X-AI-Generator` / `X-AI-Model` headers and a checked `Content-Disposition` on top of
  `Content-Type`, rebuilt from an allow-list (`web/lib/studio/downloadHeaders.ts`); every other upstream header is
  dropped. The T2 DOCX carries its mark in its core properties and, since AA-CIS-App #1366 (S272), the same `X-AI-*` headers. CRM AI drafts: `POST trips/{id}/ai/draft` answers
  `ai: {ai_generated, generator, generated_at}` (null without model text; the model is on the ledger row
  `llm_call_id`) and the draft text element carries `data-ai-generated` / `data-ai-generated-at`. A message a member
  writes from a draft is their own (crm.message carries no mark).

## One agency app (`web/`, AA-1036 R3, root ADR 0019 d6 / d7)

The Content studio is part of the agency app: one Next.js app, one partner-pool sign-in (MFA), one session. Slice 1
copied the studio into `web/` and left `portal/` and its deploy untouched. Slice 2 cut over (the agency-host studio
paths `/portal*`, `/api/*`, `/tenant-login*`, `/terms`, `/privacy`, `/assets/*` reach the web; the web task has
`WEB_CONTENT_HOME=true`; AA-CIS-Infra `crm_agency_edge.tf`, `crm_web.tf`), then retired the separate studio: `portal/`,
its CI jobs and deploy, and in AA-CIS-Infra its ECS service, task definition, target group, ECR repository, roles and
studio rules. Deploy Web Dev verifies the studio paths and runs the studio smoke. Implementation notes: `docs/implementation-notes/AA-1036.md`.

- **Layout**: route group `app/(studio)/` (`/portal/*` with the same URLs, `/portal-access/*`, the draft legal pages
  `/legal/partner-terms` and `/legal/privacy`), the studio BFF at `/api/*` (`app/api/tenant/[...path]`, `tenant/me`,
  `auth/tenant-logout`, `auth/tenant-select`, `healthz`, `studio/apps`, `studio/trip-planner`, `studio/calendar`), the
  shell under
  `app/_kit/local/studio/`, helpers under `lib/studio/`. One kit copy (`web/app/_kit/core`). The studio stylesheet
  (`app/(studio)/studio.css`: Tailwind 4 preflight with `source(none)`, no utility, plus the studio rules) loads only
  under the group; links between the studio and the CRM are plain `<a>` (full page loads).
- **Legal pages** (AA-1346): `/legal/partner-terms`, `/legal/privacy`, `/legal/data`, `/legal/subprocessors` (frame
  `app/(studio)/_legal/LegalPage.tsx`) and the CRM `/legal/terms` render the kit `LegalDocument`. Each document has its
  own version and date. An "In brief" line is a sentence of the section it links to, word for word
  (`tests/legalDocument.test.ts`). The AI features at the top of the `ai` section come from the public table of the root
  AI Use Register: `api/scripts/gen_legal_annex.py --register` writes `web/lib/legal/aiUse.generated.json`,
  `lib/legal/aiUse.ts` reads it and `aiUse.messages.ts` holds the Vietnamese; the CI job "Vendored CIS copies" fails
  when the file is stale. Agents do not change the legal wording.
- **Studio BFF allow-list** (AA-1188, S295 data-boundary audit DB-01; `web/lib/studio/tenantRoutes.ts`): the proxy
  `app/api/tenant/[...path]` forwards to CIS only the (method, path) pairs the studio pages call; any other path is 404
  after the cross-site write check and before the studio token is read or CIS is called. Internal AA data (supplier
  identity, source price text, pipeline / review state) never reaches an agency, so CIS tenant routes the studio does
  not use (for example `GET /v1/tours/{id}` and `/v1/tours/{id}/full`, the raw source row) are not reachable from the
  browser. Adding a studio call to CIS = adding one line there and one row to the method table of
  `web/tests/studio/tenantRoutes.test.ts`, which also scans `web/app` and `web/lib` for every `/api/tenant/...` literal
  and fails on an unlisted one or a dead line. The CI standalone smoke checks one 404 and one 401.
- **No tenant API keys (R3 slice 3)**: CIS answers `POST /auth/tenant-login` with 410 Gone and has no
  `GET /v1/account/api-key`; the studio has no API page (`/portal/api` and `/portal/account/api` answer 308 to
  `/portal/account/settings`), no API key card on Integrations, no API playground or its BFF, and the smoke signs in
  with the partner pool everywhere (no `E2E_TENANT_API_KEY` path). `test_studio_guards.py` keeps the studio free of
  `/auth/tenant-login`, `/v1/account/api-key`, `X-API-Key` and the key card. A machine API for agencies is R8.
- **Gate order** (`proxy.ts`): host -> `/staff` -> `/c` -> studio -> CRM. `/tenant-login*` answers 308 to
  `/auth/refresh?next=/portal/dashboard` (no people-facing API-key sign-in, no `PORTAL_API_KEY_SIGNIN`); `/api/*`
  passes (handlers answer 401 JSON); the studio legal pages are public; `/portal*` needs the session, then `studioGate`
  makes sure a CIS studio token bound to this sign-in (`cis_partner_ref`) exists: CIS `POST /auth/tenant-session`
  (server side, `CIS_API_URL`; at most 15 min, `amr=partner`) for the agency the person is in (AA-1261: the studio's
  own choice of this sign-in, which the shared chooser and `/start` set too when they open the studio area; on
  `/portal` and `/portal/dashboard` only, else the remembered place, else the CRM session's agency; a studio page of one agency never guesses; a CIS refusal
  of it asks again with no choice), several studios and none known -> the shared chooser `/select-agency?manual=1&next=<page>`, none ->
  `/portal-access/none` (which sends a CRM member to `/home`), CIS down or unset -> none (fail closed). Only
  `amr=partner` tokens are ever used. The studio
  reads the app's own `lib/session.ts`: no byte copy of `session.ts` / `seal.ts`. `/terms`, `/privacy` and the old
  T-number slugs answer 308 (`next.config.ts`).
- **Content is home** (d7, until AA-1261): with `WEB_CONTENT_HOME=true` the bare host "/" answered 307 to
  `/portal/dashboard`. Replaced by the one entry below; the variable is still read (`lib/config.ts`) but changes nothing.
- **One entry for agencies** (AA-1261, S309 decision D1 option A; `lib/landing.ts`, `lib/lastPlace.ts`,
  `lib/openAgency.ts`, `app/start/route.ts`): "/" answers 307 to `/start` (needs the session like any page, so every
  sign-in from the bare host ends there). `/start[?next=]` reads both membership lists (CRM `GET /crm/v1/memberships`,
  CIS `GET /auth/tenant-memberships`), merges them into one agency list (each tenant once, with the CRM role and the
  studio role), and applies the landing rule: the remembered place if still open to the person (not for a studio page
  of one agency, `isStudioDeepLink`); else the only agency;
  else (no page asked for) the only agency with an active CRM role; no agency -> the no-agency state (or the studio's
  "unavailable" page when CIS did not answer); else the shared chooser once. Inside an agency: the remembered area if
  the agency has it, else the work page by role (`WORK_PAGE`: every CRM role -> `/home`, a studio-only role ->
  `/portal/dashboard`), so a member without studio rights is never sent to a studio page. Opening an agency (the
  landing or the chooser's `POST /auth/agency`) sets the CRM session's agency when the person holds an active CRM role
  there (AA-940 sign-in event as before: a GET only with the one-shot `si` flag), clears studio cookies made for
  another agency or person, makes the agency the studio's choice of this sign-in only when it opens the studio area
  and the person has a studio there (`cis_tenant_id` + `cis_partner_ref`, no token yet; a CRM open writes none, so a
  later studio deep link of someone with several studios still asks once), and writes the remembered place. A
  chooser pick with no page asked for opens the area the person is in now when the agency has it; both "Switch agency" links are
  `/select-agency?manual=1`. A studio-only person on a CRM link goes on to `/start` (no dead-end chooser). **Remembered place**: the sealed preference cookie
  `__Host-aa_last_place` (purpose `last-place`; the person's `iss` + `sub`, the agency, the area; one year like the
  language cookie; kept at sign-out; another person on the browser never reads it). The proxy writes it when a CRM
  page is served with the session's agency (`CRM_SEGMENTS`, kept in step with `app/(crm)` by a test) or a studio page
  with its studio agency, only when it changed. `GET /auth/agency` (the CRM's own pick) takes the remembered agency,
  then the studio's open agency, among several before asking. **Shared chooser** `/select-agency`: each agency once
  ("CRM · role", "Content studio · role", "Current"), narrowed by `next` to the agencies that have that page's area
  (a studio deep link lists studios only); `/portal-access/select` redirects there. "Switch agency" shows on the
  agency card of the one sidebar and in the account menu of the one top bar (AA-1450) (`GET /api/studio/apps` `switch_agency`) when the person can open more than
  one agency (CRM agencies and studios together, `studioTenantIds` memoised like `studioAccess`).
- **App switcher** (`lib/apps.ts`): Content, CRM, Trip planner. An add-on the tenant holds opens; any other leads to
  **Account › Add-ons** (`/portal/account/add-ons`, AA-1036 R3), labelled by its CIS state (request / requested / on).
  The CRM entry comes from `GET /crm/v1/me` for the studio's tenant (`crm_entitled`, `app.entitlements.crm_entitled`:
  false only when the CIS projection put the agency on plan `free`), then the CIS add-on state; the Trip planner from
  CIS only (`GET /v1/account/add-ons` with the verified studio token). Studio: `GET /api/studio/apps` (always 200)
  feeds the sidebar's "Apps" group and says `crm_member` (the person holds a CRM role: `/crm/v1/me` answered 200);
  CRM: the former Content studio group is "Apps" (the studio link when CIS lists the agency for the person, and for
  the agency **owner** the Trip planner entry to the CRM's own **Settings › Add-ons** (`/settings/add-ons`) in its real
  add-on state from `GET /crm/v1/add-ons`, the CIS store the studio reads (AA-1450 S316: it was always "request"); when
  CIS says the person cannot open the agency's studio, "Content studio: request add-on" to the same page, whose Content
  studio card says who adds them; the group is hidden for a non-owner with neither). Built by `lib/apps.ts` `crmApps`
  in the CRM layout. Until S269 the entry led to the studio's Add-ons page, which a CRM-only owner cannot open ("No
  Content studio access").
- **One agency shell** (AA-1450, AA-1437 part 2): the CRM (`CrmShell`) and the Content studio (`studio/PortalShell`)
  render the same sidebar and top bar, `web/app/_kit/local/AgencySidebar.tsx` and `AgencyTopbar.tsx`, inside the kit
  core `ShellFrame` (unchanged). One menu model, `web/lib/agencyMenu.ts` (pure, unit tested): CRM Home, studio
  Overview, the CRM groups the person's role may open (`visibleSections(role, tabs)`), the studio groups when the
  person may open the agency's studio, Apps (the other app and the add-ons the agency lacks), CRM Settings and Help.
  A group of the other route group links with a plain `<a>` (the two stylesheets), its own with next/link. The studio
  learns the CRM role and tabs from `GET /api/studio/apps` (`crm_role`, `crm_tabs`: set only when the CRM opens for
  the person). The menu's CRM words are `web/lib/i18nNav.ts` (spread into `lib/i18n.ts`, read on their own by the
  sidebar). The account menu holds the plan line (studio) or the role (CRM), Settings, Plan and billing
  (`lib/plan.ts` `planPageHref` on the CRM), Switch agency, sign out, language and the side's legal links (only the
  four actions sit in `role="menu"`; the agency line, language and legal links are beside it, axe S316); the bell is
  a slot (CRM `BellMenu`, studio `NotificationsBell`), so are the crumb and the search trigger. `[` folds the
  sidebar: a kit shortcut, listed under `?` (AA-1294). The layout rules are
  `app/globals.css` (`data-agency` hooks, loaded on both route groups); `studio.css` keeps only the studio's main
  padding, search pill and phone bottom bar. The fold state is one scope, `aa_nav_groups:agency`.
- **One piece list, one Create workspace** (AA-1338): Create and Publish live inside My Content; the studio menu has no
  entry of their own for them. `/portal/content` lists every piece once: `GET /v1/content-writing/reviews` joined with
  `GET /v1/publish-log` (`lib/studio/myContent.ts` `joinPublishLog`; a live post no piece stands for is a row of its own,
  so it can always be unpublished). The Status cell and the drawer show the state with its action (`PublishState`,
  `usePublishing`): Publish with its confirm, Unpublish with its confirm, Connect, the reason of a refusal. The channels
  panel (`PublishChannels`), Pages to put back online and Posts about tours no longer offered sit above the list. The
  Create workspace is `/portal/content/create?type=social|article` (`CreateWorkspace`); `/portal/create/write` is still a
  page, the writer's deep link (`?resume_request_id=`), and opens the workspace on its Write choice. Old addresses answer
  308 (`next.config.ts`): `/portal/create`, `/portal/create/social`, `/portal/create/article`, and
  `/portal/content/publish` to `?view=ready-to-publish&channels=open`. Links use `ROUTES` (`portalNav.tsx`). An agency
  never sees a score. Tests: `tests/studio/oneList.test.ts`.
- **Add-on requests** (AA-1036 R3, root ADR 0019 d7): the Add-ons page shows each add-on's state, the pending request
  and the last decision (a decline with its reason), and lets the Content studio **owner** send a request with an
  optional note (`POST /api/tenant/v1/account/add-on-requests` → CIS; CIS refuses editors and viewers, and the page
  shows them why: `/api/tenant/me` names the role from the verified token, display only). The request is stored in CIS
  (`shared.tenant_addon_request`), rings the AA staff bell and is approved (the plan attached through the CIS
  `tenant_provision` saga) or declined in CIS Tenant 360 › Subscription by an admin or the account manager. No mail, no
  vendor. An active CRM shows "Open CRM" only to a person with a CRM role (`crm_member`), else "Ask your owner for CRM
  access"; an approval whose setup still runs or failed says so (CIS `setup`); a refusal reads CIS's error code
  (`ApiError.code`: 409 `tenant_not_in_service` vs `already_subscribed`).
- **Trip planner launcher** (AA-1115, root ADR 0019 d10, entitlement `tp.launcher`): an active Trip planner on the
  studio's Add-ons page shows the code an agency pastes on its own website (`PlannerLauncher` in
  `AccountAddOns.tsx`, `web/lib/plannerLauncher.ts`): one `<a target="_blank" rel="noopener">` (a text link, or a
  link styled as a button with inline CSS) that opens the agency's planner in a new tab: its own planner domain's
  `/plan` first, else the hosted `/{slug}/plan`. No iframe and no script (TripPlanner keeps `frame-ancestors 'none'`);
  https addresses only, the label HTML-escaped. The addresses and the entitlement come from CIS: the tripplanner entry
  of `GET /v1/account/add-ons` carries `planner: {url, domains, launcher}`; without it (a CIS that does not send it
  yet, or a plan without the launcher) the snippet is not shown.
- **CRM add-on requests** (AA-1036 R3, S269 live gap): an agency whose owner works in the CRM without a Content studio
  membership asks from the CRM's **Settings › Add-ons** (`web/app/(crm)/settings/add-ons`, kit Section / Badge / Field /
  Textarea / Button). The CRM API (`app/routers/addons.py`, owner only: `PLAN_VIEW` to read, `ADDON_REQUEST` to ask)
  relays to CIS `tenant.addons.v1` (`app/cis/addons.py`, M2M scope `cis.tenant/addons`, the CRM's CIS client config
  `app.state.studio_activation`): the same list and the same request as the studio's, so the requests keep one store
  in CIS and one staff decision path; CIS records the requester as `crm-member:<member id>`. No connection is held
  across the CIS call (role check in one `tenant_tx()`, CIS call, outcome in a second short `tenant_tx()`); the agency
  audit has `addon_request` allowed (object = the CIS request id, reason `<product>_created` / `<product>_open`) or
  denied (reason `cis_<CIS reason>`). CIS unreachable, not serving the contract yet or the scope not granted: 503
  `addons_unavailable`; no CIS account: 404 `addons_no_account`. The CRM stores nothing of the request.
- **Trip planner module** (AA-1139; `docs/implementation-notes/AA-1139.md`): **Settings › Add-ons › Trip planner**
  (`web/app/(crm)/settings/add-ons/trip-planner`, `components/settings/TripPlannerModuleView.tsx`, `lib/tripPlannerModule.ts`,
  kit Section / Field / Input / Select / Radio / Badge / KpiTile / DataTable / ConfirmModal; linked from the Add-ons
  card when the planner is on and from Settings for owner and agent). The CRM API (`app/routers/tripplanner_module.py`)
  relays to the owning apps and stores nothing: CIS `tenant.addons.v1` 1.3 (`app/cis/tripplanner.py`, scope
  `cis.tenant/addons`: the planner's address and own domains with their state, the lead route stored and in force,
  theme, locale, the `tp.ai_sessions` quota, the start page's logo and introduction with the limits in force; the
  owner's lead route, appearance, introduction and logo writes, CIS's checks, audited in CIS as `crm-member:<id>`) and TripPlanner `lead.submitted.v1` 1.1 (`app/tripplanner/planner.py`, scope
  `tripplanner.leads/manage`, `app.state.tp_planner` = the lead pull's origin and M2M client: the newest leads with
  their delivery status (ids, times, states only), this month's AI sessions and leads, the webhook key version, and the
  rotation that answers the new key once). Roles: `TRIPPLANNER_VIEW` owner + agent, `TRIPPLANNER_MANAGE` owner; the
  assistant is refused before any remote call. No connection is held across a remote call; a write is on record in the
  agency audit (`tripplanner_manage`, object `tripplanner_route` / `_appearance` / `_webhook_key`, reason `saved` /
  `cleared` / `rotated`, or `cis_<reason>` / `tp_<code>` from the closed sets `app.cis.tripplanner.REASONS` /
  `app.tripplanner.planner.REASONS`, worded in the access log; never a URL, an address, a colour, the introduction, the picture or the key). TripPlanner
  down: the CIS part still shows (usage and key `null`); CIS down: 503 `tripplanner_unavailable`.
  **Logo and introduction** (AA-1486; `components/settings/TripPlannerBrand.tsx`, `docs/implementation-notes/AA-1486.md`):
  two forms inside "Look and language", each with its own save and message; the logo goes as base64 JSON (BFF and studio
  handler ceiling 1 MiB, the CRM API's), its limits come from CIS (`module.limits`), a removal is sent when its undo
  toast closes. A CIS without contract 1.3 sends no limits: the page says "not available yet".
  **For an agency without the CRM add-on** (it has no CRM agency, and it is the agency whose leads go by e-mail or
  webhook): the Content studio's **Account › Trip planner** (`web/app/(studio)/portal/account/trip-planner`, the same
  view with its own sender; linked from the studio's Add-ons card for owner and editors) through the studio's route
  handler `web/app/api/studio/trip-planner` (`lib/studio/tripPlanner.ts`): the site settings from CIS
  `/v1/account/tripplanner` with the studio token (CIS enforces the studio role and audits `membership:<id>`), and
  TripPlanner's half from `/crm/v1/studio/trip-planner[/leads|/webhook-key]` (`app/routers/studio_tripplanner.py`,
  server-only routes of `lib/bff.ts`): the person's partner token and the studio's tenant; the API asks CIS
  `tenant.membership.v1` `GET /memberships?iss=&sub=` (`app/cis/studio_member.py`, scope `cis.tenant/read`, no cache,
  fail closed 503 `cis_unavailable`) for the ACTIVE studio membership in that tenant: owner and editor read, the owner
  rotates (TripPlanner records `studio-member:<membership id>`); else 403 `not_studio_member` / `role_forbidden`
  before TripPlanner hears of it. These routes touch no CRM table (no `tenant_tx()`: there may be no agency), so the
  rotation is on record in TripPlanner and the API log, not in the agency audit.
- **AA prices for your agency** (AA-1189 D1, S295 pricing audit decision D1; `docs/implementation-notes/AA-1189-D1.md`):
  a read-only page in the Content studio, **Tours › AA prices** (`web/app/(studio)/portal/aa-prices`,
  `lib/studio/aaPrices.ts`), for every agency AA has activated for B2B, with or without the CRM add-on: the agency's
  own AA price per tour, season and number of travellers (the CRM page's table, `AaTariffTable`, without its own search box;
  S299: tour column at least 200 px, season under the dates, short headers, empty price columns left out),
  USD only, a search box and a country filter, **Export CSV** of exactly the rows shown (built in the browser) and
  **Print** (the `data-print` rules of `app/globals.css` plus the studio bars in `studio.css`). The studio's route
  handler `web/app/api/studio/aa-prices` (GET only) checks the studio role first (owner, editor, viewer; AA-1395: the
  API answers a viewer by the owner's "AA prices for every member" switch, `{kind: "prices_off"}` when it is off, and
  a viewer reads on screen only: no Export CSV), then calls the CRM API `GET /crm/v1/studio/aa-prices`
  (`app/routers/studio_aa_prices.py`, server-only route of `lib/bff.ts`) with the person's partner token and the
  verified studio tenant. The API: enabled currency (AA-1191) -> CIS `tenant.membership.v1` membership of that tenant
  (`app.cis.studio_member`, as the studio Trip planner: 403 `not_studio_member` / `role_forbidden`, CIS down 503
  `cis_unavailable`) -> one audit event -> Booking through the same `TariffReader` as the CRM page (shared bounds and
  60 s cache per agency). Booking prices the header's tenant only and refuses an agency it has not activated or has
  suspended (409 `aa_partner_not_active`; the page says "not available for your agency yet", 200 `{kind:
  "not_linked"}`). The prices are answered as `agency_*` (`app.booking.tariff.studio_view`): the margin serializer
  strips `b2b_*` for a caller without a CRM role, and the route checks its own gate; the route handler maps them back.
  **Audit**: `aa_tariff_view` (object `aa_tariff`, the currency as id, reason `studio_view`, AA-1395 `all_members` for
  a viewer the switch allowed, or `denied` `aa_prices_off` for a viewer while it is off; actor `studio-member:<CIS membership id>`, kind `user`) through
  `app.cis.studio_audit.studio_member_tx` into `crm.audit_event` when the CRM holds an agency with that id (its Access
  log shows it); a Content-only agency has no CRM agency (the table references one), so its view is on record in the API
  log line `crm_studio_aa_prices_view` (ids and codes, `audited=log`), like the studio Trip planner key rotation. No
  CRM table is read and no CRM feature is opened.
- **AI paused banner** (AA-1036 R3): `GET /crm/v1/me` answers `ai_paused` (true while `crm.llm_app_profile.ai_enabled`
  is false: AA switched the CRM's AI off for the whole app from the CIS admin's App profiles; never the staff reason);
  the CRM layout shows the amber `components/ai/AiPausedBanner.tsx` on every page while it is.
- **EN/VI** (AA-1036 R3): the studio speaks English and Vietnamese with the kit i18n (`app/_kit/core/i18n.ts` +
  `useI18n.ts`; message files `*.messages.ts` next to the code, `defineMessages(en, vi)`). The language is the app's
  one setting (cookie `aa_crm_locale`, section "EN/VI and dates"; English by default): `app/(studio)/layout.tsx`
  resolves it per request and hands it to `app/_kit/local/studio/StudioLang.tsx` (a fixed kit `LangStore`,
  `lib/studio/lang.ts`: the cookie is httpOnly). The switch is the CRM's `LocaleSwitch` in the studio's account menu
  (the page reloads in the chosen language). Pure helpers take the language (`lib/studio/*.ts`, words in
  `lib/studio/lib.messages.ts`). The draft legal pages and the Facebook guide are structured per-language documents
  (`legal/*/<name>.messages.ts`, `help/facebook/facebookGuide.messages.ts`); the English legal text applies, the
  Vietnamese page says it is a translation. Text from APIs (goal names, notification titles, live-writer step labels,
  generated content) is shown as the API sends it; Activity action labels are worded by the studio per action id
  (`lib/studio/activityLabels.messages.ts`, AA-1129), CIS's English label only for an id the studio does not know yet.
  The CRM layout wraps every CRM page in the same provider (`StudioLang`), so kit core text (DataTable paging,
  "Columns") follows the person's language there too (AA-1129 P3). `web/tests/studio/studioI18n.test.ts` keeps every
  English key paired with Vietnamese and fails on hard-coded English in studio components.
- **Own e-mail** (an AA-1007 leftover): `/auth/callback` keeps the id token's `email` (same client and `sub`,
  `lib/oauth.ts` `idTokenEmail`) in the sealed session (`em`, kept across refreshes); `/bff/identity` adds it to its
  signed-in answers, and the studio shows "Signed in to AA Partner as <email> (<Role> of <agency>)". Never an e-mail
  from an API answer.
- **Health and verify**: `/healthz` is the agency app's; `/api/healthz` answers `{ok, service: "aa-crm-web", studio:
  "merged", version, sha}`. Since slice 2 the crm-web verify reads it (`crm-web.rows` `studio-healthz`; the old
  service's `aa-partner-portal` is red) and `edge_verify.sh crm-web` checks "/" -> `/portal/dashboard`, the signed-out
  studio redirect, `/tenant-login` 308, `/terms` 308 -> `/legal/partner-terms`, that page and its `/_next` asset.
- **Sentry**: `instrumentation*.ts` covers the whole app. The browser DSN is the `NEXT_PUBLIC_SENTRY_DSN` build arg
  (Deploy Web Dev passes the `dev` variable `WEB_PUBLIC_SENTRY_DSN`, empty = off); the server `SENTRY_DSN` waits for a
  web DSN secret in AA-CIS-Infra (follow-up).
- **Guards**: `api/tests/unit/test_studio_guards.py` (the studio rules of `test_portal_guards.py` on the new paths),
  `web/tests/studio/*` (vitest), the Web Build standalone smoke, and the suppressions growth check, whose base gets the
  base branch's `portal/` entries under their new paths (`.github/scripts/studio_suppressions_base.py`) while the
  move is in flight.
