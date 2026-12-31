// e2e/mobile/phone-flows.spec.ts — AA-1386 (CRM mobile Phase 0, advisory S305 §4.2 item 1): the three agency phone
// flows at phone size, measured: (1) the bell, (2) replying to a client (the trip's messages, the AI draft and its
// notice; and from the Inbox), (3) marking a task done; plus the managed login itself (the first screen of the installed app is always
// sign-in: it keeps its own cookie jar). Per step: taps from the flow's start, scroll depth to the target, the page's
// timings (TTFB, FCP, LCP, the longest interaction as the INP proxy, CLS), the script's own tap-to-ready time and the
// layout audit of metrics.ts. Config and options: playwright.mobile.config.ts. Opt-in (E2ECRMMOBILE=1), Dev only.
//
// Read-only by default: nothing is sent to a client. MOBILE_WRITE=1 taps "Done" on one open task and reopens it;
// MOBILE_AI_DRAFT=1 writes one AI draft (and discards it).
import { expect, test, type Locator, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { freshTotp } from "../helpers/totp";
import { OBSERVER_SCRIPT, collectBoxes, pageNow, readTimings, scrollScreensTo } from "./collect";
import { auditBoxes, baselinesOf, summarise, type Baselines, type StepResult } from "./metrics";

const PARTNER = (process.env.E2ECRMPARTNER ?? "").replace(/\/+$/, "");
const EMAIL = (process.env.E2ECRMEMAIL ?? "").trim();
const PASSWORD = (process.env.E2ECRMPASSWORD ?? "").trim();
const TOTP_SECRET = (process.env.E2ECRMTOTP ?? "").trim();
const WRITE = process.env.MOBILE_WRITE === "1";
const AI_DRAFT = process.env.MOBILE_AI_DRAFT === "1";
const OUT = path.join("results", "mobile", process.env.MOBILE_RUN ?? "run");
const READY_MS = 30_000;
const LOST_TAP_MS = 4_000;
const BASELINES = "baselines.json";

class Recorder {
  readonly steps: StepResult[] = [];
  lostTaps = 0;
  private n = 0;
  constructor(
    private readonly page: Page,
    readonly device: string,
  ) {}

  /** Tap `target` and wait for `ready`; returns the tap's page time (null after a navigation) and the elapsed ms. */
  async tap(target: Locator, ready: Locator): Promise<{ since: number | null; elapsed: number; lost: boolean }> {
    const before = this.page.url();
    const since = await pageNow(this.page).catch(() => null);
    const t0 = Date.now();
    await target.tap({ timeout: READY_MS });
    let lost = false;
    if (!(await ready.isVisible().catch(() => false))) {
      try {
        await expect(ready).toBeVisible({ timeout: LOST_TAP_MS });
      } catch {
        // A tap before the page is hydrated does nothing (no handler yet): a person taps again. Counted once, noted.
        lost = true;
        await target.tap({ timeout: READY_MS });
        await expect(ready).toBeVisible({ timeout: READY_MS });
      }
    }
    const elapsed = Date.now() - t0;
    if (lost) this.lostTaps += 1;
    const navigated = new URL(this.page.url()).pathname !== new URL(before).pathname;
    return { since: navigated ? null : since, elapsed, lost };
  }

  async record(
    flow: string,
    step: string,
    taps: number,
    opts: { since?: number | null; elapsed?: number | null; scrollTo?: string; note?: string; audit?: boolean; lost?: boolean } = {},
  ): Promise<StepResult> {
    await this.page.waitForLoadState("load", { timeout: READY_MS }).catch(() => undefined);
    await this.page.waitForTimeout(600); // let late paints and layout shifts land (bounded, no networkidle: the shell polls)
    const timings = await readTimings(this.page, opts.since ?? null, opts.elapsed ?? null);
    const scrollScreens = opts.scrollTo ? await scrollScreensTo(this.page, opts.scrollTo) : null;
    let layout = null;
    if (opts.audit !== false) {
      const raw = await collectBoxes(this.page);
      layout = auditBoxes(raw.boxes, raw.viewport, raw.scrollWidth);
    }
    this.n += 1;
    const file = `${this.device}-${String(this.n).padStart(2, "0")}-${flow}-${step}.png`.replace(/[^a-z0-9.-]+/gi, "-");
    let screenshot: string | null = null;
    if (opts.audit !== false) {
      await this.page.screenshot({ path: path.join(OUT, file), timeout: READY_MS }).catch(() => undefined);
      screenshot = file;
    }
    const url = new URL(this.page.url());
    const result: StepResult = {
      device: this.device,
      flow,
      step,
      url: url.origin === PARTNER ? url.pathname.replace(/[0-9a-f-]{36}/g, "<id>") : `${url.host}${url.pathname}`,
      taps,
      scrollScreens,
      timings,
      layout,
      screenshot,
      note: [opts.note, opts.lost ? "first tap lost (page not hydrated yet), tapped again" : null].filter(Boolean).join("; ") || undefined,
    };
    this.steps.push(result);
    return result;
  }
}

function writeResults(device: string, steps: StepResult[], engine: string) {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, `${device}.json`), JSON.stringify({ device, engine, steps }, null, 2));
  const all: StepResult[] = [];
  const engines: Record<string, string> = {};
  for (const f of fs.readdirSync(OUT).filter((x) => x.endsWith(".json") && x !== BASELINES)) {
    const d = JSON.parse(fs.readFileSync(path.join(OUT, f), "utf8")) as { device: string; engine: string; steps: StepResult[] };
    all.push(...d.steps);
    engines[d.device] = d.engine;
  }
  const bFile = path.join(OUT, BASELINES);
  const baselines = fs.existsSync(bFile) ? (JSON.parse(fs.readFileSync(bFile, "utf8")) as Baselines) : null;
  fs.writeFileSync(path.join(OUT, "summary.md"), summarise(all, { started: process.env.MOBILE_RUN ?? "", base: "the Dev partner host", engine: engines }, baselines));
}

/** Whether the element matching `selector` is the topmost element at its own centre (nothing covers it). */
async function tappable(page: Page, selector: string): Promise<boolean> {
  await page.waitForTimeout(350); // the drawer and group animations
  return page.evaluate((sel) => {
    for (const el of Array.from(document.querySelectorAll(sel))) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (hit && (hit === el || el.contains(hit))) return true;
    }
    return false;
  }, selector);
}

async function visible(l: Locator, ms = 3_000): Promise<boolean> {
  return l.isVisible({ timeout: ms }).catch(() => false);
}

/** Managed login with the partner pool (password, then the authenticator code), counting the taps a person makes. */
async function signInCounted(page: Page, rec: Recorder): Promise<number> {
  let taps = 0;
  const email = page.getByLabel(/email/i).first();
  await expect(email).toBeVisible({ timeout: READY_MS });
  await page.waitForLoadState("load").catch(() => undefined);
  await rec.record("sign-in", "managed-login-first-screen", 0, { note: "Cognito managed login" });
  const nextButton = () => page.getByRole("button", { name: /^(next|sign in|continue|submit|verify)$/i }).first();
  await email.tap();
  taps += 1;
  await email.fill(EMAIL);
  const password = page.getByLabel(/^password$/i).first();
  if (!(await visible(password, 1_500))) {
    await nextButton().tap();
    taps += 1;
  }
  await expect(password).toBeVisible({ timeout: READY_MS });
  await password.tap();
  taps += 1;
  await password.fill(PASSWORD);
  await nextButton().tap();
  taps += 1;
  const code = page.getByLabel(/code/i).first();
  await expect(code).toBeVisible({ timeout: READY_MS });
  // The code screen is measured for layout only by its taps: never screenshotted (the code is a live credential).
  await code.tap();
  taps += 1;
  await code.fill(await freshTotp(TOTP_SECRET));
  await nextButton().tap();
  taps += 1;
  const skip = page.getByRole("button", { name: /skip|not now|later/i }).first();
  if (await visible(skip, 5_000)) {
    await skip.tap();
    taps += 1;
  }
  await page.waitForURL((u) => u.origin === PARTNER, { timeout: READY_MS });
  if (new URL(page.url()).pathname === "/select-agency") {
    await page.getByTestId("agency-option").first().getByRole("button").tap();
    taps += 1;
  }
  return taps;
}

/**
 * Open the phone menu and, when the link sits in a closed sidebar group, that group (a person knows which one holds
 * it). Returns the taps used; with `record`, each opened layer is a step of `flow`.
 */
async function openNavTo(page: Page, rec: Recorder, flow: string, href: string, record = true): Promise<number> {
  let taps = 0;
  const sel = `a[href="${href}"]`;
  const menu = page.locator('[data-crm="menu-button"] button:visible').first();
  if (await visible(menu)) {
    const r = await rec.tap(menu, page.locator('[data-crm="sidebar"]:visible').first());
    taps += 1;
    if (record) await rec.record(flow, "menu-open", taps, r);
  }
  if (await tappable(page, sel)) return taps;
  const ids = await page.locator('[data-nav-group][data-open="false"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-nav-group") ?? ""));
  for (const id of ids) {
    const toggle = page.locator(`[data-nav-group="${id}"] button`).first();
    await toggle.tap();
    if (await tappable(page, sel)) {
      taps += 1;
      if (record) await rec.record(flow, `nav-group-${id}-open`, taps);
      return taps;
    }
    await toggle.tap();
  }
  return taps;
}

test("agency phone flows: measure taps, timings and layout", async ({ page, context, browserName }, info) => {
  test.skip(process.env.E2ECRMMOBILE !== "1", "opt-in: E2ECRMMOBILE=1 (see playwright.mobile.config.ts)");
  expect(PARTNER, "E2ECRMPARTNER").toMatch(/^https:\/\//);
  expect(EMAIL && PASSWORD && TOTP_SECRET, "E2ECRMEMAIL, E2ECRMPASSWORD and E2ECRMTOTP").toBeTruthy();
  fs.mkdirSync(OUT, { recursive: true });
  const device = info.project.name;
  const engine = `${browserName}${browserName === "chromium" && device.startsWith("iphone") ? " (iPhone viewport, touch and user agent)" : ""}`;
  await context.addInitScript(OBSERVER_SCRIPT);
  const rec = new Recorder(page, device);

  try {
    // 0. Sign-in, as the first launch of an installed app does it (start URL /home?launch=app; the marker is only
    // read by the sign-in logs, AA-1386 spike).
    const t0 = Date.now();
    await page.goto(`${PARTNER}/home?launch=app`, { timeout: READY_MS });
    const signInTaps = await signInCounted(page, rec);
    const home = page.locator('[data-testid="crm-bell"]').first();
    await expect(home).toBeVisible({ timeout: READY_MS });
    await rec.record("sign-in", "home-after-sign-in", signInTaps, { elapsed: Date.now() - t0, note: "elapsed = start URL to home, incl. typing" });

    // 1. The bell: open it, then its first item.
    await page.goto(`${PARTNER}/home`, { timeout: READY_MS });
    await expect(home).toBeVisible({ timeout: READY_MS });
    await rec.record("bell", "home", 0, { scrollTo: '[data-testid="crm-bell"]' });
    const bellButton = page.locator('[data-testid="crm-bell"] button').first();
    const list = page.getByTestId("crm-bell-list");
    let r = await rec.tap(bellButton, list);
    const items = list.locator('a[href^="/pipeline/"]');
    const count = await items.count();
    await rec.record("bell", "list-open", 1, { ...r, note: `${count} item(s)` });
    let tripFrom = "bell";
    let tripTaps = 2;
    if (count > 0) {
      r = await rec.tap(items.first(), page.getByTestId("trip-messages"));
      await rec.record("bell", "trip-from-bell", 2, { ...r, scrollTo: '[data-testid="messages-composer"]', note: "scroll = to the e-mail composer" });
    } else {
      // No bell item: reach a trip through the pipeline instead (menu, Pipeline, a card).
      tripFrom = "pipeline";
      await bellButton.tap();
      tripTaps = await openNavTo(page, rec, "bell", "/pipeline", false);
      await rec.tap(page.locator('a[href="/pipeline"]:visible').first(), page.getByRole("heading", { level: 1 }).first());
      tripTaps += 1;
      const card = page.locator('a[href^="/pipeline/"]:visible').first();
      if (!(await visible(card, 5_000)) && (await visible(page.getByTestId("owner-anyone"), 1_000))) {
        // The board opens on "my trips": widen it to everyone's.
        await rec.tap(page.getByTestId("owner-anyone").first(), page.getByTestId("board"));
        tripTaps += 1;
      }
      if (await visible(card, 5_000)) {
        r = await rec.tap(card, page.getByTestId("trip-messages"));
        tripTaps += 1;
        await rec.record("bell", "trip-from-pipeline", tripTaps, { ...r, scrollTo: '[data-testid="messages-composer"]', note: "no bell item" });
      } else {
        tripFrom = "none";
        await rec.record("bell", "pipeline-empty", tripTaps, { note: "no bell item and no trip: the reply flow is skipped" });
      }
    }

    // 2. Reply to the client on the trip: the AI draft panel and drawer, its notice, then the composer field.
    let taps = tripTaps;
    const draftPanel = page.getByTestId("ai-draft");
    if (tripFrom === "none") {
      // nothing to reply to in this agency
    } else if (await visible(draftPanel)) {
      await rec.record("reply", "trip-ai-draft-panel", taps, { scrollTo: '[data-testid="ai-draft"]', note: `trip via ${tripFrom}; scroll = to the AI draft panel` });
      const unavailable = page.getByTestId("ai-draft-unavailable");
      if (await visible(unavailable, 1_000)) {
        const state = await draftPanel.locator("[data-state]").first().getAttribute("data-state").catch(() => null);
        await rec.record("reply", "ai-draft-unavailable", taps, { note: `AI draft state "${state ?? "?"}" (plan or agency setting)` });
      } else {
        const open = page.getByTestId("ai-draft-open").first();
        await open.scrollIntoViewIfNeeded();
        r = await rec.tap(open, page.getByTestId("ai-draft-drawer"));
        taps += 1;
        await rec.record("reply", "ai-draft-drawer", taps, { ...r, scrollTo: '[data-testid="ai-draft-write"]', note: "scroll = to Write draft inside the drawer" });
        if (AI_DRAFT) {
          const message = page.getByTestId("ai-draft-form").locator("textarea").first();
          if (((await message.inputValue().catch(() => "")) ?? "").trim() === "") {
            await message.tap();
            taps += 1;
            await message.fill("Hello, could you suggest a 5 day itinerary for two adults in Vietnam next March?");
          }
          r = await rec.tap(page.getByTestId("ai-draft-write").first(), page.getByTestId("ai-draft-result"));
          taps += 1;
          const notice = page.getByTestId("ai-draft-drawer").locator("[data-ai-notice]");
          await rec.record("reply", "ai-draft-result", taps, { ...r, note: `AI notice visible: ${await visible(notice.first(), 2_000)}` });
          await page.getByTestId("ai-draft-discard").first().tap().catch(() => undefined);
        }
        await page.keyboard.press("Escape");
        await page.waitForTimeout(400);
      }
    } else {
      await rec.record("reply", "trip-no-ai-draft-panel", taps, { note: `trip via ${tripFrom}` });
    }
    const composer = page.getByTestId("messages-composer").locator("textarea").first();
    if (tripFrom === "none") {
      // skipped above
    } else if (await visible(composer, 2_000)) {
      await composer.scrollIntoViewIfNeeded();
      await composer.tap();
      taps += 1;
      await rec.record("reply", "composer-focused", taps, { note: "then paste + Send = 2 more taps (not sent)" });
    } else {
      await rec.record("reply", "no-composer", taps, { note: "no e-mail composer on this trip (mailbox or client e-mail missing)" });
    }

    // 2b. The same reply from the Inbox (AA-1333): menu, Inbox, a conversation, the composer. The trip page is never
    // opened and nothing is scrolled: the composer stands at the foot of the open conversation.
    await page.goto(`${PARTNER}/home`, { timeout: READY_MS });
    await expect(home).toBeVisible({ timeout: READY_MS });
    taps = await openNavTo(page, rec, "reply", "/inbox", false);
    await rec.tap(page.locator('a[href="/inbox"]:visible').first(), page.getByTestId("crm-inbox"));
    taps += 1;
    const waiting = page.getByTestId("inbox-list").locator("[data-conversation]").first();
    if (await visible(waiting, 5_000)) {
      r = await rec.tap(waiting, page.getByTestId("inbox-with"));
      taps += 1;
      const inComposer = '[data-testid="messages-composer"] textarea, [data-testid="texts-composer"] textarea';
      const step = await rec.record("reply", "inbox-conversation", taps, { ...r, scrollTo: inComposer, note: "scroll = to the text field; null = no text field (unmatched, or a template is needed)" });
      expect(step.scrollScreens ?? 0, "the Inbox composer is on the first screen").toBe(0);
    } else {
      await rec.record("reply", "inbox-nobody-waiting", taps, { note: "no conversation waits for a reply" });
    }

    // 3. Mark a task done: menu, Tasks, Done.
    await page.goto(`${PARTNER}/home`, { timeout: READY_MS });
    await expect(home).toBeVisible({ timeout: READY_MS });
    taps = await openNavTo(page, rec, "task", "/tasks");
    r = await rec.tap(page.locator('a[href="/tasks"]:visible').first(), page.getByTestId("tasks-board"));
    taps += 1;
    const openTask = page.locator('[data-testid="task-line"]').filter({ has: page.locator('[data-testid="task-toggle"] button') }).first();
    const hasTask = await visible(openTask, 3_000);
    await rec.record("task", "tasks-page", taps, { ...r, scrollTo: '[data-testid="task-toggle"]', note: hasTask ? "scroll = to the first Done button" : "no open task" });
    if (hasTask) {
      const toggle = openTask.locator('[data-testid="task-toggle"] button');
      const label = ((await toggle.textContent()) ?? "").trim();
      if (WRITE && /done/i.test(label)) {
        await toggle.scrollIntoViewIfNeeded();
        const before = await page.locator('[data-testid="task-line"]').count();
        const t1 = Date.now();
        const sent = page.waitForResponse((res) => /\/bff\/tasks\/[^/]+\/status$/.test(new URL(res.url()).pathname) && res.request().method() === "POST", { timeout: READY_MS });
        await toggle.tap();
        const res = await sent;
        // The done task leaves "My tasks" after the refresh: wait for the list to shrink (bounded).
        await expect.poll(() => page.locator('[data-testid="task-line"]').count(), { timeout: READY_MS }).toBeLessThan(before);
        taps += 1;
        await rec.record("task", "marked-done", taps, { elapsed: Date.now() - t1, note: `status ${res.status()}; then reopened by the script` });
        // Put the synthetic agency back as it was: reopen the same task through the page's own BFF call.
        const taskPath = new URL(res.url()).pathname;
        const reopened = await page.evaluate(async (p) => {
          const r = await fetch(p, { method: "POST", credentials: "same-origin", headers: { Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify({ status: "open" }) });
          return r.status;
        }, taskPath);
        expect(reopened, "reopen the task the script marked done").toBeLessThan(300);
      } else {
        await rec.record("task", "done-button-reached", taps, { note: "read-only: Done = 1 more tap", audit: false });
      }
    }

    // 4. Baselines through the product's own report (owner role; numbers only): first-reply median over 90 days,
    // conversations unanswered for 24 h, quiet leads. Read once per run (the first device).
    if (!fs.existsSync(path.join(OUT, BASELINES))) {
      const report = await page.evaluate(async () => {
        const r = await fetch("/bff/reports/summary?period=90d", { credentials: "same-origin", headers: { Accept: "application/json" } });
        return { status: r.status, body: r.ok ? ((await r.json()) as unknown) : null };
      });
      fs.writeFileSync(path.join(OUT, BASELINES), JSON.stringify(baselinesOf(report.status, report.body), null, 2));
    }
  } finally {
    writeResults(device, rec.steps, engine);
  }
});
