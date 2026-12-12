// e2e/unit/team-seats.spec.ts — AA-1276 (S312): helpers/team.ts (no browser, no network). The invite run signs in as
// its own owner (never the shared one) and reads the plan line before it sends.
import { expect, test } from "@playwright/test";
import { inviteOwnerFrom, memberLabelPattern, seatProblem, seatsFromPlanText } from "../helpers/team";

const OWNER = {
  E2ECRMINVITEOWNEREMAIL: " Owner@Lantern-Bay.example ",
  E2ECRMINVITEOWNERPASSWORD: "not-a-real-password",
  E2ECRMINVITEOWNERTOTP: "JBSWY3DPEHPK3PXP",
};

test("inviteOwnerFrom takes the three invite owner values, trimmed, the address lower-cased", () => {
  expect(inviteOwnerFrom({ ...OWNER, E2ECRMEMAIL: "shared@lantern-bay.example" })).toEqual({
    ok: true,
    email: "owner@lantern-bay.example",
    password: "not-a-real-password",
    totpSecret: "JBSWY3DPEHPK3PXP",
  });
});

test("inviteOwnerFrom never falls back to the shared owner and names what is missing", () => {
  const shared = { E2ECRMEMAIL: "shared@lantern-bay.example", E2ECRMPASSWORD: "x", E2ECRMTOTP: "y" };
  const none = inviteOwnerFrom(shared);
  expect(none.ok).toBe(false);
  if (!none.ok) {
    expect(none.reason).toContain("E2ECRMINVITEOWNEREMAIL, E2ECRMINVITEOWNERPASSWORD, E2ECRMINVITEOWNERTOTP");
    expect(none.reason).toContain("never used");
  }
  const noTotp = inviteOwnerFrom({ ...shared, ...OWNER, E2ECRMINVITEOWNERTOTP: "  " });
  expect(noTotp.ok).toBe(false);
  if (!noTotp.ok) expect(noTotp.reason).toContain("missing E2ECRMINVITEOWNERTOTP)");
});

test("inviteOwnerFrom refuses the shared owner as the inviting owner", () => {
  const same = inviteOwnerFrom({ ...OWNER, E2ECRMEMAIL: "OWNER@lantern-bay.example" });
  expect(same.ok).toBe(false);
  if (!same.ok) expect(same.reason).toContain("is the shared owner");
});

test("seatsFromPlanText reads the English and the Vietnamese plan line", () => {
  expect(seatsFromPlanText("Starter · 1 of 3 seats used")).toEqual({ used: 1, limit: 3, left: 2 });
  expect(seatsFromPlanText("Gói Starter · Đã dùng 3/3 chỗ")).toEqual({ used: 3, limit: 3, left: 0 });
  expect(seatsFromPlanText("Plan\nStarter · 4 of 3 seats used")).toEqual({ used: 4, limit: 3, left: 0 });
  expect(seatsFromPlanText("Plan")).toBeNull();
});

test("seatProblem is null with a free seat and names the agency when it is full", () => {
  expect(seatProblem("Lantern Bay Tours", "Plan\nStarter · 2 of 3 seats used")).toBeNull();
  const full = seatProblem("Lantern Bay Tours", "Plan\nStarter · 3 of 3 seats used");
  expect(full).toContain("Lantern Bay Tours has no free seat (3 of 3 used");
  expect(full).toContain("Send invitation");
  expect(seatProblem("", "Starter · 3 of 3 seats used")).toContain("the inviting owner's agency has no free seat");
  expect(seatProblem("Lantern Bay Tours", "Plan")).toContain("shows no seat count");
});

test("memberLabelPattern matches the Members table label of the address, never the address or a longer name", () => {
  const re = memberLabelPattern("Lan.Nguyen+e2e@lantern-bay.example");
  expect(re).not.toBeNull();
  if (!re) return;
  expect(re.test("lan.nguyen+e2e · Assistant")).toBe(true);
  expect(re.test("Lan.Nguyen+e2e · Trợ lý")).toBe(true);
  expect(re.test("lan.nguyen+e2e · Owner · You")).toBe(true);
  // What the clean-up used to look for: the Team page never shows the address.
  expect(re.test("lan.nguyen+e2e@lantern-bay.example")).toBe(false);
  expect(re.test("lan.nguyen+e2e2 · Assistant")).toBe(false);
  expect(re.test("x.lan.nguyen+e2e · Assistant")).toBe(false);
  // The regex characters of a local part are literal ("." is not "any character").
  expect(re.test("lanXnguyen+e2e · Assistant")).toBe(false);
  expect(memberLabelPattern("@lantern-bay.example")).toBeNull();
  expect(memberLabelPattern("")).toBeNull();
});

test("memberLabelPattern cuts the local part to 64 characters as the Team page does", () => {
  const long = "a".repeat(70);
  const re = memberLabelPattern(`${long}@lantern-bay.example`);
  expect(re?.test(`${"a".repeat(64)} · Agent`)).toBe(true);
});
