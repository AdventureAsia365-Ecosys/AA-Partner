// e2e/helpers/passwordReset.ts — AA-1276 slice 2 (root ADR 0006f amendment A2, S311): the CRM web's own "Forgot
// password" page on Dev, with the e2e invitee only (never a real account). With the CRM web setting
// WEB_OWN_PASSWORD_RESET on (the default) /auth/forgot is the page; off, it redirects to managed login and the helper
// says so (`null`). The code is read from the e2e mailbox and never logged or screenshotted.
import { expect, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { COMMON_LONG_PASSWORD } from "./joinPassword";
import { baseline, waitForCode } from "./mailbox";

/** Opens the page; false when the setting is off (the browser went to managed login's reset page). */
export async function openResetPage(page: Page, partner: string): Promise<boolean> {
  await page.goto(`${partner}/auth/forgot?next=%2Fhome`);
  const own = page.getByTestId("reset-email-form");
  await expect(own.or(page.getByLabel(/email/i).first()).first()).toBeVisible({ timeout: 30_000 });
  return new URL(page.url()).origin === partner && (await own.isVisible().catch(() => false));
}

/** Step 1 for an address: the code stage must follow and name the address (the same for any address). */
export async function askForCode(page: Page, email: string): Promise<void> {
  await page.getByTestId("reset-email").fill(email);
  await page.getByTestId("reset-send").click();
  await expect(page.getByTestId("reset-sent")).toContainText(email, { timeout: 30_000 });
}

/** An address on the invitee's mail domain that no account uses (the page must answer exactly as for the invitee). */
export function unknownAddress(invitee: string): string {
  return `nobody-${randomBytes(4).toString("hex")}@${invitee.split("@")[1]}`;
}

/**
 * The whole reset for `email` (an e2e address): an unknown address first gets the same code stage, then the code from
 * the mailbox, a common 14+ password refused on the page, the strong one accepted, "Sign in" shown. Returns the page on
 * the done stage, or false when the setting is off.
 */
export async function resetThroughOwnPage(page: Page, partner: string, email: string, strong: string): Promise<boolean> {
  if (!(await openResetPage(page, partner))) return false;
  await askForCode(page, unknownAddress(email));
  const unknownText = ((await page.getByTestId("reset-code-form").textContent()) ?? "").replace(/\S+@\S+/g, "<address>");
  await page.getByTestId("reset-other-address").click();
  const before = await baseline();
  await askForCode(page, email);
  const knownText = ((await page.getByTestId("reset-code-form").textContent()) ?? "").replace(/\S+@\S+/g, "<address>");
  expect(knownText, "the page must answer the same for an address with and without an account").toBe(unknownText);
  const code = await waitForCode(email, before);
  await page.getByTestId("reset-code").fill(code);
  await page.getByTestId("reset-new").fill(COMMON_LONG_PASSWORD);
  await page.getByTestId("reset-repeat").fill(COMMON_LONG_PASSWORD);
  await page.getByTestId("reset-save").click();
  await expect(page.getByTestId("reset-note")).toContainText(/most common|phổ biến/i, { timeout: 15_000 });
  await page.getByTestId("reset-new").fill(strong);
  await page.getByTestId("reset-repeat").fill(strong);
  await page.getByTestId("reset-save").click();
  await expect(page.getByTestId("reset-done")).toBeVisible({ timeout: 30_000 });
  return true;
}
