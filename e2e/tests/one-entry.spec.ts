// e2e/tests/one-entry.spec.ts — AA-1261 (S309 decision D1, option A "one entry for agencies") on Dev:
//   1. The owner opens the bare host "/", signs in (managed login: e-mail, password, authenticator) and lands on their
//      work page with no app chooser and no refusal page: at most the shared agency chooser once (several agencies,
//      none remembered). Signed out and in again, the remembered place takes them straight back (no click after the
//      sign-in). Clicks after the sign-in are counted and written to the annotations.
//   2. A member (the agency's assistant, optional identity) never sees "No Content studio access", and a studio link
//      followed by a member without studio rights ends on their CRM work page.
//   3. Screenshots of the landing page at 1440 and 390 wide (and of the chooser when it shows), synthetic agencies only.
// Environment: as slice1.spec.ts (E2ECRM, E2ECRMPARTNER, E2ECRMEMAIL, E2ECRMPASSWORD, E2ECRMTOTP); optional
// E2ECRMASSISTANTEMAIL with E2ECRMASSISTANTPASSWORD / E2ECRMASSISTANTTOTP for the member path.
import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import { signIn, skipPasskeyOffer, type Credentials } from "../helpers/signin";

const env = (name: string) => (process.env[name] ?? "").trim().replace(/\/+$/, "");
const PARTNER = env("E2ECRMPARTNER");
const OWNER: Credentials = {
  email: env("E2ECRMEMAIL"),
  password: (process.env.E2ECRMPASSWORD ?? "").trim() || undefined,
  totpSecret: (process.env.E2ECRMTOTP ?? "").trim() || undefined,
};
const MEMBER: Credentials = {
  email: env("E2ECRMASSISTANTEMAIL"),
  password: (process.env.E2ECRMASSISTANTPASSWORD ?? "").trim() || undefined,
  totpSecret: (process.env.E2ECRMASSISTANTTOTP ?? "").trim() || undefined,
};
const SHOTS = "results";
const WORK_PAGES = ["/home", "/portal/dashboard"];
const REFUSAL = "/portal-access/none";

async function shot(page: Page, name: string) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/one-entry-${name}.png`, fullPage: false });
}

/** Every path the tab visits on the partner host (redirect hops included), to prove no refusal page was shown. */
function trackPaths(page: Page): string[] {
  const seen: string[] = [];
  page.on("framenavigated", (frame) => {
    if (frame !== page.mainFrame()) return;
    const u = new URL(frame.url());
    if (u.origin === PARTNER) seen.push(u.pathname);
  });
  return seen;
}

/**
 * From the bare host to the work page. Returns the clicks made AFTER the managed login (the shared chooser at most);
 * the managed login itself is three clicks (Next, Sign in, Verify) or two when e-mail and password share one form.
 */
async function enter(page: Page, who: Credentials): Promise<number> {
  await page.goto(`${PARTNER}/`);
  await signIn(page, who);
  await skipPasskeyOffer(page);
  let clicks = 0;
  await page.waitForURL((u) => u.origin === PARTNER && !u.pathname.startsWith("/auth/") && u.pathname !== "/start", { timeout: 60_000 });
  if (new URL(page.url()).pathname === "/select-agency") {
    await expect(page.getByTestId("agency-option").first()).toBeVisible({ timeout: 20_000 });
    await shot(page, "chooser-1440");
    // the first agency that can be opened (a locked one has no button)
    await page.getByTestId("agency-option").filter({ has: page.getByRole("button") }).first().getByRole("button").click();
    clicks += 1;
    await page.waitForURL((u) => WORK_PAGES.includes(u.pathname), { timeout: 60_000 });
  }
  return clicks;
}

/**
 * Sign out the way a person does: the app's same-origin POST /auth/sign-out (the CRM's and the chooser's sign-out
 * form), which clears the app cookies and ends the managed-login session on the auth domain (its logout URL), so the
 * next entry shows the managed login again. The remembered place (__Host-aa_last_place) is kept by design.
 */
async function signOut(page: Page) {
  const before = (await page.context().cookies(PARTNER)).some((c) => c.name.endsWith("aa_last_place"));
  await page.evaluate(() => {
    const form = document.createElement("form");
    form.method = "post";
    form.action = "/auth/sign-out";
    document.body.appendChild(form);
    form.submit();
  });
  await page.waitForURL((u) => u.origin === PARTNER && u.pathname === "/signed-out", { timeout: 60_000 });
  const after = await page.context().cookies(PARTNER);
  expect(after.some((c) => /aa_crm_s|aa_crm_r|cis_tenant_token/.test(c.name))).toBe(false);
  if (before) expect(after.some((c) => c.name.endsWith("aa_last_place"))).toBe(true);
}

test.describe("AA-1261 one entry for agencies on Dev", () => {
  test.skip(process.env.E2ECRM !== "1", "opt-in: run through e2e-dev.yml");
  test.setTimeout(300_000);
  test.beforeAll(() => {
    if (!PARTNER || !OWNER.email) throw new Error("missing E2ECRMPARTNER or E2ECRMEMAIL");
    if (!PARTNER.startsWith("https://")) throw new Error("origins must be https");
  });

  test("the owner lands on their work page in at most one click after the sign-in, then none", async ({ page }) => {
    const seen = trackPaths(page);
    const first = await enter(page, OWNER);
    expect(WORK_PAGES).toContain(new URL(page.url()).pathname);
    expect(first).toBeLessThanOrEqual(1);
    expect(seen).not.toContain(REFUSAL);
    expect(seen).not.toContain("/portal-access/select");
    for (const [w, h] of [[1440, 900], [390, 844]] as const) {
      await page.setViewportSize({ width: w, height: h });
      await shot(page, `owner-landing-${w}`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    // Signed out for real (app cookies gone, managed-login session ended; the remembered place kept like the
    // language): the managed login shows again, then back on the work page with no click.
    await signOut(page);
    const second = await enter(page, OWNER);
    expect(second).toBe(0);
    expect(WORK_PAGES).toContain(new URL(page.url()).pathname);
    test.info().annotations.push({ type: "clicks-after-sign-in", description: `first ${first}, then ${second}` });
  });

  test("a member never sees the studio refusal page, even through a studio link", async ({ page }) => {
    test.skip(!MEMBER.email, "no member identity (E2ECRMASSISTANTEMAIL) on this run");
    const seen = trackPaths(page);
    const clicks = await enter(page, MEMBER);
    expect(clicks).toBeLessThanOrEqual(1);
    expect(WORK_PAGES).toContain(new URL(page.url()).pathname);
    for (const [w, h] of [[1440, 900], [390, 844]] as const) {
      await page.setViewportSize({ width: w, height: h });
      await shot(page, `member-landing-${w}`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${PARTNER}/portal/dashboard`);
    await page.waitForURL((u) => WORK_PAGES.includes(u.pathname), { timeout: 60_000 });
    await page.waitForLoadState("domcontentloaded");
    expect(seen).not.toContain(REFUSAL);
    // A member without studio rights has no studio link in the CRM either.
    if (new URL(page.url()).pathname === "/home") {
      await expect(page.getByTestId("crm-home")).toBeVisible({ timeout: 20_000 });
    }
  });
});
