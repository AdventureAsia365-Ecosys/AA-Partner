// e2e/ux/studio-publish.spec.ts — AA-1299 (S309 decision D11): the agency's content journey "studio home → My Content →
// Publish", walked on Dev and measured (clicks, time per step) with the UX measurement recorder (journey.ts). Run by the
// job ux-measure of .github/workflows/e2e-dev.yml (after the suite: nightly, after each Dev deploy, or alone on a
// ux_only dispatch), config e2e/playwright.ux.config.ts; locally:
//
//   E2EUXSTUDIO=https://<agency host> E2EPORTALEMAIL=... E2EPORTALPASSWORD=... E2EPORTALTOTP=... \
//     npx playwright test -c playwright.ux.config.ts studio-publish
//
// Identity: the e2e studio user (a synthetic partner identity with a Content studio membership on the E2E tenant, the
// same sign-in as the portal smoke: password + authenticator). Path: the studio home (/portal/dashboard) → the Content
// group of the sidebar when it is folded → My Content → its "Publish" button → the Publish page with its heading. It
// stops there: nothing is published (S300: Publish was one click with no confirm; the journey never presses it). Each
// walk starts with the sidebar's default fold state. Read-only: the spec fails on any non-read request.
// Nearest S300 hand count: studio task S1 (CRM Home › Apps › Open Content studio › CONTENT group › My Content › a row,
// 5 clicks; publishing lives on the Publish page).
//
// Output: e2e/results/ux-measure/studio-publish.{json,md} (gitignored), "ux-measure.v1".
import { expect, test, type Page } from "@playwright/test";
import { signIn, skipPasskeyOffer, type Credentials } from "../helpers/signin";
import { allOk, guardWrites, measure, writeResults, type UxJourneyDef } from "./journey";
import { clearNavFolds, openFromNav } from "./nav";

const STUDIO = (process.env.E2EUXSTUDIO ?? "").trim().replace(/\/+$/, "");
const USER: Credentials = {
  email: (process.env.E2EPORTALEMAIL ?? "").trim(),
  password: (process.env.E2EPORTALPASSWORD ?? "").trim() || undefined,
  totpSecret: (process.env.E2EPORTALTOTP ?? "").trim() || undefined,
};
const OUT = "results/ux-measure";

const DEF: UxJourneyDef = {
  id: "studio.publish",
  title: "Studio home to the Publish page",
  app: "studio",
  role: "agency content staff",
  identity: "E2E studio user (synthetic tenant)",
  start: "/portal/dashboard (the studio home)",
  end: "the Publish page, before any Publish (/portal/content/publish)",
};

/** Sign in like a person: the studio home sends to the partner managed login, then back (the agency chooser once). */
async function signInToStudio(page: Page): Promise<void> {
  const origin = new URL(STUDIO).origin;
  let signedIn = false;
  await page.goto(`${STUDIO}/portal/dashboard`, { waitUntil: "domcontentloaded" });
  for (let hops = 0; hops < 30; hops += 1) {
    await page.waitForLoadState("domcontentloaded");
    const u = new URL(page.url());
    if (u.origin !== origin) {
      if (signedIn) throw new Error(`sent to the sign-in again (${u.host})`);
      await signIn(page, USER);
      await skipPasskeyOffer(page);
      signedIn = true;
      await page.waitForURL((x) => x.origin === origin, { timeout: 60_000 });
      continue;
    }
    if (u.pathname.startsWith("/portal/")) {
      await expect(page.getByTestId("portal-sidebar")).toBeVisible({ timeout: 30_000 });
      return;
    }
    if (u.pathname === "/portal-access/none") throw new Error("the e2e studio user has no Content studio membership");
    if (u.pathname === "/select-agency") {
      await page.getByTestId("agency-option").first().getByRole("button").click();
      await page.waitForURL((x) => x.pathname !== "/select-agency", { timeout: 30_000 });
      continue;
    }
    if (signedIn && !u.pathname.startsWith("/auth/")) {
      await page.goto(`${STUDIO}/portal/dashboard`, { waitUntil: "domcontentloaded" });
      continue;
    }
    await page.waitForURL((x) => x.href !== u.href, { timeout: 30_000 });
  }
  throw new Error("too many hops on the way to the studio");
}

test.describe("AA-1299 UX measurement: studio publish", () => {
  test.skip(!STUDIO || !USER.email || !USER.password || !USER.totpSecret,
    "opt-in: E2EUXSTUDIO and the e2e studio user's sign-in (the job ux-measure of e2e-dev.yml)");

  test("agency content staff: studio home → My Content → Publish", async ({ page }) => {
    test.setTimeout(300_000);
    if (!STUDIO.startsWith("https://")) throw new Error("E2EUXSTUDIO must be https");
    await signInToStudio(page);

    const origin = new URL(STUDIO).origin;
    const writes = await guardWrites(page, origin);
    const sidebar = page.getByTestId("portal-sidebar");
    const toggle = page.getByTestId("portal-nav-group-content-toggle");
    const myContent = sidebar.getByTestId("portal-nav-group-content").getByRole("link", { name: /^My Content/ }).first();
    const publishButton = page.getByTestId("my-content-publish");

    const journey = await measure(page, DEF, async (j) => {
      await clearNavFolds(page);
      await j.land("Studio home is ready", `${STUDIO}/portal/dashboard`, sidebar, { interactive: toggle });
      await openFromNav(j, "Content", toggle, myContent, "Open My Content", publishButton, /\/portal\/content(\?|$)/);
      await j.click("Open Publish", publishButton, page.locator("main h1"), { url: /\/portal\/content\/publish/ });
    });

    writeResults(OUT, "studio-publish", "AA-Partner", STUDIO, [journey]);
    expect(writes, "the measurement made no write").toEqual([]);
    expect(allOk([journey]), JSON.stringify(journey.runs.map((r) => r.error ?? "ok"))).toBe(true);
  });
});
