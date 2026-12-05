# AA-1201 — Web Vitals: partner web wiring (lane l13-web-vitals-apps, S305; first written in S304 lane l9)

The kit reporter and the CIS side (ingest, table CIS 522, admin page Platform › Web Vitals) live in AA-CIS-App; this PR
only wires the partner web (CRM, Content studio, client pages, academy) to them, the same way the CIS admin is wired.
The kit core (`web/app/_kit/core/webVitals.ts`, `WebVitalsReporter.tsx`) came in with today's Kit Sync PR; this branch
restarts the unmerged S304 lane l9 branch from the current main. The partner web reports as app `crm`
(the id the CIS ops tables already use for this app).

## Decisions

- The root layout mounts the kit `WebVitalsReporter` (`web/app/_kit/core/WebVitalsReporter.tsx`, from the Kit Sync) on
  `/web-vitals` (`lib/hosts.ts WEB_VITALS_PATH`), a server route of this app. The browser never calls CIS.
- `/web-vitals` is not under `/bff` or `/api`: the root layout runs on the partner, client and academy hosts, and those
  prefixes are refused on the client and academy hosts. `proxy.ts`'s matcher leaves this path out (like
  `bff/mail/imports`; a branch in `gate()` would raise its complexity over the code-health baseline and break the gate
  order test `api/tests/unit/test_studio_guards.py`), so it answers on every host; the route itself checks the request comes from its own site with the web's write guard
  (`refuseForeignWrite`, the public origin of the request's host: partner and academy hosts through `requestConfig`,
  a client host as itself; `tests/writeGuard.test.ts` refuses a route that calls the vendored guard directly).
- The route calls the kit `forwardBody()` with app `crm`, that public origin (`expectedOrigin`) and `GIT_SHA`
  (`config().gitSha`), and posts to the CIS ingest under `CIS_API_URL` (`config().cisApiUrl`); with no `CIS_API_URL`
  it forwards nothing.
- It answers 204 in every case, a refused cross-site request included (it forwards nothing then): a report is best
  effort and must never be a failed request on a page (the UI smoke watchers record failed requests).

## Changed

- Nothing against the issue.

## Tradeoffs

- No per-visitor limit here: CIS limits per caller address and app (`cis.web_vitals.ingest_requests_per_minute`), so
  one noisy visitor can only cost this app some reports in that minute.
- An agency's own client domain (client host) reports only once its host is in the CIS setting
  `cis.web_vitals.allowed_origin_hosts`; until then CIS refuses its reports (403) and the route still answers 204.

## Should know

- The partner, agency, client (`go-dev.`) and academy hosts of Dev are sub-domains of `lumiguides.it.com`, which the
  default of the CIS setting `cis.web_vitals.allowed_origin_hosts` already allows; no setting change is needed on Dev.
  The web task already sets `CIS_API_URL` (AA-CIS-Infra `crm_web.tf`) and `GIT_SHA`.
- CSP: the browser posts same-origin only, so `connect-src 'self'` covers it; nothing new.
- Test: `web/tests/webVitals.test.ts` (forwards as `crm` with the site origin, commit and the `X-Web-Vitals-App`
  header; 204 for another site, a bad, oversized or declared-oversized body, no `CIS_API_URL`, CIS failing or down; a
  client host reports as itself; the proxy leaves the route out; the layout mounts the reporter).
- Live check after deploy: browse 5-10 pages of the partner web, then the CIS page Platform › Web Vitals (or
  `GET /api/admin/platform/web-vitals?days=1` on the CIS admin) lists app `crm` with samples.
