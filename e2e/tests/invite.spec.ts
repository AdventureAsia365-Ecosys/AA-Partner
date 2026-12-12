// e2e/tests/invite.spec.ts — AA-939, card CRM-11 Done when (Dev): "invite -> active < 5 min (timed)", on the real
// partner pool with required MFA. The owner invites the e2e invitee address with the assistant role; the AA mail
// arrives in the e2e mailbox; the invitee opens the link, gets the one-time password, signs in through managed login
// (own password, authenticator enrolment), accepts, and lands in the agency as an assistant. Then the owner removes
// the member again. A member left over from an earlier run (one that stopped before its clean-up) is removed before
// the invitation is sent, so it never holds a seat or blocks the run (AA-1276, S312).
//
// Opt-in (E2ECRMINVITE=1) and one-off: the invitee's partner-pool account must not exist before a run
// (AA-CIS-Infra tools/identity/crm_dev_identity.py invitee-reset --apply deletes it). Environment (no underscores):
//   E2ECRMPARTNER   the partner host (as slice1.spec.ts)
//   E2ECRMINVITEOWNEREMAIL, E2ECRMINVITEOWNERPASSWORD, E2ECRMINVITEOWNERTOTP   the inviting owner (AA-1276, S312):
//                   the owner of an agency with a free seat (Dev: the Harbour Lights owner, the invitee's agency in
//                   crm_e2e_users.json), never the shared owner E2ECRMEMAIL (its agency's three seats are taken).
//                   Without them the test skips with the reason (helpers/team.ts).
//   E2ECRMINVITEE   the invitee address (a recipient of the e2e mailbox rule, crm_e2e_users.json "invitee": true)
//
// The managed login v2 new-password and authenticator-setup pages were checked on a throwaway Dev user (S249): see the
// comment at the authenticator step.
//
// AA-1276 (root ADR 0006f amendment A1, S311): with the CRM web setting WEB_FIRST_PASSWORD_CHECK on (the default) the
// invitee chooses the first password on the join page: a common 14+ character password is refused there, a strong one
// is saved (Cognito UserStatus CONFIRMED before the authenticator is set up; check it read-only with admin-get-user),
// and managed login asks only for that password and the authenticator. With the setting off the run takes the
// one-time password path, as before (helpers/joinPassword.ts handles both).
//
// AA-1276 slice 2 (root ADR 0006f amendment A2): once active, the invitee signs out and resets the password on the CRM
// web's own "Forgot password" page (WEB_OWN_PASSWORD_RESET on, the default; helpers/passwordReset.ts): an unknown
// address gets the same page, the code comes from the e2e mailbox, a common 14+ password is refused, a strong one is
// accepted, and the invitee signs in with it and the authenticator. With the setting off this part is skipped.
import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { baseline, waitForInviteLink } from "../helpers/mailbox";
import { chooseFirstPassword, managedLoginFirstPassword } from "../helpers/joinPassword";
import { resetThroughOwnPage } from "../helpers/passwordReset";
import { landOnPartner, signIn } from "../helpers/signin";
import { freshTotp, parseSetupSecret } from "../helpers/totp";
import { inviteOwnerFrom, memberLabelPattern, seatProblem } from "../helpers/team";

const env = (name: string) => (process.env[name] ?? "").trim().replace(/\/+$/, "");
const PARTNER = env("E2ECRMPARTNER");
// AA-1276 (S312, run 48942750628): the shared owner's agency has no free seat, so the "Send invitation" button stayed
// disabled for seven minutes. The run invites as its own owner, never the shared one.
const INVITE_OWNER = inviteOwnerFrom(process.env);
const INVITEE = env("E2ECRMINVITEE").toLowerCase();
const SHOTS = "results";
const LIMIT_MS = 5 * 60 * 1000;

async function shot(page: Page, name: string) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

function newPassword(): string {
  // >= 14 characters with all four classes (the partner pool's policy).
  return `Aa1!${randomBytes(18).toString("base64url")}`;
}

async function click(page: Page, name: RegExp): Promise<void> {
  await page.getByRole("button", { name }).first().click();
}

// AA-1276 (S312, run 48966252422): the clean-up looked for the member row by the invitee's address, which the Team page
// never shows (the Members table's label is "<local part> · <role>", helpers/team.ts memberLabelPattern), so the click
// waited for the whole 420 s test limit. Rows are found by that label now, and every step of a removal has its own
// short limit: a miss fails in seconds with the step named.
const REMOVE = /^(remove|xoá khỏi nhóm)$/i;
const REMOVE_STEP_MS = 15_000;

/** The invitee's member rows that can still be removed (a removed member stays listed, without a Remove button). */
function removableRows(owner: Page, label: RegExp) {
  return owner
    .getByTestId("team-member-row")
    .filter({ has: owner.getByText(label) })
    .filter({ has: owner.getByRole("button", { name: REMOVE }) });
}

/** Removes every removable row of the invitee through the kit confirm dialog; returns how many it removed. */
async function removeInvitee(owner: Page, label: RegExp): Promise<number> {
  const rows = removableRows(owner, label);
  let removed = 0;
  for (let left = await rows.count(); left > 0; left -= 1) {
    await rows.first().getByRole("button", { name: REMOVE }).click({ timeout: REMOVE_STEP_MS });
    // Removing a member waits for the kit confirm dialog (no window.confirm any more).
    const removeConfirm = owner.getByTestId("team-remove-confirm");
    await expect(removeConfirm).toBeVisible({ timeout: REMOVE_STEP_MS });
    await removeConfirm.getByRole("button", { name: REMOVE }).click({ timeout: REMOVE_STEP_MS });
    await expect(owner.getByTestId("team-message")).toContainText(/removed|đã xoá/i, { timeout: REMOVE_STEP_MS });
    await expect(rows).toHaveCount(left - 1, { timeout: REMOVE_STEP_MS });
    removed += 1;
  }
  return removed;
}

test.describe("CRM-11 invite -> active on Dev", () => {
  test.skip(process.env.E2ECRMINVITE !== "1", "opt-in, one-off: run through e2e-dev.yml with E2ECRMINVITE=1");
  test.skip(!INVITE_OWNER.ok, INVITE_OWNER.ok ? "" : INVITE_OWNER.reason);
  test.beforeAll(() => {
    for (const [k, v] of Object.entries({ PARTNER, INVITEE })) {
      if (!v) throw new Error(`missing ${k}`);
    }
  });

  test("an invited assistant is active in under five minutes", async ({ browser }) => {
    // The whole run (invite -> active, timed below against LIMIT_MS, then the own-page reset, a second sign-in and the
    // clean-up) needs more than the config's 240 s: the S311 Dev run finished the flow and went red at the clean-up on
    // that limit. 420 s leaves room for both mailbox waits; the five-minute assertion is unchanged.
    test.setTimeout(420_000);
    if (!INVITE_OWNER.ok) throw new Error(INVITE_OWNER.reason); // skipped above; narrows the type
    const memberLabel = memberLabelPattern(INVITEE);
    if (!memberLabel) throw new Error("E2ECRMINVITEE has no local part");
    // The leftover removal finds rows by the label alone: the owner's own row must never look like the invitee's.
    if (memberLabel.test(`${INVITE_OWNER.email.split("@", 1)[0]} · Owner`)) {
      throw new Error("the inviting owner and the invitee share a local part, so the Team page shows them alike");
    }
    const owner = await (await browser.newContext()).newPage();
    await owner.goto(`${PARTNER}/settings/team`);
    await signIn(owner, { email: INVITE_OWNER.email, password: INVITE_OWNER.password, totpSecret: INVITE_OWNER.totpSecret });
    await landOnPartner(owner, PARTNER);
    await owner.goto(`${PARTNER}/settings/team`);
    await expect(owner.getByTestId("team-admin")).toHaveAttribute("data-hydrated", "true", { timeout: 15_000 });

    // A run that failed after sending leaves its invitation pending ("already has a pending invitation"), and the
    // list masks addresses: the synthetic agency only ever has this test's invitations, so revoke every pending one.
    // Withdrawing waits for the kit confirm dialog (AA-1218, TeamAdmin.tsx revokeInvitation): confirm it each time.
    const pending = owner.getByTestId("team-invitations").getByRole("button", { name: /withdraw|thu hồi/i });
    for (let left = await pending.count(); left > 0; left -= 1) {
      await pending.first().click();
      const revokeConfirm = owner.getByTestId("team-revoke-confirm");
      await expect(revokeConfirm).toBeVisible({ timeout: 15_000 });
      await revokeConfirm.getByRole("button", { name: /^(withdraw|thu hồi)$/i }).click();
      await expect(pending).toHaveCount(left - 1, { timeout: 15_000 });
    }

    // A member left by an earlier run that stopped before its clean-up holds a seat and makes the invitation fail
    // ("already belongs to an active member"): remove it the same way as the clean-up below.
    const leftover = await removeInvitee(owner, memberLabel);
    console.log(JSON.stringify({ event: "crm_e2e_invite_leftover_removed", members: leftover }));

    // AA-1276 (S312): a pending invitation holds a seat, so read the plan line after the withdrawals. A full agency
    // keeps "Send invitation" disabled: fail now, naming the agency, instead of waiting on the button.
    const agency = ((await owner.getByTestId("crm-agency").locator("span").first().textContent({ timeout: 5_000 }).catch(() => "")) ?? "").trim();
    const noSeat = seatProblem(agency, await owner.getByTestId("team-plan").innerText());
    expect(noSeat, noSeat ?? "").toBeNull();

    const before = await baseline();
    const started = Date.now();
    await owner.getByTestId("team-invite-email").fill(INVITEE);
    await owner.getByTestId("team-invite-role").selectOption("assistant");
    await click(owner, /send invitation|gửi lời mời/i);
    await expect(owner.getByTestId("team-message")).toContainText(/invitation sent|đã gửi lời mời/i);
    await shot(owner, "invite-01-sent");

    const link = await waitForInviteLink(INVITEE, before);
    expect(new URL(link).origin).toBe(PARTNER);

    const person = await (await browser.newContext()).newPage();
    await person.goto(link);
    await person.waitForURL(`${PARTNER}/join/invite`);
    expect(person.url()).not.toContain("t="); // the token left the address bar
    await person.getByTestId("join-open").click();
    await expect(person.getByTestId("join-claimed")).toBeVisible();
    await expect(person.getByTestId("join-email")).toHaveText(INVITEE);
    // AA-1276: the first password on the join page (setting on), or the one-time password (setting off).
    const joinSecret = await chooseFirstPassword(person, newPassword());
    if (joinSecret.kind === "temporary") expect(joinSecret.temporary.length).toBeGreaterThanOrEqual(14);
    console.log(JSON.stringify({ event: "crm_e2e_invite_first_password", path: joinSecret.kind }));
    await shot(person, "invite-01b-password");
    await person.getByTestId("join-sign-in").click();

    // Managed login: the address (prefilled after a chosen password) and the password, then (one-time password path
    // only) the person's own password, then the authenticator.
    await managedLoginFirstPassword(person, INVITEE, joinSecret, newPassword());
    // Authenticator setup (managed login v2, checked on a throwaway Dev user, S249): heading "Set up authenticator app
    // MFA", a QR code, a "Show secret key" inline-link button that reveals <p class="qr-secret-key">Secret key: ...</p>,
    // the "3. Enter code" field and a "Sign in" submit. The page replaces "Change password" client-side, so wait for
    // it (isVisible() does not wait) before reading anything.
    await expect(person.getByRole("heading", { name: /authenticator/i })).toBeVisible({ timeout: 30_000 });
    await person.getByRole("button", { name: /show secret key|can.?t scan/i }).click();
    const keyLine = person.locator("p.qr-secret-key").or(person.getByText(/secret key:/i)).first();
    await expect(keyLine).toBeVisible({ timeout: 10_000 });
    const secret = parseSetupSecret(await keyLine.innerText());
    if (!secret) throw new Error("authenticator secret not found on the setup page");
    await person.getByLabel(/code/i).first().fill(await freshTotp(secret));
    await click(person, /^(sign in|next|verify|continue|submit|confirm)$/i);
    const skip = person.getByRole("button", { name: /skip|not now|later/i }).first(); // passkey offer, if any
    if (await skip.isVisible({ timeout: 5_000 }).catch(() => false)) await skip.click();

    await person.waitForURL(`${PARTNER}/join/accept`, { timeout: 60_000 });
    await person.getByTestId("join-accept").click();
    await person.waitForURL((u) => u.origin === PARTNER && !u.pathname.startsWith("/join"), { timeout: 30_000 });
    const elapsed = Date.now() - started;
    await person.goto(`${PARTNER}/settings`);
    await expect(person.getByTestId("crm-settings")).toContainText(/assistant|trợ lý/i);
    await shot(person, "invite-02-active");
    expect(elapsed, `invite -> active took ${Math.round(elapsed / 1000)} s`).toBeLessThan(LIMIT_MS);
    console.log(JSON.stringify({ event: "crm_e2e_invite_to_active", seconds: Math.round(elapsed / 1000) }));

    // AA-1276 slice 2: Forgot password on the CRM's own page, then a sign-in with the new password and the authenticator.
    const resetter = await (await browser.newContext()).newPage();
    const resetPassword = newPassword();
    if (await resetThroughOwnPage(resetter, PARTNER, INVITEE, resetPassword)) {
      await shot(resetter, "invite-03-reset-done");
      await resetter.getByTestId("reset-sign-in").click();
      await signIn(resetter, { email: INVITEE, password: resetPassword, totpSecret: secret });
      await landOnPartner(resetter, PARTNER);
      console.log(JSON.stringify({ event: "crm_e2e_password_reset", outcome: "signed_in" }));
    } else {
      console.log(JSON.stringify({ event: "crm_e2e_password_reset", outcome: "setting_off" }));
    }

    // Clean-up: the owner removes the member again (the account stays; invitee-reset deletes it before a rerun).
    // The row is found by its label, not the address (removeInvitee); each step has its own short limit.
    await owner.goto(`${PARTNER}/settings/team`);
    await expect(owner.getByTestId("team-admin")).toHaveAttribute("data-hydrated", "true", { timeout: REMOVE_STEP_MS });
    await expect(removableRows(owner, memberLabel), "the invitee's member row with a Remove button").toHaveCount(1, {
      timeout: REMOVE_STEP_MS,
    });
    expect(await removeInvitee(owner, memberLabel)).toBe(1);
  });
});
