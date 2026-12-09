// web/proxy.ts
// AA-935 — the CRM web's request gate (Next 16 Proxy, Node.js runtime): host routing first, then the session gate.
//
//   /healthz                 any Host (the ALB target-group health check sends the task IP as Host)
//   unknown Host             404 (the ALB host rule already sends only the partner host here)
//   client host              /c/* and /trip/* only (+ static assets); everything else the app's neutral 404 page (rewrite to
//                            CLIENT_NOT_FOUND_PATH, HTTP 404, no brand; lib/hosts.ts). The inquiry form page
//                            /c/f/<key> (AA-936) may be framed by the form's own allowed origins: its CSP
//                            frame-ancestors comes from the form definition (lib/intakeForms.ts, 60 s memo)
//   partner host, public     /auth/*, /prefs/*, /health, /signed-out, static: through
//   partner host, /bff/*     through: the route handler answers 401 JSON itself (no redirect for fetch calls)
//   partner host, any other  needs a session whose access token is still valid; otherwise -> /auth/refresh?next=...
//                            (which renews with the refresh token or falls back to sign-in)
//   partner host, /staff*    AA-1019, the AA staff console, decided BEFORE the agency rule and only by the staff
//                            session (lib/staffSession.ts): /staff/auth/* and /staff/signed-out public, /staff/bff/*
//                            through (the handler answers 401 JSON), any other /staff page needs a valid staff access
//                            token, otherwise -> /staff/auth/refresh?next=... The agency session never opens a staff
//                            page and the staff session never opens an agency page.
//   partner host, studio     AA-1036 (R3 slice 1, root ADR 0019 d6): the Content studio is part of this app. Order
//                            host -> /staff -> /c -> /portal -> CRM:
//                              /tenant-login*   the retired API-key sign-in: 308 to /auth/refresh?next=/portal/dashboard
//                              /api/*           the studio BFF: through (the handlers answer 401 JSON themselves)
//                              /legal/partner-terms, /legal/privacy  public (the studio's draft legal pages)
//                              /portal*         needs the session (as any page); then {@link proxy} makes sure a CIS
//                                               studio token exists for it and is fresh (POST /auth/tenant-session)
//                                               for the agency the person is in (AA-1261: the studio's own choice,
//                                               which the shared chooser and /start set too; on the studio's entry
//                                               pages only, else the remembered place, else the CRM session's agency;
//                                               a studio page of one agency never guesses): several studios and none
//                                               known -> the shared chooser /select-agency (once),
//                                               none -> /portal-access/none,
//                                               CIS refused the token -> /auth/refresh, CIS unreachable -> none (fail
//                                               closed). Studio cookies made for another sign-in (cis_partner_ref) are
//                                               never used (AA-1025)
//                              "/"              AA-1261 (S309 decision D1, one entry for agencies; replaces the
//                                               WEB_CONTENT_HOME landing on Content of root ADR 0019 d7): 307 to /start,
//                                               which sends each person to their own work page (lib/landing.ts)
//   remembered place         AA-1261: a served CRM page (with the session's agency) or studio page writes the agency and
//                            area to the sealed preference cookie of lib/lastPlace.ts when it changed, so the next
//                            sign-in lands there
//   academy host             AA-1105 (root ADR 0022 decision 6), decided by the HOST before anything else (lib/hosts.ts):
//                            "/" -> 307 /academy; only /academy/*, /verify/<code>, /prefs/locale and static files are
//                            served, every other path (agency, studio, staff console, client, /crm/*) is 404. Inside:
//                            /academy/auth/*, /academy/signed-out and /verify/* public, /academy/bff/* and
//                            /academy/captions/* through (the handlers answer 401 JSON), any other /academy page needs
//                            a valid ACADEMY access token (lib/academySession.ts), otherwise ->
//                            /academy/auth/refresh?next=... On the partner and client hosts /academy and /verify are 404
//                            (local development serves them on localhost). No other session opens an academy page and
//                            the academy session opens nothing else (own cookies on its own host, own seal key).
//
// Headers the app reads (x-aa-path, x-aa-host-kind) are always set here after any client-sent copy is dropped, so a
// browser cannot forge them.

import { NextResponse, type NextRequest } from "next/server";
import { config as webConfig, forHost, type WebConfig } from "./lib/config";
import {
  ACADEMY_PREFIX,
  academyPathAllowed,
  classifyHost,
  clientOnlyPath,
  isAcademyPath,
  clientPathAllowed,
  isApiKeySignIn,
  isPublicPartnerPath,
  isStudioBff,
  isStudioPage,
  STUDIO_HOME_PATH,
  type HostKind,
} from "./lib/hosts";
import { formKey, frameAncestors, loadForm, viewerKey } from "./lib/intakeForms";
import { areaOfPath, isStudioDeepLink, START_PATH, type LastPlace } from "./lib/landing";
import { readLastPlace, rememberPlace } from "./lib/lastPlace";
import { accessValid, readSession, type Session } from "./lib/session";
import { studioCookiesCleared } from "./lib/studioCookies";
import { TENANT_TOKEN_COOKIE, verifyTenantToken } from "./lib/studio/auth-server";
import {
  boundTo,
  cookieOptions,
  exchange,
  isPartnerToken,
  needsRenewal,
  PARTNER_REF_COOKIE,
  partnerRef,
  studioCookies,
  type CookieSpec as StudioCookie,
} from "./lib/studio/tenantSession";
import { isPublicStaffPath, isStaffPath, readStaffSession, STAFF_AUTH_PREFIX, STAFF_BFF_PREFIX, staffAccessValid } from "./lib/staffSession";
import {
  ACADEMY_AUTH_PREFIX,
  ACADEMY_SIGNED_OUT,
  academyAccessValid,
  isAcademyHandlerPath,
  isPublicAcademyPath,
  readAcademySession,
} from "./lib/academySession";
import { NONCE_HEADER, contentSecurityPolicy as fullPolicy, newNonce, sentryOrigin } from "./lib/securityHeaders";

const INTERNAL_HEADERS = ["x-aa-path", "x-aa-host-kind", NONCE_HEADER];

// AA-1111 (S284): the browser posts Sentry events to the DSN's origin (a public build-time value; none = no Sentry).
const SENTRY_ORIGIN = sentryOrigin(process.env.NEXT_PUBLIC_SENTRY_DSN);

// AA-1111 (S284): one nonce per request, shared by the gate, the studio step and the form step of that request.
const NONCES = new WeakMap<NextRequest, string>();

/** This request's CSP nonce (made on first use). */
export function nonceFor(request: NextRequest): string {
  let nonce = NONCES.get(request);
  if (!nonce) {
    nonce = newNonce();
    NONCES.set(request, nonce);
  }
  return nonce;
}

/**
 * The CSP of every response (the portal's AA-885 policy, made full by AA-1111 after the S283 ZAP baseline,
 * lib/securityHeaders.ts): default-src 'self', scripts only with the request's nonce ('strict-dynamic', no
 * 'unsafe-inline' for scripts; style-src keeps it for the kit's inline styles), no framing, no <base> hijack, no
 * plugins, forms only to this origin and the managed-login domain (sign-out answers with a redirect to its logout page,
 * and browsers apply form-action to that redirect).
 */
export function contentSecurityPolicy(cognitoDomain: string, ancestors = "'none'", staffCognitoDomain = "", nonce?: string): string {
  // AA-1019: the staff console's sign-out redirects to the WORKFORCE managed login (its own domain).
  return fullPolicy({
    nonce,
    dev: process.env.NODE_ENV === "development",
    connectSrc: [SENTRY_ORIGIN],
    formAction: [cognitoDomain, staffCognitoDomain],
    frameAncestors: ancestors,
  });
}

function secure<T extends NextResponse>(request: NextRequest, res: T, cognitoDomain: string, ancestors?: string): T {
  res.headers.set("Content-Security-Policy", contentSecurityPolicy(cognitoDomain, ancestors, "", nonceFor(request)));
  return res;
}

function notFound(): NextResponse {
  return new NextResponse("Not Found", { status: 404, headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" } });
}

/** AA-1129 (S285 live check): the path an unknown client-host path is rewritten to. No route serves it (a private
 *  `_` segment, and `/c` has no catch-all), so Next renders the app's own 404 page with HTTP 404: on the client host
 *  that page has no brand mark, no Home link and the neutral tab title (app/not-found.tsx, root generateMetadata). */
export const CLIENT_NOT_FOUND_PATH = "/c/_not-found";

/** An unknown path on the client host: the neutral 404 page (white-label) instead of a plain-text "Not Found". The
 *  rewrite target is fixed, so nothing but the 404 page can render; the host kind travels in the request headers. */
function clientNotFound(request: NextRequest, cognitoDomain: string): NextResponse {
  const url = request.nextUrl.clone();
  url.pathname = CLIENT_NOT_FOUND_PATH;
  url.search = "";
  const res = NextResponse.rewrite(url, { request: { headers: forwardHeaders(request, "client") } });
  res.headers.set("Cache-Control", "no-store");
  return secure(request, res, cognitoDomain);
}

function pass(request: NextRequest, kind: HostKind, cognitoDomain = "", ancestors?: string): NextResponse {
  return secure(request, NextResponse.next({ request: { headers: forwardHeaders(request, kind) } }), cognitoDomain, ancestors);
}

function forwardHeaders(request: NextRequest, kind: HostKind): Headers {
  const h = new Headers(request.headers);
  for (const name of INTERNAL_HEADERS) h.delete(name);
  h.set("x-aa-path", `${request.nextUrl.pathname}${request.nextUrl.search}`);
  h.set("x-aa-host-kind", kind);
  // AA-1111: Next takes the nonce for its own scripts from the request's CSP; app/layout.tsx reads x-nonce.
  const nonce = nonceFor(request);
  h.set(NONCE_HEADER, nonce);
  h.set("Content-Security-Policy", contentSecurityPolicy("", "'none'", "", nonce));
  return h;
}

function redirectOn(cfg: WebConfig, request: NextRequest, path: string, status: 307 | 308): NextResponse {
  const res = NextResponse.redirect(new URL(path, cfg.publicOrigin || request.nextUrl.origin), status);
  res.headers.set("Cache-Control", "no-store");
  return secure(request, res, cfg.cognitoDomain);
}


/**
 * The whole gate, synchronous. A form page (/c/f/<key>, AA-936) gets frame-ancestors 'self' here; {@link proxy}
 * widens it to the form's allowed origins after reading the form.
 */
export function gate(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;
  if (pathname === "/healthz") return pass(request, "unknown");

  // AA-979 P2b: the public origin of THIS host (partner-dev. or portal.), so the refresh redirect stays on it.
  const cfg = forHost(webConfig(), request.headers.get("host"));
  const kind = classifyHost(request.headers.get("host"), cfg);
  // Unknown hosts (404) and, AA-1105, everything the academy decides (see the header).
  const early = hostRoute(request, cfg, kind);
  if (early) return early;
  const ancestors = formKey(pathname) ? "'self'" : undefined;
  if (kind === "client") {
    return clientPathAllowed(pathname) ? pass(request, kind, cfg.cognitoDomain, ancestors) : clientNotFound(request, cfg.cognitoDomain);
  }

  // Partner host. Client pages (/c/*, the trip page /trip/*) live only on the client host (local development serves
  // both on localhost).
  const localDev = cfg.environment === "local" || cfg.environment === "test";
  if (clientOnlyPath(pathname) && !localDev) return notFound();
  if (ancestors) return pass(request, kind, cfg.cognitoDomain, ancestors);
  if (isStaffPath(pathname)) return staffGate(request, cfg);
  // AA-1036: the Content studio's routes before the agency rule (see the header).
  if (isApiKeySignIn(pathname)) return redirectOn(cfg, request, `/auth/refresh?next=${encodeURIComponent(STUDIO_HOME_PATH)}`, 308);
  if (pathname === "/") return redirectOn(cfg, request, START_PATH, 307);
  if (isStudioBff(pathname)) return pass(request, kind, cfg.cognitoDomain);
  if (isPublicPartnerPath(pathname) || pathname.startsWith("/prefs/") || pathname.startsWith("/bff/")) {
    return pass(request, kind, cfg.cognitoDomain);
  }
  if (cfg.authConfigured && accessValid(readSession(cfg, request.cookies))) return pass(request, kind, cfg.cognitoDomain);

  const target = new URL("/auth/refresh", cfg.publicOrigin || request.nextUrl.origin);
  target.searchParams.set("next", `${pathname}${search}`);
  const res = NextResponse.redirect(target, 307);
  res.headers.set("Cache-Control", "no-store");
  return res;
}

/** AA-1019: the staff console's gate (partner host only; see the header). */
function staffGate(request: NextRequest, cfg: ReturnType<typeof forHost>): NextResponse {
  const { pathname, search } = request.nextUrl;
  const passStaff = () => {
    const res = pass(request, "partner", cfg.cognitoDomain);
    res.headers.set("Content-Security-Policy", contentSecurityPolicy(cfg.cognitoDomain, undefined, cfg.staffCognitoDomain, nonceFor(request)));
    return res;
  };
  if (isPublicStaffPath(pathname) || pathname === STAFF_BFF_PREFIX || pathname.startsWith(`${STAFF_BFF_PREFIX}/`)) {
    return passStaff();
  }
  if (cfg.staffAuthConfigured && staffAccessValid(readStaffSession(cfg, request.cookies))) return passStaff();
  if (!cfg.staffAuthConfigured) {
    const off = NextResponse.redirect(new URL("/staff/signed-out?reason=unavailable", cfg.publicOrigin || request.nextUrl.origin), 307);
    off.headers.set("Cache-Control", "no-store");
    return off;
  }
  const target = new URL(`${STAFF_AUTH_PREFIX}/refresh`, cfg.publicOrigin || request.nextUrl.origin);
  target.searchParams.set("next", `${pathname}${search}`);
  const res = NextResponse.redirect(target, 307);
  res.headers.set("Cache-Control", "no-store");
  return res;
}

/**
 * The decisions made by the Host alone: an unknown host is 404; the academy host goes to its own gate; an academy path
 * on another host is 404 (local development serves it on localhost). Null: the partner or client rules decide.
 */
function hostRoute(request: NextRequest, cfg: WebConfig, kind: HostKind): NextResponse | null {
  if (kind === "unknown") return notFound();
  if (kind === "academy") return academyGate(request, cfg);
  if (!isAcademyPath(request.nextUrl.pathname)) return null;
  return cfg.environment === "local" || cfg.environment === "test" ? academyGate(request, cfg) : notFound();
}

/**
 * AA-1105: the academy host's gate (see the header). The CSP's form-action names the WORKFORCE managed login (the
 * academy sign-out redirects to its logout page), never the agency's; the verify page sends no Referer (its code is in
 * the path).
 */
function academyGate(request: NextRequest, cfg: WebConfig): NextResponse {
  const { pathname, search } = request.nextUrl;
  const origin = cfg.publicOrigin || request.nextUrl.origin;
  if (pathname === "/") {
    const res = NextResponse.redirect(new URL(ACADEMY_PREFIX, origin), 307);
    res.headers.set("Cache-Control", "no-store");
    return res;
  }
  if (!academyPathAllowed(pathname)) return notFound();
  const passAcademy = () => {
    const res = pass(request, "academy");
    res.headers.set("Content-Security-Policy", contentSecurityPolicy(cfg.academyCognitoDomain, undefined, "", nonceFor(request)));
    if (pathname.startsWith("/verify/")) res.headers.set("Referrer-Policy", "no-referrer");
    return res;
  };
  if (!isAcademyPath(pathname) || isPublicAcademyPath(pathname) || isAcademyHandlerPath(pathname)) return passAcademy();
  if (!cfg.academyAuthConfigured) {
    const off = NextResponse.redirect(new URL(`${ACADEMY_SIGNED_OUT}?reason=unavailable`, origin), 307);
    off.headers.set("Cache-Control", "no-store");
    return off;
  }
  if (academyAccessValid(readAcademySession(cfg, request.cookies))) return passAcademy();
  const target = new URL(`${ACADEMY_AUTH_PREFIX}/refresh`, origin);
  target.searchParams.set("next", `${pathname}${search}`);
  const res = NextResponse.redirect(target, 307);
  res.headers.set("Cache-Control", "no-store");
  return res;
}

// ── AA-1036 (R3 slice 1): the Content studio's page step, after the gate let a signed-in /portal* page through ───────

/** Through, with renewed studio cookies on the response AND on the request the page renders with; AA-1261: and the
 *  remembered place (the studio of this agency) when it changed. */
function passStudio(request: NextRequest, cfg: WebConfig, renewed: StudioCookie[], session?: Session, tenantId?: string | null): NextResponse {
  const h = forwardHeaders(request, "partner");
  if (renewed.length > 0) {
    const jar = new Map(request.cookies.getAll().map((c) => [c.name, c.value]));
    for (const c of renewed) jar.set(c.name, c.value);
    h.set("cookie", [...jar].map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("; "));
  }
  const res = NextResponse.next({ request: { headers: h } });
  for (const c of renewed) res.cookies.set(c.name, c.value, cookieOptions(c.maxAge, cfg.secureCookies));
  if (renewed.length > 0) res.headers.set("Cache-Control", "no-store");
  if (session && tenantId) remember(cfg, request, res, session, { tenantId, area: "studio" });
  return secure(request, res, cfg.cognitoDomain);
}

/** AA-1261: set the remembered place on this response when it changed (lib/lastPlace.ts). */
function remember(cfg: WebConfig, request: NextRequest, res: NextResponse, session: Session, place: LastPlace): void {
  const spec = rememberPlace(cfg, request.cookies, session, place);
  if (!spec) return;
  res.cookies.set(spec.name, spec.value, { httpOnly: spec.httpOnly, secure: spec.secure, sameSite: spec.sameSite, path: spec.path, maxAge: spec.maxAge });
}

/** A studio access page (choose / none) with the asked path as `next`; `clear` drops studio cookies of another sign-in. */
function toStudioAccess(request: NextRequest, cfg: WebConfig, path: string, extra: Record<string, string> = {}, clear = false): NextResponse {
  const { pathname, search } = request.nextUrl;
  const target = new URL(path, cfg.publicOrigin || request.nextUrl.origin);
  target.searchParams.set("next", `${pathname}${search}`);
  for (const [k, v] of Object.entries(extra)) target.searchParams.set(k, v);
  const res = NextResponse.redirect(target, 307);
  res.headers.set("Cache-Control", "no-store");
  if (clear) for (const c of studioCookiesCleared(cfg)) res.cookies.set(c.name, "", { ...c, maxAge: 0 });
  return secure(request, res, cfg.cognitoDomain);
}

/**
 * The studio page step (see the header): a fresh studio token bound to this sign-in and verified by CIS -> through;
 * otherwise exchange the partner session for one. `fetchImpl` is for tests.
 */
export async function studioGate(request: NextRequest, fetchImpl: typeof fetch = fetch): Promise<NextResponse> {
  const cfg = forHost(webConfig(), request.headers.get("host"));
  const session = cfg.authConfigured ? readSession(cfg, request.cookies) : null;
  const refresh = () => {
    const { pathname, search } = request.nextUrl;
    return redirectOn(cfg, request, `/auth/refresh?next=${encodeURIComponent(`${pathname}${search}`)}`, 307);
  };
  if (!accessValid(session)) return refresh();
  if (!cfg.cisApiUrl) return toStudioAccess(request, cfg, "/portal-access/none", { reason: "unavailable" });
  const ref = await partnerRef(session.iss, session.sub);
  // AA-1025 (S264): studio cookies made for another partner sign-in (or before the reference existed) are stale.
  const bound = boundTo(request.cookies.get(PARTNER_REF_COOKIE)?.value, ref);
  const token = request.cookies.get(TENANT_TOKEN_COOKIE)?.value;
  if (bound && token && isPartnerToken(token) && !needsRenewal(token)) {
    const verified = await verifyTenantToken(cfg.cisApiUrl, token, fetchImpl);
    if (verified.ok) return passStudio(request, cfg, [], session, request.cookies.get("cis_tenant_id")?.value);
  }
  // The agency choice of a stale session belongs to the previous person: never send it. AA-1261: one agency for the
  // CRM and the studio: without a studio choice of this sign-in, the place this person last worked in, else the CRM
  // session's agency (a CIS refusal of it falls back to no choice below).
  const chosen = studioChoice(cfg, request, session, bound);
  let result = await exchange(cfg.cisApiUrl, session.at, chosen, fetchImpl);
  if (!result.ok && result.reason === "tenant_not_member" && chosen) result = await exchange(cfg.cisApiUrl, session.at, null, fetchImpl);
  if (result.ok) return passStudio(request, cfg, studioCookies(result.session, ref), session, result.session.tenant_id);
  return studioRefused(request, cfg, result.reason, !bound && Boolean(token), refresh);
}

/** AA-1261: the agency the studio exchange asks CIS for (see studioGate): the studio's choice of this sign-in (the
 *  shared chooser and the one entry set it too, only when they open the studio area, lib/openAgency.ts); without one,
 *  for the studio's entry pages only, the remembered place, else the CRM session's agency. A studio page of one agency
 *  (a review link) with no choice asks CIS with none, so a person with several studios picks the agency once
 *  (lib/landing.ts isStudioDeepLink). */
export function studioChoice(cfg: WebConfig, request: NextRequest, session: Session, bound: boolean): string | null {
  const own = bound ? (request.cookies.get("cis_tenant_id")?.value ?? null) : null;
  if (own || isStudioDeepLink(request.nextUrl.pathname)) return own;
  return readLastPlace(cfg, request.cookies, session)?.tenantId ?? session.tid ?? null;
}

/** Where a refused studio exchange goes; `stale` clears studio cookies of another sign-in. */
function studioRefused(
  request: NextRequest,
  cfg: WebConfig,
  reason: "choose_tenant" | "no_membership" | "tenant_not_member" | "unauthorized" | "unavailable",
  stale: boolean,
  refresh: () => NextResponse,
): NextResponse {
  if (reason === "choose_tenant" || reason === "tenant_not_member") {
    // AA-1261: the shared agency chooser (CRM and studio), narrowed to the agencies with a studio by `next`.
    return toStudioAccess(request, cfg, "/select-agency", { manual: "1" }, stale);
  }
  if (reason === "no_membership") return toStudioAccess(request, cfg, "/portal-access/none", {}, stale);
  if (reason === "unauthorized") return refresh(); // the access token was refused: renew it
  return toStudioAccess(request, cfg, "/portal-access/none", { reason: "unavailable" }); // CIS unreachable: fail closed
}

/**
 * Next's entry: {@link gate}; then for a served studio page the studio step ({@link studioGate}), and for a served form
 * page the form's own frame-ancestors (unknown form: 'self').
 */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  return withCsp(request, await route(request));
}

async function route(request: NextRequest): Promise<NextResponse> {
  const res = gate(request);
  if (res.headers.get("x-middleware-next") === "1" && isStudioPage(request.nextUrl.pathname)) return studioGate(request);
  if (res.headers.get("x-middleware-next") === "1") rememberCrm(request, res);
  const key = formKey(request.nextUrl.pathname);
  if (!key || res.headers.get("x-middleware-next") !== "1") return res;
  const cfg = webConfig();
  const viewer = viewerKey(request.headers.get("cloudfront-viewer-address"));
  const found = cfg.crmApiOrigin ? await loadForm(cfg.crmApiOrigin, key, { viewer }) : null;
  const ancestors = frameAncestors(found && found.ok ? found.form : null);
  res.headers.set("Content-Security-Policy", contentSecurityPolicy(cfg.cognitoDomain, ancestors, "", nonceFor(request)));
  return res;
}

/** AA-1261: a CRM page served for the session's agency is the place this person now works in (lib/lastPlace.ts). */
export function rememberCrm(request: NextRequest, res: NextResponse): void {
  if (areaOfPath(request.nextUrl.pathname) !== "crm") return;
  const cfg = forHost(webConfig(), request.headers.get("host"));
  if (!cfg.authConfigured || classifyHost(request.headers.get("host"), cfg) !== "partner") return;
  const session = readSession(cfg, request.cookies);
  if (!accessValid(session) || !session.tid) return;
  remember(cfg, request, res, session, { tenantId: session.tid, area: "crm" });
}

/** AA-1111 (S284, ZAP baseline): a response the gate answered without a CSP (a 404, a sign-in redirect) gets one too. */
function withCsp(request: NextRequest, res: NextResponse): NextResponse {
  if (!res.headers.has("Content-Security-Policy")) {
    const cfg = forHost(webConfig(), request.headers.get("host"));
    res.headers.set("Content-Security-Policy", contentSecurityPolicy(cfg.cognitoDomain, "'none'", "", nonceFor(request)));
  }
  return res;
}

// AA-945: /bff/mail/imports (the mail history upload, up to 25 MiB, and its status) is left out. When the proxy runs,
// Next clones the request body for it and silently cuts it at 10 MiB (`proxyClientMaxBodySize`), so a larger file would
// reach the API short. The BFF route repeats the host check for these paths (lib/bff.ts UNPROXIED_BFF_PREFIX); it
// answers 401 itself without a session, as for every /bff/* path. Next reads this literal statically: keep it in step
// with UNPROXIED_BFF_PREFIX (tests/mailImport.test.ts checks it).
// AA-1201: /web-vitals (lib/hosts.ts WEB_VITALS_PATH, the kit Web Vitals reporter's route) is left out too: the root
// layout reports from the partner, client and academy hosts alike, and the route checks the host itself (the web's
// write guard against the public origin of the request's host) and answers 204 in every case (tests/webVitals.test.ts).
export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|bff/mail/imports|web-vitals).*)"],
};
