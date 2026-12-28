// e2e/helpers/signin.ts — AA-939: sign in to the CRM through Cognito managed login, for either pool the CRM web may
// point at (AA-CIS-Infra crm_web.tf, crm_partner_signin_enabled):
//   - partner pool (required MFA): password, then the authenticator code (E2ECRMPASSWORD + E2ECRMTOTP, from the
//     e2e user's secret crm/<env>/e2e-test-crm/<agency>-<role> written by tools/identity/crm_dev_identity.py);
//   - EXTERNAL pool (before the switch): the e-mail code from the e2e mailbox.
// Selectors are by label / role text (EN), as the managed login pages render them.
import { expect, type Locator, type Page } from "@playwright/test";
import { baseline, waitForCode } from "./mailbox";
import { freshTotp } from "./totp";

export interface Credentials {
  email: string;
  password?: string;
  totpSecret?: string;
}

async function next(page: Page, timeout?: number): Promise<void> {
  await page.getByRole("button", { name: /^(next|sign in|continue|submit|verify)$/i }).first().click({ timeout });
}

/**
 * Fill a managed-login field so that the value stays. The page draws the field before its own script takes over, and a
 * value typed in that window is dropped (S253: "Missing email address"). Fill once the page is idle, and again until the
 * field holds the value.
 */
export async function fillSettled(page: Page, field: Locator, value: string): Promise<void> {
  await page.waitForLoadState("networkidle", { timeout: NEXT_TRY_MS }).catch(() => undefined);
  await expect(async () => {
    if ((await field.inputValue()) !== value) await field.fill(value);
    await expect(field).toHaveValue(value, { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
}

/** One try of the Next click before it is looked at again (AA-1470). */
const NEXT_TRY_MS = 10_000;

export async function signIn(page: Page, who: Credentials): Promise<void> {
  const emailField = page.getByLabel(/email/i).first();
  await expect(emailField).toBeVisible({ timeout: 30_000 });
  if (who.password && who.totpSecret) {
    await fillSettled(page, emailField, who.email);
    const password = page.getByLabel(/^password$/i).first();
    // AA-1470 (E2E Dev run 50606404089, the UX studio walk): a Next click that landed before the managed-login page
    // could take it did nothing, and the password field never came. While it does not show, click Next again, within
    // the same 30 s (a page with e-mail and password on one form never needs the click).
    // AA-1338 (run 51519797184, the same walk): clicking again cannot help when the page dropped the ADDRESS, so each
    // try first puts it back when the field is still there without it.
    await expect(async () => {
      if (!(await password.isVisible().catch(() => false))) {
        const held = await emailField.inputValue({ timeout: 1_000 }).catch(() => null);
        if (held !== null && held !== who.email) await emailField.fill(who.email, { timeout: 1_000 });
        await next(page, NEXT_TRY_MS);
      }
      await expect(password).toBeVisible({ timeout: NEXT_TRY_MS });
    }).toPass({ timeout: 30_000, intervals: [500] });
    await password.fill(who.password);
    await next(page);
    const code = page.getByLabel(/code/i).first();
    await expect(code).toBeVisible({ timeout: 30_000 });
    await code.fill(await freshTotp(who.totpSecret));
    await next(page);
    return;
  }
  const before = await baseline();
  await fillSettled(page, emailField, who.email);
  await next(page);
  const codeField = page.getByLabel(/code/i).first();
  await expect(codeField).toBeVisible({ timeout: 30_000 });
  await codeField.fill(await waitForCode(who.email, before));
  await next(page);
}

/** Managed login may offer to add a passkey after the sign-in: decline it (the e2e users sign in with an authenticator). */
export async function skipPasskeyOffer(page: Page): Promise<void> {
  const skip = page.getByRole("button", { name: /skip|not now|later/i }).first();
  if (await skip.isVisible({ timeout: 5_000 }).catch(() => false)) await skip.click();
}

/** After managed login: back on the partner host, the agency picked when the chooser shows. */
export async function landOnPartner(page: Page, partner: string): Promise<void> {
  await page.waitForURL((u) => u.origin === partner, { timeout: 30_000 });
  if (new URL(page.url()).pathname === "/select-agency") {
    await page.getByTestId("agency-option").first().getByRole("button").click(); // plain form POST, no JS needed
  }
}
