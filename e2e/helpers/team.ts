// e2e/helpers/team.ts — AA-1276 (S312): what the timed invite run (tests/invite.spec.ts) needs to know before it
// sends an invitation, as pure functions (unit tests: unit/team-seats.spec.ts).
//
// The run 48942750628 waited seven minutes on a disabled "Send invitation" button: it signed in as the shared owner
// (E2ECRMEMAIL, the owner of the seeded agency whose three seats are all taken), and the Team page disables the button
// when no seat is left. The invite run now signs in as its own owner (E2ECRMINVITEOWNER*: the owner of an agency with a
// free seat) and reads the plan line first, so a full agency fails in seconds with the agency named.

/** The inviting owner of the invite run, or why the run cannot invite. */
export type InviteOwner =
  | { ok: true; email: string; password: string; totpSecret: string }
  | { ok: false; reason: string };

const OWNER_VARS = "E2ECRMINVITEOWNEREMAIL (variable), E2ECRMINVITEOWNERPASSWORD and E2ECRMINVITEOWNERTOTP (secrets)";

/**
 * The inviting owner from the environment. Never falls back to the shared owner E2ECRMEMAIL (its agency has no free
 * seat): without the three values the run skips with the reason, and the shared owner itself is refused.
 */
export function inviteOwnerFrom(env: Record<string, string | undefined>): InviteOwner {
  const read = (name: string) => (env[name] ?? "").trim();
  const email = read("E2ECRMINVITEOWNEREMAIL").toLowerCase();
  const password = read("E2ECRMINVITEOWNERPASSWORD");
  const totpSecret = read("E2ECRMINVITEOWNERTOTP");
  const missing = [
    ["E2ECRMINVITEOWNEREMAIL", email],
    ["E2ECRMINVITEOWNERPASSWORD", password],
    ["E2ECRMINVITEOWNERTOTP", totpSecret],
  ]
    .filter(([, v]) => !v)
    .map(([k]) => k);
  if (missing.length > 0) {
    return {
      ok: false,
      reason:
        `no inviting owner (missing ${missing.join(", ")}): set ${OWNER_VARS} on the e2e environment, the owner of an ` +
        "agency with a free seat; the shared owner E2ECRMEMAIL is never used, its agency has no free seat",
    };
  }
  if (email === read("E2ECRMEMAIL").toLowerCase()) {
    return {
      ok: false,
      reason: "E2ECRMINVITEOWNEREMAIL is the shared owner E2ECRMEMAIL, whose agency has no free seat: use another agency's owner",
    };
  }
  return { ok: true, email, password, totpSecret };
}

/** The seats of the Team page's plan line ("2 of 3 seats used", "Đã dùng 2/3 chỗ"), or null when it does not parse. */
export function seatsFromPlanText(text: string): { used: number; limit: number; left: number } | null {
  const m = /(\d+)\s*(?:of|\/)\s*(\d+)/i.exec(text);
  if (!m) return null;
  const used = Number(m[1]);
  const limit = Number(m[2]);
  return { used, limit, left: Math.max(0, limit - used) };
}

/** Why the agency cannot take one more invitation, or null when a seat is free. */
export function seatProblem(agency: string, planText: string): string | null {
  const name = agency.trim() || "the inviting owner's agency";
  const plain = planText.replace(/\s+/g, " ").trim();
  const seats = seatsFromPlanText(plain);
  if (!seats) return `the Team page's plan line of ${name} shows no seat count ("${plain}")`;
  if (seats.left > 0) return null;
  return (
    `${name} has no free seat (${seats.used} of ${seats.limit} used, pending invitations included): the "Send ` +
    "invitation\" button stays disabled. Free a seat there, or point E2ECRMINVITEOWNER* at an agency with one"
  );
}

// AA-1276 (S312, run 48966252422): the clean-up looked for the member row by the invitee's full address and timed out
// at the test limit. The Members table never shows an address: its first cell is `memberLabel` (web/lib/team.ts ->
// web/lib/people.ts), "<local part> · <role>" ("lan.nguyen · Assistant", the local part cut to 64 characters), and
// " · You" on the signed-in owner's own row. The run finds the invitee's row by that label.

/** The local part as the Members table shows it (web/lib/people.ts nameFromEmail: up to 64 characters). */
const NAME_MAX = 64;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The start of the Members table's label for a member invited with `address` ("lan.nguyen · Assistant"), as a pattern
 * for the label's own element (anchored, so "lan" never matches "lan.nguyen" and "nguyen" never matches it either), or
 * null for an address without a local part.
 */
export function memberLabelPattern(address: string): RegExp | null {
  const local = address.split("@", 1)[0].trim().slice(0, NAME_MAX);
  if (!local) return null;
  return new RegExp(`^${escapeRegExp(local)}\\s+·\\s`, "i");
}
