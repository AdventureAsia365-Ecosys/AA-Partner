// e2e/visual/visual.spec.ts
// AA-1008 (S1d/S2c, root ADR 0016 decision 9) — the visual run of the agency app (AA-Partner web: CRM + Content studio).
// For every selected page of pages.ts, in the project's viewport (1440 x 900 or 390 x 844) and both themes:
//   - no page-level horizontal overflow: the document (`scrollWidth` of html / body vs the viewport) and the kit frames
//     (PageFrame `[data-kit-frame]`, the ShellFrame `<main>`: a frame that scrolls on its own hides a wide child from
//     the document's scrollWidth; lesson S254); the widest offenders are named;
//   - no console error and no uncaught page error (allowlist.json for known noise);
//   - no failed same-origin request (status >= 400 or a network failure), except the document's own expected status;
//   - a kit frame is on the page unless the page says frame: false; the theme applied (`<html data-theme>`);
//   - AA-1131: every visible form control, dialog and icon button has an accessible name (a11yNames.ts). A control the
//     kit core renders (a data-kit-* hook) must be named on every page, and every control on the kit gallery; a page's
//     own unnamed controls elsewhere are listed in the report (`unnamed`), not failed;
//   - a PNG of the page (the inner scroll region grown into the viewport first);
//   - AA-1201: an axe record (axe.ts), gated by the workflow against visual/axe-baseline.json.
// Each result goes to visual/results/report/<page>__<viewport>__<theme>.json (from e2e/); summary.mjs merges them.
// Read-only: the run only navigates.
//
// Selection (env): VISUAL_AUTH public | signed (default public); VISUAL_SLUGS a comma list of slugs or "all" (default
// all), from changed-pages.mjs; VISUAL_GALLERY=1 adds the gated gallery (a KIT_GALLERY=1 server only); VISUAL_SELFTEST=1
// runs only the planted-overflow pages (expected to fail: the workflow checks they did). Signed runs load the studio
// smoke's storage state (the e2e studio user, project visual-setup); a page that session is sent away from is skipped.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { unnamedControls } from "./a11yNames";
import { recordAxe } from "./axe";
import { PAGES, selectPages } from "./pages";
import { TENANT_STATE } from "../smoke-portal/smoke-helpers";
import { hasTenantState, NO_LOGIN_REASON } from "../smoke-portal/portal-helpers";

const THEMES = ["light", "dark"] as const;
const OUT = path.join(__dirname, "results");
const REPORT_DIR = path.join(OUT, "report");
const SHOT_DIR = path.join(OUT, "shots");
const ALLOW = JSON.parse(fs.readFileSync(path.join(__dirname, "allowlist.json"), "utf8")) as {
  console: { match: string; why: string }[];
  requests: { match: string; why: string }[];
};
const allowed = (list: { match: string }[], text: string) => list.some((a) => text.includes(a.match));

const AUTH = process.env.VISUAL_AUTH === "signed" ? "signed" : "public";
const SLUGS = (process.env.VISUAL_SLUGS ?? "all").trim();
const GALLERY = process.env.VISUAL_GALLERY === "1";
const SELFTEST = process.env.VISUAL_SELFTEST === "1";

if (AUTH === "signed" && fs.existsSync(TENANT_STATE)) test.use({ storageState: TENANT_STATE });

// S301: a request budget for a deployed host. The edge WAF of the agency host blocks one viewer past 5000 requests in
// 5 minutes (429, rule CloudFrontViewerRateLimit, root AA-1165); a run over every page (a kit or shell change) from one
// runner passed it, so every page after went red and the security alarm fired on our own run. The run counts its own
// same-origin requests over a sliding 5-minute window and waits before the next page when the window is near the
// limit; the WAF rule stays as it is. A run against the in-runner server (localhost) has no budget. The request
// times live in a file, not only in memory: Playwright starts a new worker process for the next project (1440, then 390)
// and after a failed test, so a counter in memory goes back to 0 halfway (CIS admin #1914 went red on that, S314).
const DEPLOYED = !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(process.env.BASE_URL ?? "http://localhost:3005");
const WINDOW_MS = 300_000;
const BUDGET = Number(process.env.VISUAL_REQUEST_BUDGET ?? 4000); // 80 % of the WAF limit
const SENT_FILE = path.join(os.tmpdir(), "aa-partner-visual-request-times.log");
const sent: number[] = DEPLOYED ? readSent(SENT_FILE, Date.now()) : [];

/** The request times earlier worker processes of this machine wrote, those of the last window only (no file = none). */
function readSent(file: string, now: number, windowMs = WINDOW_MS): number[] {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split("\n").map(Number).filter((t) => t > now - windowMs && t <= now);
}

function recordSent(now: number): void {
  sent.push(now);
  fs.appendFileSync(SENT_FILE, `${now}\n`);
}

/** Milliseconds to wait before the next page so the last 5 minutes stay under the budget (0 = go now). */
function budgetWait(times: number[], now: number, budget = BUDGET, windowMs = WINDOW_MS): number {
  while (times.length && times[0] <= now - windowMs) times.shift();
  if (times.length < budget) return 0;
  return times[times.length - budget] + windowMs - now + 1_000;
}

/** The overflow probe: the document and every kit frame, with the five widest offenders. */
async function probeOverflow(page: Page) {
  // The configured viewport width, not window.innerWidth: a mobile (isMobile) page that overflows widens its layout
  // viewport to the content, so innerWidth grows with the overflow and the document never looks wider than it.
  const width = page.viewportSize()?.width ?? 0;
  return page.evaluate((configured) => {
    const vw = configured || window.innerWidth;
    const doc = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
    const name = (el: Element) =>
      el.tagName.toLowerCase() + (el.id ? `#${el.id}` : "") +
      (el.getAttribute("data-testid") ? `[data-testid=${el.getAttribute("data-testid")}]` : "") +
      (typeof el.className === "string" && el.className ? `.${el.className.split(" ").slice(0, 2).join(".")}` : "");
    const frames = [...document.querySelectorAll<HTMLElement>('[data-kit-frame], [data-kit-shell="main"]')]
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((el) => ({ frame: name(el), scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
    const offenders = [...document.querySelectorAll<HTMLElement>("body *")]
      .filter((el) => {
        if (el.closest('[data-kit-scroll], [data-kit-shell="sidebar"], [aria-hidden="true"]')) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.right > vw + 1;
      })
      .sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right)
      .slice(0, 5)
      .map((el) => `${name(el)} (right ${Math.round(el.getBoundingClientRect().right)})`);
    return { doc, vw, frames, offenders };
  }, width);
}

/** Grow the viewport height to the tallest inner scroll region (bounded), so a full-page PNG shows the whole page. */
async function growToContent(page: Page) {
  const vp = page.viewportSize() ?? { width: 1440, height: 900 };
  const hidden = await page.evaluate(() => {
    let h = 0;
    for (const el of Array.from(document.body.querySelectorAll<HTMLElement>("*"))) {
      if (el.clientHeight < window.innerHeight * 0.5) continue;
      const oy = getComputedStyle(el).overflowY;
      if (oy === "auto" || oy === "scroll") h = Math.max(h, el.scrollHeight - el.clientHeight);
    }
    return Math.ceil(h);
  });
  if (hidden > 1) await page.setViewportSize({ width: vp.width, height: Math.min(vp.height + hidden, 16000) });
  return vp;
}

/** AA-1450: the pages whose agency account menu is opened for axe (one CRM page, one studio page: one shared top bar). */
const ACCOUNT_MENU_SLUGS = new Set(["home", "portal-dashboard"]);

async function recordAccountMenuAxe(page: Page, pagePath: string, variant: string): Promise<void> {
  const trigger = page.getByTestId("agency-account-menu");
  if (!(await trigger.isVisible().catch(() => false))) return;
  await trigger.click();
  const menu = page.getByTestId("agency-account-actions");
  if (await menu.waitFor({ state: "visible", timeout: 5_000 }).then(() => true, () => false)) {
    await recordAxe(page, pagePath, `${variant} account-menu`);
  }
  await page.keyboard.press("Escape");
}

for (const p of selectPages(PAGES, { auth: AUTH, slugs: SLUGS, gallery: GALLERY, selftest: SELFTEST })) {
  for (const theme of THEMES) {
    test(`${p.slug} ${theme}`, async ({ page, baseURL }, info) => {
      if (AUTH === "signed") test.skip(!hasTenantState(), NO_LOGIN_REASON);
      const viewport = info.project.name.replace(/^visual-(signed-)?/, "");
      const origin = new URL(baseURL ?? "http://localhost:3005").origin;
      const consoleErrors: string[] = [];
      const failed: string[] = [];
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      await page.addInitScript((t) => {
        try {
          window.localStorage.setItem("cis_theme", t);
        } catch {
          /* storage blocked: the emulated colour scheme gives the same theme */
        }
      }, theme);
      const docUrl = new URL(p.path, origin).toString();
      page.on("console", (m) => {
        if (m.type() !== "error" || allowed(ALLOW.console, m.text())) return;
        // Chromium logs the document's own non-200 answer ("Failed to load resource: … 404"): expected on the 404 page.
        if (p.status && m.location().url === docUrl && m.text().startsWith("Failed to load resource")) return;
        consoleErrors.push(m.text().slice(0, 300));
      });
      page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e.message.slice(0, 300)}`));
      page.on("requestfailed", (r) => {
        if (r.failure()?.errorText === "net::ERR_ABORTED") return; // cancelled by the page itself (a prefetch)
        if (r.url().startsWith(origin) && !allowed(ALLOW.requests, r.url())) failed.push(`${r.failure()?.errorText ?? "failed"} ${r.url()}`);
      });
      page.on("response", (r) => {
        const url = r.url();
        // A redirect is not a failure ("/" sends a visitor on); the page it lands on is checked by its own answer.
        if (r.status() >= 300 && r.status() < 400) return;
        if (!url.startsWith(origin) || allowed(ALLOW.requests, url)) return;
        const expected = url === docUrl ? (p.status ?? 200) : null;
        if (expected !== null ? r.status() !== expected : r.status() >= 400) failed.push(`${r.status()} ${url}`);
      });

      if (DEPLOYED) {
        page.on("request", (r) => {
          if (r.url().startsWith(origin)) recordSent(Date.now());
        });
        const wait = budgetWait(sent, Date.now());
        if (wait > 0) {
          info.setTimeout(info.timeout + wait);
          console.log(`request budget: ${sent.length} requests in the last 5 min, waiting ${Math.ceil(wait / 1000)} s`);
          await new Promise((r) => setTimeout(r, wait));
        }
      }
      const res = await page.goto(p.path, { waitUntil: "load" });
      // Every wait has its own ceiling (lesson S220: a polling page never reaches networkidle).
      await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
      await page.evaluate(() => document.fonts.ready.then(() => true));

      // A signed-in page the e2e user's session is sent away from (no CRM membership, a sign-in step): skipped, named.
      const landed = new URL(page.url());
      const wantedPath = new URL(docUrl).pathname;
      const redirectedTo = AUTH === "signed" && (landed.origin !== origin || landed.pathname !== wantedPath)
        ? `${landed.origin === origin ? "" : landed.host}${landed.pathname}`
        : null;

      const appliedTheme = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
      const hasFrame = (await page.locator('[data-kit-frame], [data-kit-shell="main"]').count()) > 0;
      const overflow = await probeOverflow(page);
      const unnamed = await unnamedControls(page).catch(() => []);
      // The gate: kit-rendered controls everywhere, every control on the gallery (not on its self-test plants).
      const unnamedGate = p.gallery && !p.selftest ? unnamed : unnamed.filter((u) => u.kit);

      // AA-1201: axe on every page that opened as asked (not a redirected signed-in page, not a self-test plant), before
      // the viewport grows for the PNG.
      if (!redirectedTo && !p.selftest) await recordAxe(page, p.path, `${viewport} ${theme}`);
      // AA-1450 (S316 live check): the agency account menu open (axe critical aria-required-children was only visible
      // with it open). On the two shell pages, when the trigger shows: open, record under "<variant> account-menu", close.
      if (!redirectedTo && ACCOUNT_MENU_SLUGS.has(p.slug)) await recordAccountMenuAxe(page, p.path, `${viewport} ${theme}`);

      const name = `${p.slug}__${viewport}__${theme}`;
      if (!redirectedTo) {
        fs.mkdirSync(SHOT_DIR, { recursive: true });
        const vp = await growToContent(page);
        await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`), fullPage: true });
        await page.setViewportSize(vp);
      }

      const result = {
        page: p.slug, path: p.path, auth: p.auth, viewport, theme, selftest: p.selftest ?? null,
        status: res?.status() ?? null, appliedTheme, hasFrame, frameExpected: p.frame !== false, overflow,
        consoleErrors, failedRequests: failed, redirectedTo, unnamed, unnamedGate,
      };
      fs.mkdirSync(REPORT_DIR, { recursive: true });
      fs.writeFileSync(path.join(REPORT_DIR, `${name}.json`), JSON.stringify(result, null, 1));

      test.skip(!!redirectedTo, `the e2e user's session is sent to ${redirectedTo}`);
      expect.soft(res?.status(), "document status").toBe(p.status ?? 200);
      expect.soft(appliedTheme, "data-theme on <html>").toBe(theme);
      if (p.frame !== false) expect.soft(hasFrame, "a kit frame ([data-kit-frame] or the shell <main>) is on the page").toBe(true);
      expect.soft(overflow.doc, `page scrolls sideways: ${overflow.offenders.join(", ")}`).toBeLessThanOrEqual(overflow.vw + 1);
      expect.soft(overflow.frames, `the page frame scrolls sideways: ${overflow.offenders.join(", ")}`).toEqual([]);
      expect.soft(consoleErrors, "console errors").toEqual([]);
      expect.soft(failed, "failed same-origin requests").toEqual([]);
      expect.soft(unnamedGate, "controls with no accessible name (kit controls, or any on the kit gallery)").toEqual([]);
    });
  }
}
