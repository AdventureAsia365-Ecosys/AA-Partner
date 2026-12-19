// e2e/tests/crm-first-studio.spec.ts — AA-1453 on Dev: the CRM-first order. A member signs in through the CRM in a
// fresh browser (the Content studio never opened there) and opens /home first. Before the fix the studio read of the
// Today card (GET /api/tenant/me) answered 401 with a console error and the card said "Content studio · did not
// answer" until /portal/dashboard was opened once (the studio BFF asked CIS for no agency, CIS said choose_tenant for a
// person with several studios). Now the first studio read makes the studio session for the agency the person works in.
//   1. The owner (with a Content studio seat): no 401 on any /api/* call, no console error, the studio chip of the
//      Today card is there and "ok" (never "error" = "did not answer"), /api/tenant/me answers 200 and
//      /api/studio/apps lists the Trip planner as active (its add-on is on for the E2E owner's agency).
//   2. The assistant (optional identity, no studio seat): no 401, no console error, no studio chip at all.
// Screenshots at 1440 and 390 wide (synthetic agencies only). Environment: as agency-today.spec.ts.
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
const ASSISTANT: Credentials = {
  email: env("E2ECRMASSISTANTEMAIL"),
  password: (process.env.E2ECRMASSISTANTPASSWORD ?? "").trim() || undefined,
  totpSecret: (process.env.E2ECRMASSISTANTTOTP ?? "").trim() || undefined,
};
const SHOTS = "results";

interface Watch {
  /** Every main-frame path of the partner host, in order. */
  paths: string[];
  /** Every 401 answer of the partner host ("401 /api/tenant/me"). */
  unauthorized: string[];
  consoleErrors: string[];
}

/** Listen before the first navigation, so nothing between sign-in and /home is missed. */
function watch(page: Page): Watch {
  const w: Watch = { paths: [], unauthorized: [], consoleErrors: [] };
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame() && new URL(frame.url()).origin === PARTNER) w.paths.push(new URL(frame.url()).pathname);
  });
  page.on("response", (res) => {
    const url = new URL(res.url());
    if (url.origin === PARTNER && res.status() === 401) w.unauthorized.push(`401 ${url.pathname}`);
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") w.consoleErrors.push(msg.text().slice(0, 200));
  });
  return w;
}

/** Sign in from the bare host and open /home, never a studio page on the way (the CRM-first order). */
async function crmFirstHome(page: Page, who: Credentials): Promise<Watch> {
  const w = watch(page);
  await page.goto(`${PARTNER}/`);
  await signIn(page, who);
  await skipPasskeyOffer(page);
  await page.waitForURL((u) => u.origin === PARTNER && !u.pathname.startsWith("/auth/") && u.pathname !== "/start", { timeout: 60_000 });
  if (new URL(page.url()).pathname === "/select-agency") {
    await page.getByTestId("agency-option").filter({ has: page.getByRole("button") }).first().getByRole("button").click();
    await page.waitForURL((u) => u.pathname !== "/select-agency", { timeout: 60_000 });
  }
  await page.goto(`${PARTNER}/home`);
  await expect(page.getByTestId("crm-home")).toBeVisible({ timeout: 30_000 });
  const studioFirst = w.paths.filter((p) => p.startsWith("/portal"));
  expect(studioFirst, "the run must not open the studio before /home (else it is not the CRM-first order)").toEqual([]);
  return w;
}

async function screenshots(page: Page, who: string) {
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const [w, h] of [[1440, 900], [390, 844]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/crm-first-studio-${who}-${w}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

test.describe("AA-1453 CRM-first studio session on Dev", () => {
  test.skip(process.env.E2ECRM !== "1", "opt-in: run through e2e-dev.yml");
  test.setTimeout(300_000);
  test.beforeAll(() => {
    if (!PARTNER || !OWNER.email) throw new Error("missing E2ECRMPARTNER or E2ECRMEMAIL");
    if (!PARTNER.startsWith("https://")) throw new Error("origins must be https");
  });

  test("the owner opens /home first: the studio answers, no 401, no console error", async ({ page }) => {
    const w = await crmFirstHome(page, OWNER);
    // The owner holds a Content studio seat, so the chip must be there (a regression of the seat check that hides it
    // must not pass) and settle on "ok", never "error" ("Content studio · did not answer").
    const studio = page.getByTestId("kit-needs-source-studio");
    await expect(studio).toHaveCount(1, { timeout: 30_000 });
    await expect(studio).not.toHaveAttribute("data-kit-needs-source", "loading", { timeout: 30_000 });
    await expect(studio).toHaveAttribute("data-kit-needs-source", "ok");
    // As the Home's own reads: studio BFF reads of a CRM page (the BFF takes the CRM agency only from a CRM page).
    const me = await page.request.get(`${PARTNER}/api/tenant/me`, { headers: { referer: `${PARTNER}/home` } });
    expect(me.status()).toBe(200);
    const apps = await page.request.get(`${PARTNER}/api/studio/apps`, { headers: { referer: `${PARTNER}/home` } });
    expect(apps.status()).toBe(200);
    // The reported symptom: the Trip planner showed "request" until the studio was opened once. The E2E owner's agency
    // has the Trip planner add-on on, so a CRM-first session must show it active.
    const listed = ((await apps.json()) as { apps: { key: string; state: string }[] }).apps;
    expect(listed.find((a) => a.key === "planner")?.state, JSON.stringify(listed)).toBe("active");
    expect(w.unauthorized).toEqual([]);
    expect(w.consoleErrors).toEqual([]);
    await screenshots(page, "owner");
  });

  test("a member without a studio seat opens /home: no studio read, no 401, no console error", async ({ page }) => {
    test.skip(!ASSISTANT.email, "no assistant identity (E2ECRMASSISTANTEMAIL) on this run");
    const w = await crmFirstHome(page, ASSISTANT);
    await expect(page.getByTestId("agency-today")).toBeVisible();
    await expect(page.getByTestId("kit-needs-source-studio")).toHaveCount(0);
    expect(w.unauthorized).toEqual([]);
    expect(w.consoleErrors).toEqual([]);
    await screenshots(page, "no-seat");
  });
});
