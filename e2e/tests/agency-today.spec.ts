// e2e/tests/agency-today.spec.ts — AA-1395 (root ADR 0025 decision 8, Jira PR-38) on Dev: every agency member lands on
// the agency Today (CRM Home) with the role strip above "What you sell" (AA tours with AA's prices to the agency).
//   1. The owner: the owner strip ("Today · Owner"), AA tours with AA prices and the "All AA prices" link; Settings >
//      Team shows the "AA prices for every member" switch.
//   2. The consultant (= the CRM agent; optional identity): the consultant strip ("Today · Consultant") with the rows of
//      their trips by next step (a row with a count shows in its band, a zero folds into the empty queues list).
//   3. The assistant (optional identity, no Content studio seat): the assistant strip with its note (AA tours and prices
//      are read only for them), AA tours with AA prices while the owner's switch is on (the default), never the studio
//      refusal page, and no CSV download on the AA prices page.
//   4. Screenshots of each landing at 1440 and 390 wide (synthetic agencies only).
// The switch off (prices hidden for the assistant) is a live step the orchestrator runs by hand on Dev (it changes the
// agency's setting): .tmp-session/S311/l8/ in the root workspace.
// Environment: as one-entry.spec.ts (E2ECRM, E2ECRMPARTNER, E2ECRMEMAIL, E2ECRMPASSWORD, E2ECRMTOTP; optional
// E2ECRMAGENTEMAIL with E2ECRMAGENTPASSWORD / E2ECRMAGENTTOTP, and E2ECRMASSISTANTEMAIL with E2ECRMASSISTANTPASSWORD /
// E2ECRMASSISTANTTOTP).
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
const AGENT: Credentials = {
  email: env("E2ECRMAGENTEMAIL"),
  password: (process.env.E2ECRMAGENTPASSWORD ?? "").trim() || undefined,
  totpSecret: (process.env.E2ECRMAGENTTOTP ?? "").trim() || undefined,
};
const ASSISTANT: Credentials = {
  email: env("E2ECRMASSISTANTEMAIL"),
  password: (process.env.E2ECRMASSISTANTPASSWORD ?? "").trim() || undefined,
  totpSecret: (process.env.E2ECRMASSISTANTTOTP ?? "").trim() || undefined,
};
const SHOTS = "results";
const REFUSAL = "/portal-access/none";

async function shot(page: Page, name: string) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/agency-today-${name}.png`, fullPage: true });
}

/** Sign in from the bare host and open the CRM Home (the chooser, if it shows, picks the first agency). */
async function home(page: Page, who: Credentials): Promise<string[]> {
  const seen: string[] = [];
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame() && new URL(frame.url()).origin === PARTNER) seen.push(new URL(frame.url()).pathname);
  });
  await page.goto(`${PARTNER}/`);
  await signIn(page, who);
  await skipPasskeyOffer(page);
  await page.waitForURL((u) => u.origin === PARTNER && !u.pathname.startsWith("/auth/") && u.pathname !== "/start", { timeout: 60_000 });
  if (new URL(page.url()).pathname === "/select-agency") {
    await page.getByTestId("agency-option").filter({ has: page.getByRole("button") }).first().getByRole("button").click();
  }
  await page.goto(`${PARTNER}/home`);
  await expect(page.getByTestId("crm-home")).toBeVisible({ timeout: 30_000 });
  return seen;
}

async function screenshots(page: Page, who: string) {
  for (const [w, h] of [[1440, 900], [390, 844]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(300);
    await shot(page, `${who}-${w}`);
    // No sideways scroll on a phone: the page is one column at 390 px.
    if (w === 390) expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(392);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

/** The strip's CRM row ids that start with `prefix`: rows with a count, and the zero queues (folded into one line that
 *  opens to list them). */
async function stripRowIds(page: Page, prefix: string): Promise<string[]> {
  const strip = page.getByTestId("agency-today-strip");
  const toggle = strip.getByTestId("kit-needs-empty-toggle");
  if ((await toggle.count()) > 0 && (await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  const ids = await strip.locator(`[data-testid^="kit-needs-row-${prefix}"], [data-testid^="kit-needs-empty-${prefix}"]`)
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-testid") ?? ""));
  return ids.map((id) => id.replace(/^kit-needs-(row|empty)-/, ""));
}

test.describe("AA-1395 agency Today on Dev", () => {
  test.skip(process.env.E2ECRM !== "1", "opt-in: run through e2e-dev.yml");
  test.setTimeout(300_000);
  test.beforeAll(() => {
    if (!PARTNER || !OWNER.email) throw new Error("missing E2ECRMPARTNER or E2ECRMEMAIL");
    if (!PARTNER.startsWith("https://")) throw new Error("origins must be https");
  });

  test("the owner lands on the owner strip above AA tours with AA prices", async ({ page }) => {
    await home(page, OWNER);
    await expect(page.getByTestId("agency-today")).toHaveAttribute("data-strip", "owner");
    await expect(page.getByTestId("agency-today-strip")).toContainText("Today");
    await expect(page.getByTestId("what-you-sell")).toBeVisible({ timeout: 60_000 });
    const body = page.getByTestId("what-you-sell-body");
    await expect(body).toHaveAttribute("data-state", /prices|prices_unavailable|error/);
    if ((await body.getAttribute("data-state")) === "prices") {
      await expect(page.getByTestId("sell-price").first()).toBeVisible();
      await expect(page.getByTestId("sell-all-prices")).toBeVisible();
    }
    await screenshots(page, "owner");
    await page.goto(`${PARTNER}/settings/team`);
    await expect(page.getByTestId("aa-prices-setting")).toBeVisible({ timeout: 30_000 });
  });

  test("a consultant lands on the consultant strip with their trips by next step", async ({ page }) => {
    test.skip(!AGENT.email, "no agent identity (E2ECRMAGENTEMAIL) on this run");
    await home(page, AGENT);
    await expect(page.getByTestId("agency-today")).toHaveAttribute("data-strip", "consultant");
    await expect(page.getByTestId("agency-today-strip")).toContainText("Today · Consultant");
    await expect(page.getByTestId("agency-today-read-only")).toHaveCount(0);
    // A sent Today: the CRM source answered (never the "did not answer" chip that hides the rows).
    await expect(page.getByTestId("kit-needs-source-crm")).toHaveAttribute("data-kit-needs-source", "ok", { timeout: 30_000 });
    const trips = await stripRowIds(page, "crm:my_trips.");
    expect(trips.length, `my trips rows: ${trips.join(", ")}`).toBeGreaterThan(0);
    expect(await stripRowIds(page, "crm:approvals.")).toEqual([]);
    await expect(page.getByTestId("what-you-sell")).toBeVisible({ timeout: 60_000 });
    await screenshots(page, "consultant");
  });

  test("an assistant without a studio seat sees AA tours and prices, read only, never the refusal page", async ({ page }) => {
    test.skip(!ASSISTANT.email, "no assistant identity (E2ECRMASSISTANTEMAIL) on this run");
    const seen = await home(page, ASSISTANT);
    expect(seen).not.toContain(REFUSAL);
    await expect(page.getByTestId("agency-today")).toHaveAttribute("data-strip", "reader");
    await expect(page.getByTestId("agency-today-read-only")).toBeVisible();
    await expect(page.getByTestId("what-you-sell")).toBeVisible({ timeout: 60_000 });
    const state = await page.getByTestId("what-you-sell-body").getAttribute("data-state");
    // On by default: prices; the owner turned them off: tours with the reason (never an empty or refused panel).
    expect(["prices", "prices_off", "prices_unavailable"]).toContain(state);
    await screenshots(page, "assistant");
    if (state === "prices") {
      await page.goto(`${PARTNER}/aa-tariff`);
      await expect(page.getByTestId("crm-aa-tariff")).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId("tariff-download")).toHaveCount(0);
    }
  });
});
