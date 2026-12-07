// e2e/playwright.mobile.config.ts — AA-1386 (CRM mobile Phase 0): the phone measurement of the agency flows on Dev
// (mobile/phone-flows.spec.ts). Run on demand only, never in CI:
//
//   E2ECRMMOBILE=1 E2ECRMPARTNER=https://<partner host> E2ECRMEMAIL=... E2ECRMPASSWORD=... E2ECRMTOTP=... npx playwright test -c playwright.mobile.config.ts
//
// Optional: MOBILE_WRITE=1 (tap "Done" on one task, then reopen it), MOBILE_AI_DRAFT=1 (write one AI draft: one paid
// gateway call), MOBILE_WEBKIT=1 (the iPhone profile on real WebKit where its host libraries exist; default Chromium
// with the iPhone viewport, touch and user agent), MOBILE_RUN=<name> (the output folder name).
// Output: results/mobile/<run>/ (gitignored): <device>.json, summary.md, one screenshot per step. No automatic
// screenshots, traces or videos (the managed login code page must never be captured).
import { defineConfig, devices } from "@playwright/test";

const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
process.env.MOBILE_RUN ||= stamp;

const iphone = { ...devices["iPhone 13"], ...(process.env.MOBILE_WEBKIT === "1" ? {} : { browserName: "chromium" as const }) };

export default defineConfig({
  testDir: "./mobile",
  timeout: 420_000,
  retries: 0,
  workers: 1,
  reporter: [["list"]],
  outputDir: "./test-results/mobile",
  use: { headless: true, screenshot: "off", trace: "off", video: "off", locale: "en-US" },
  projects: [
    { name: "iphone-13", use: iphone },
    { name: "pixel-7", use: { ...devices["Pixel 7"] } },
  ],
});
