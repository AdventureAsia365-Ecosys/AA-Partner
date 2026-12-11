// e2e/helpers/joinPassword.ts — AA-1276 (root ADR 0006f amendment A1, S311): the invitation page's first password, for
// both states of the CRM web setting WEB_FIRST_PASSWORD_CHECK:
//   - on (the default): "Choose your password" on the join page. A common 14+ character password is refused there
//     (before Cognito); a strong one is saved, the page says so, and managed login then asks only for that password
//     (address prefilled with login_hint) and the authenticator setup;
//   - off: the page shows the one-time password, managed login asks for it, then for the person's own password.
// The returned password is the one the account now has.
import { expect, type Page } from "@playwright/test";

/** On the common-password list and 14 characters long (AA-Partner web tests/aa1276PasswordChange.test.ts); joined at
 *  run time so the source holds no password-looking literal. */
export const COMMON_LONG_PASSWORD = ["qwerty", "uiop", "1234"].join("");

export type JoinSecret = { kind: "chosen"; password: string } | { kind: "temporary"; temporary: string };

/** After "Open invitation": choose the first password on the page (setting on) or read the one-time password (off). */
export async function chooseFirstPassword(page: Page, strong: string): Promise<JoinSecret> {
  const form = page.getByTestId("join-password-form");
  const temporary = page.getByTestId("join-temporary-password");
  await expect(form.or(temporary).first()).toBeVisible({ timeout: 15_000 });
  if (await temporary.isVisible().catch(() => false)) {
    return { kind: "temporary", temporary: ((await temporary.textContent()) ?? "").trim() };
  }
  // A common password of the pool's length is refused on the page, before Cognito.
  await page.getByTestId("join-password-new").fill(COMMON_LONG_PASSWORD);
  await page.getByTestId("join-password-repeat").fill(COMMON_LONG_PASSWORD);
  await page.getByTestId("join-password-save").click();
  await expect(page.getByTestId("join-password-note")).toContainText(/most common|phổ biến/i, { timeout: 15_000 });
  await page.getByTestId("join-password-new").fill(strong);
  await page.getByTestId("join-password-repeat").fill(strong);
  await page.getByTestId("join-password-save").click();
  await expect(page.getByTestId("join-help-passwordSet")).toBeVisible({ timeout: 30_000 });
  return { kind: "chosen", password: strong };
}

async function next(page: Page, name: RegExp): Promise<void> {
  await page.getByRole("button", { name }).first().click();
}

/**
 * Managed login after "Continue to sign in": the address (typed, or prefilled by login_hint), then the chosen password,
 * or (setting off) the one-time password and then `own` on the new-password page. Stops before the authenticator
 * setup. Returns the account's password.
 */
export async function managedLoginFirstPassword(page: Page, email: string, secret: JoinSecret, own: string): Promise<string> {
  const emailField = page.getByLabel(/email/i).first();
  const password = page.getByLabel(/^password$/i).first();
  await expect(emailField.or(password).first()).toBeVisible({ timeout: 30_000 });
  if (await emailField.isVisible().catch(() => false)) {
    if ((await emailField.inputValue().catch(() => "")).trim().toLowerCase() !== email) await emailField.fill(email);
    if (!(await password.isVisible().catch(() => false))) await next(page, /^(next|sign in|continue)$/i);
  }
  await expect(password, "managed login did not show the password field").toBeVisible({ timeout: 30_000 });
  await password.fill(secret.kind === "chosen" ? secret.password : secret.temporary);
  await next(page, /^(next|sign in|continue)$/i);
  if (secret.kind === "chosen") return secret.password;
  const fresh = page.getByLabel(/new password/i).first();
  await expect(fresh).toBeVisible({ timeout: 30_000 });
  await fresh.fill(own);
  const confirm = page.getByLabel(/confirm|re-?enter/i).first();
  if (await confirm.isVisible().catch(() => false)) await confirm.fill(own);
  await next(page, /^(next|change password|continue|submit|save)$/i);
  return own;
}
