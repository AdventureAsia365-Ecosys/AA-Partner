// e2e/playwright.ux.config.ts — AA-1299 (S309 decision D11): the UX measurement of the agency journeys on Dev (e2e/ux/:
// CRM Home → Pipeline → a trip, studio home → My Content → Publish). Run by the job ux-measure of
// .github/workflows/e2e-dev.yml (after the suite, or alone on a ux_only dispatch); the default config (CRM E2E, ./tests),
// the portal smoke and the other configs never see these specs. One worker, no retries (a failed walk is kept in the
// result file; a retry would ask for another sign-in), en-US (the selectors read English), no automatic screenshots,
// traces or videos (the managed login pages must never be captured). Output: results/ux-measure/*.json + *.md
// (gitignored).
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./ux",
  testMatch: /.*\.spec\.ts$/,
  timeout: 300_000,
  retries: 0,
  workers: 1,
  reporter: [["list"]],
  outputDir: "./test-results/ux",
  use: {
    ...devices["Desktop Chrome"],
    headless: true,
    locale: "en-US",
    viewport: { width: 1440, height: 900 },
    screenshot: "off",
    trace: "off",
    video: "off",
  },
});
