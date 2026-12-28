// e2e/smoke-portal/aa885-portal-host.spec.ts
// AA-885 — what the PORTAL host (portal app; the Fargate studio on the agency host since AA-979) must and must not serve.
// Unauthenticated checks run always (no tenant key needed); the cookie-scope check needs the
// tenant storage state from auth.setup.ts.
//   • /portal/* without a session → the sign-in (agency host: the CRM web's /auth/refresh); /tenant-login → 308 there;
//   • AA-759: every old slug → 308 to its new path (query kept);
//   • a forged tenant/staff cookie is refused by pages (→ the sign-in) and by the BFF (401);
//   • no admin page, admin BFF or staff login exists here (404);
//   • every response carries the security headers;
//   • the draft legal pages (AA-886: 200, draft banner, noindex): /legal/privacy and /legal/partner-terms on the agency
//     host, where the studio is part of the agency web since AA-1036 (/privacy and /terms answer 308 there); /privacy
//     and /terms on a local studio app;
//   • AA-1261 (S309 decision D1): on the agency host "/" is the one entry (/start), replacing the AA-1036 landing on
//     Content (/portal/dashboard);
//   • after the tenant login, cis_tenant_token is host-only (no parent Domain), httpOnly and Secure.
import { test, expect, request as pwRequest, type APIRequestContext } from '@playwright/test';
import fs from 'fs';
import { baseUrl } from './smoke-helpers';
import { FARGATE, NO_LOGIN_REASON, SIGNED_OUT_PATH, TENANT_STATE, hasTenantState } from './portal-helpers';

async function apiContext(cookie?: string): Promise<APIRequestContext> {
  const headers: Record<string, string> = {};
  if (cookie) headers.cookie = cookie;
  const secret = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  // Every request goes to BASE_URL, so the bypass header never leaves that origin.
  if (secret) headers['x-vercel-protection-bypass'] = secret;
  return pwRequest.newContext({ baseURL: baseUrl(), extraHTTPHeaders: headers });
}

function pathOf(location: string): string {
  return new URL(location || '/', baseUrl()).pathname;
}

const OLD_SLUGS: [string, string][] = [
  ['/portal/t1-rewrite', '/portal/tours'],
  ['/portal/t4-pool', '/portal/tours/mine'],
  // AA-671 — the Tour overview page is the Marketplace view ?view=mine (Next appends the request's query).
  ['/portal/marketplace', '/portal/tours?view=mine'],
  ['/portal/tours/marketplace', '/portal/tours?view=mine'],
  ['/portal/t0-brand', '/portal/brand'],
  ['/portal/t7-planning', '/portal/content/create?type=social'],
  ['/portal/t8-angle-gate', '/portal/create/write'],
  ['/portal/t10-review', '/portal/content'],
  ['/portal/t11-publish', '/portal/content?view=ready-to-publish&channels=open'],
  ['/portal/t11-publish/connection', '/portal/account/integrations'],
  // AA-1338 — Create and Publish are states of My Content (/portal/create/write is still a page: the smoke opens it).
  ['/portal/create', '/portal/content/create?type=social'],
  ['/portal/create/social', '/portal/content/create?type=social'],
  ['/portal/create/article', '/portal/content/create?type=article'],
  ['/portal/content/publish', '/portal/content?view=ready-to-publish&channels=open'],
  ['/portal/activity', '/portal/account/activity'],
  ['/portal/billing', '/portal/account/billing'],
  ['/portal/settings', '/portal/account/settings'],
  ['/portal/api', '/portal/account/settings'],
  ['/portal/account/api', '/portal/account/settings'],  // AA-1036: no API page (no tenant API keys)
];

// The studio's draft legal pages: the agency web serves them at /legal/* (the CRM owns /legal/terms, AA-1033), and the
// old paths answer 308 there (AA-1036); a local studio app still serves the old paths.
const LEGAL_PAGES: string[] = FARGATE ? ['/legal/privacy', '/legal/partner-terms'] : ['/privacy', '/terms'];
const LEGAL_MOVES: [string, string][] = [
  ['/privacy', '/legal/privacy'],
  ['/terms', '/legal/partner-terms'],
];

const FORGED: Record<string, string> = {
  'role cookie only (tenant)': 'cis_role=tenant',
  'garbage tenant token': 'cis_role=tenant; cis_tenant_token=not-a-jwt',
  'staff token on the portal host': 'cis_role=admin; cis_admin_token=not-a-jwt',
};

test.describe('AA-885 — portal host', () => {
  test(`unauthenticated /portal/dashboard redirects to ${SIGNED_OUT_PATH}`, async () => {
    const ctx = await apiContext();
    try {
      const res = await ctx.get('/portal/dashboard', { maxRedirects: 0, timeout: 15000 });
      expect(res.status(), 'expected a redirect').toBeGreaterThanOrEqual(300);
      expect(res.status()).toBeLessThan(400);
      const location = res.headers()['location'] ?? '';
      expect(pathOf(location)).toBe(SIGNED_OUT_PATH);
      // AA-979 (critic C2): on the agency host the redirect stays on the public origin, never the bind address.
      if (FARGATE) expect(new URL(location, baseUrl()).origin).toBe(new URL(baseUrl()).origin);
    } finally {
      await ctx.dispose();
    }
  });

  // AA-1261: "/" is the one entry (/start), which sends each person to their own work page after the sign-in.
  test('/ redirects into the one entry /start', async () => {
    const ctx = await apiContext();
    try {
      const res = await ctx.get('/', { maxRedirects: 0, timeout: 15000 });
      expect(res.status()).toBeGreaterThanOrEqual(300);
      expect(res.status()).toBeLessThan(400);
      expect(pathOf(res.headers()['location'] ?? '')).toBe('/start');
    } finally {
      await ctx.dispose();
    }
  });

  // AA-759 — the old T-number (and flat utility) slugs answer 308 to the new path, before the page
  // gate (next.config redirects run first), with the query string kept.
  for (const [from, to] of OLD_SLUGS) {
    test(`old slug ${from} → 308 ${to}`, async () => {
      const ctx = await apiContext();
      try {
        const res = await ctx.get(`${from}?x=1`, { maxRedirects: 0, timeout: 15000 });
        expect(res.status(), `GET ${from}`).toBe(308);
        const loc = new URL(res.headers()['location'] ?? '/', baseUrl());
        const want = new URL(to, baseUrl());
        expect(loc.pathname).toBe(want.pathname);
        // The destination's own query (a view) and the request's query both arrive.
        for (const [k, v] of want.searchParams) expect(loc.searchParams.get(k), `${from}: ${k}`).toBe(v);
        expect(loc.searchParams.get('x'), `${from}: query kept`).toBe('1');
      } finally {
        await ctx.dispose();
      }
    });
  }

  for (const [label, cookie] of Object.entries(FORGED)) {
    test(`forged session is refused: ${label}`, async () => {
      const ctx = await apiContext(cookie);
      try {
        const page = await ctx.get('/portal/dashboard', { maxRedirects: 0, timeout: 15000 });
        expect(page.status(), `${label}: /portal/dashboard must redirect`).toBeGreaterThanOrEqual(300);
        expect(page.status()).toBeLessThan(400);
        expect(pathOf(page.headers()['location'] ?? '')).toBe(SIGNED_OUT_PATH);
        for (const p of ['/api/tenant/me', '/api/tenant/v1/billing']) {
          const res = await ctx.get(p, { maxRedirects: 0, timeout: 15000 });
          expect(res.status(), `${label}: GET ${p}`).toBe(401);
        }
      } finally {
        await ctx.dispose();
      }
    });
  }

  test('no admin page, admin BFF or staff login on the portal host', async () => {
    const ctx = await apiContext();
    try {
      for (const p of ['/admin/overview', '/api/admin/health', '/login', '/api/auth/login']) {
        const res = await ctx.get(p, { maxRedirects: 0, timeout: 15000 });
        // AA-979: on the agency host the paths the studio does not own are the CRM web's (signed out: its sign-in);
        // the studio's own /api/* still has no admin route.
        const crmWebPath = FARGATE && !p.startsWith('/api/');
        if (crmWebPath) expect(pathOf(res.headers()['location'] ?? ''), `GET ${p} on the agency host`).toBe('/auth/refresh');
        else expect(res.status(), `GET ${p} on the portal host`).toBe(404);
      }
    } finally {
      await ctx.dispose();
    }
  });

  test('security headers on the portal pages', async () => {
    const ctx = await apiContext();
    try {
      for (const p of LEGAL_PAGES) {
        const res = await ctx.get(p, { maxRedirects: 0, timeout: 15000 });
        expect(res.status(), `GET ${p}`).toBe(200);
        const h = res.headers();
        expect(h['strict-transport-security'], `${p}: HSTS`).toContain('max-age=63072000');
        expect(h['x-content-type-options'], `${p}: nosniff`).toBe('nosniff');
        expect(h['x-frame-options'], `${p}: X-Frame-Options`).toBe('DENY');
        expect(h['referrer-policy'], `${p}: Referrer-Policy`).toBe('strict-origin-when-cross-origin');
        expect(h['content-security-policy'], `${p}: CSP`).toContain("frame-ancestors 'none'");
        expect(h['permissions-policy'], `${p}: Permissions-Policy`).toContain('camera=()');
        // AA-1111 (S284, ZAP baseline): the full CSP, scripts by a per-response nonce only, and COOP.
        expect(h['content-security-policy'], `${p}: CSP default-src`).toContain("default-src 'self'");
        expect(h['content-security-policy'], `${p}: CSP nonce`).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/);
        expect(h['content-security-policy'], `${p}: no unsafe-inline script`).not.toMatch(/script-src[^;]*'unsafe-inline'/);
        expect(h['cross-origin-opener-policy'], `${p}: COOP`).toBe('same-origin');
      }
      // AA-1111: a static route and an unknown path carry the set too.
      for (const p of ['/robots.txt', '/aa1111-no-such-page']) {
        const h = (await ctx.get(p, { maxRedirects: 0, timeout: 15000 })).headers();
        expect(h['strict-transport-security'], `${p}: HSTS`).toContain('max-age=63072000');
        expect(h['x-content-type-options'], `${p}: nosniff`).toBe('nosniff');
        expect(h['content-security-policy'], `${p}: CSP`).toContain("frame-ancestors 'none'");
        expect(h['content-security-policy'], `${p}: CSP default-src`).toContain("default-src 'self'");
        expect(h['cross-origin-opener-policy'], `${p}: COOP`).toBe('same-origin');
      }
      // AA-1111 (S294): on the agency host /crm/* is the CRM API behind the same edge; it sends nosniff + HSTS too.
      if (FARGATE) {
        const h = (await ctx.get('/crm/health', { maxRedirects: 0, timeout: 15000 })).headers();
        expect(h['strict-transport-security'], '/crm/health: HSTS').toContain('max-age=63072000');
        expect(h['x-content-type-options'], '/crm/health: nosniff').toBe('nosniff');
        expect(h['server'], '/crm/health: no server header').toBeUndefined();
      }
    } finally {
      await ctx.dispose();
    }
  });

  // AA-979 §4.5: the API-key sign-in page is gone on the agency host; old links land on the partner sign-in for good,
  // with the studio home as the destination (never next=/tenant-login, which would loop).
  test('/tenant-login answers 308 to the partner sign-in', async () => {
    // AA-1036 R3 slice 3: no API-key sign-in anywhere (local web included), so this holds on every target.
    const ctx = await apiContext();
    try {
      const res = await ctx.get('/tenant-login?x=1', { maxRedirects: 0, timeout: 15000 });
      expect(res.status(), 'GET /tenant-login').toBe(308);
      const loc = new URL(res.headers()['location'] ?? '', baseUrl());
      expect(loc.origin).toBe(new URL(baseUrl()).origin);
      expect(loc.pathname).toBe(SIGNED_OUT_PATH);
      expect(loc.searchParams.get('next')).toBe('/portal/dashboard');
    } finally {
      await ctx.dispose();
    }
  });

  // AA-1036: on the agency host the studio's old legal paths answer 308 to the agency web's /legal/* pages.
  test('/privacy and /terms move to /legal/* on the agency host', async () => {
    test.skip(!FARGATE, 'a local studio app serves the old legal paths itself');
    const ctx = await apiContext();
    try {
      for (const [from, to] of LEGAL_MOVES) {
        const res = await ctx.get(from, { maxRedirects: 0, timeout: 15000 });
        expect(res.status(), `GET ${from}`).toBe(308);
        expect(pathOf(res.headers()['location'] ?? ''), `GET ${from}`).toBe(to);
      }
    } finally {
      await ctx.dispose();
    }
  });

  // AA-886: both are studio pages (no redirect), marked as drafts and kept out of search engines.
  test('the legal pages are drafts (200, banner, noindex)', async () => {
    const ctx = await apiContext();
    try {
      for (const p of LEGAL_PAGES) {
        const res = await ctx.get(p, { maxRedirects: 0, timeout: 15000 });
        expect(res.status(), `GET ${p}`).toBe(200);
        const html = await res.text();
        expect(html, `${p}: draft banner`).toContain('Draft — pending legal review');
        expect(html, `${p}: noindex`).toMatch(/<meta name="robots" content="noindex/);
      }
    } finally {
      await ctx.dispose();
    }
  });

  test('tenant cookie is host-only, httpOnly and Secure', async () => {
    test.skip(!hasTenantState(), NO_LOGIN_REASON);
    const state = JSON.parse(fs.readFileSync(TENANT_STATE, 'utf8')) as {
      cookies: { name: string; domain: string; httpOnly: boolean; secure: boolean; sameSite: string }[];
    };
    const host = new URL(baseUrl()).hostname;
    const token = state.cookies.find((c) => c.name === 'cis_tenant_token');
    expect(token, 'cis_tenant_token not in the storage state').toBeTruthy();
    // A host-only cookie is stored with the exact host (no leading dot / parent domain).
    expect(token!.domain, 'cis_tenant_token must be host-only on the portal host').toBe(host);
    expect(token!.httpOnly).toBe(true);
    if (new URL(baseUrl()).protocol === 'https:') expect(token!.secure).toBe(true);
    expect(token!.sameSite).toBe('Lax');
  });
});
