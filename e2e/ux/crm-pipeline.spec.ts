// e2e/ux/crm-pipeline.spec.ts — AA-1299 (S309 decision D11): the agency owner's journey "CRM Home → Pipeline → a
// trip", walked on Dev and measured (clicks, time per step) with the UX measurement recorder (journey.ts, a copy of the
// AA-CIS-App canonical one). Run by the job ux-measure of .github/workflows/e2e-dev.yml (after the suite: nightly,
// after each Dev deploy, or alone on a ux_only dispatch), config e2e/playwright.ux.config.ts; locally:
//
//   E2ECRM=1 E2ECRMPARTNER=https://<partner host> E2ECRMEMAIL=... E2ECRMPASSWORD=... E2ECRMTOTP=... \
//     npx playwright test -c playwright.ux.config.ts crm-pipeline
//
// Identity: the E2E agency owner of the synthetic E2E agency (the suite's partner-pool sign-in: password +
// authenticator). Path (S300 UI audit, agency owner T3: 3 clicks, the trip shown 7.1 s after the click): CRM Home →
// the CRM group of the sidebar when it is folded → Pipeline → the first trip card → the trip page hydrated. Each walk
// starts with the sidebar's default fold state (the saved fold state is cleared first: a first visit). Read-only: the
// spec fails on any non-read request (opening a trip records the server's own "viewed" audit event, as for a person).
//
// Output: e2e/results/ux-measure/crm-pipeline-trip.{json,md} (gitignored), "ux-measure.v1", for the root per-release
// table (AA-Ecosys tools/ux/ux_report.py).
import { expect, test } from "@playwright/test";
import { signIn, skipPasskeyOffer, type Credentials } from "../helpers/signin";
import { allOk, guardWrites, measure, writeResults, type UxJourneyDef } from "./journey";
import { clearNavFolds, openFromNav } from "./nav";

const env = (name: string) => (process.env[name] ?? "").trim().replace(/\/+$/, "");
const PARTNER = env("E2ECRMPARTNER");
const OWNER: Credentials = {
  email: env("E2ECRMEMAIL"),
  password: (process.env.E2ECRMPASSWORD ?? "").trim() || undefined,
  totpSecret: (process.env.E2ECRMTOTP ?? "").trim() || undefined,
};
const OUT = "results/ux-measure";

const DEF: UxJourneyDef = {
  id: "crm.pipeline_trip",
  title: "CRM Home to a trip in the pipeline",
  app: "crm",
  role: "agency owner",
  identity: "E2E agency owner (synthetic agency)",
  start: "/home (the CRM home)",
  end: "a trip page, hydrated (/pipeline/<id>)",
};

test.describe("AA-1299 UX measurement: CRM pipeline to a trip", () => {
  test.skip(process.env.E2ECRM !== "1", "opt-in: the job ux-measure of e2e-dev.yml");

  test("agency owner: Home → Pipeline → a trip", async ({ page }) => {
    test.setTimeout(300_000);
    if (!PARTNER.startsWith("https://") || !OWNER.email) throw new Error("missing E2ECRMPARTNER (https) or E2ECRMEMAIL");
    await page.goto(`${PARTNER}/`);
    await signIn(page, OWNER);
    await skipPasskeyOffer(page);
    await page.waitForURL((u) => u.origin === PARTNER && !u.pathname.startsWith("/auth/") && u.pathname !== "/start", {
      timeout: 60_000,
    });
    if (new URL(page.url()).pathname === "/select-agency") {
      await page.getByTestId("agency-option").filter({ has: page.getByRole("button") }).first().getByRole("button").click();
      await page.waitForURL((u) => u.pathname !== "/select-agency", { timeout: 60_000 });
    }

    const writes = await guardWrites(page, PARTNER);
    const group = page.getByTestId("crm-nav-group-crm");
    const toggle = page.getByTestId("crm-nav-group-crm-toggle");
    const pipeline = group.getByRole("link", { name: /^Pipeline\b/ }).first();
    const card = page.getByTestId("trip-card");
    const trip = page.locator('[data-testid="crm-trip"][data-hydrated="true"]');

    const journey = await measure(page, DEF, async (j) => {
      await clearNavFolds(page);
      await j.land("CRM Home is ready", `${PARTNER}/home`, page.getByTestId("crm-home"), { interactive: toggle });
      await openFromNav(j, "CRM", toggle, pipeline, "Open Pipeline", card, /\/pipeline(\?|$)/);
      j.observed.cards = await card.count();
      await j.click("Open a trip", card.first(), trip, { url: /\/pipeline\/[^/?#]+/ });
    });

    writeResults(OUT, "crm-pipeline-trip", "AA-Partner", PARTNER, [journey]);
    expect(writes, "the measurement made no write").toEqual([]);
    expect(allOk([journey]), JSON.stringify(journey.runs.map((r) => r.error ?? "ok"))).toBe(true);
  });
});
