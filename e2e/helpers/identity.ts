// e2e/helpers/identity.ts — AA-1470 part 2: which existing synthetic member each E2E Dev spec signs in as.
//
// The CRM API counts requests per member and minute (`crm.rate.member_per_minute`), and one long walk fills that minute.
// So two long walks of the same member never follow each other, and what follows a long walk starts as somebody else.
// The suite has one worker and runs its files in alphabetical order, so the file name decides the place.
// .github/scripts/test_e2e_identities.py (Workflow Lint) checks this table against the specs and that order.
// A new spec: add its line here. No new user is needed: pick the role the walk is about (api/app/permissions.py).
import type { Credentials } from "./signin";

/**
 * owner, agent, assistant: the members of the synthetic agency Sen Vang. studio-owner: the pilot rehearsal owner, who has
 * a Content studio seat. invite-owner: the owner of an agency with a free seat (helpers/team.ts).
 */
export type Identity = "owner" | "agent" | "assistant" | "studio-owner" | "invite-owner";

interface SpecIdentities {
  /** In the order the spec signs them in; the first one does the walk. */
  as: readonly Identity[];
  /** The first identity walks through a whole trip or its settings and can fill a minute of requests. */
  long?: true;
  /** Skipped unless asked for (an input or an environment flag), so it has no place in the normal order. */
  onRequest?: true;
}

/** tests/<name>.spec.ts, in run order. One line per spec: the check reads this table as text. */
export const SPEC_IDENTITIES: Record<string, SpecIdentities> = {
  "aa-cancel": { as: ["owner"], onRequest: true },
  "aa-lines": { as: ["agent", "assistant"], long: true },
  "agency-today": { as: ["owner", "agent", "assistant"] },
  "assistant-panel": { as: ["owner"] },
  "client-proposal": { as: ["agent"], long: true },
  "client-relation": { as: ["owner"] },
  "crm-first-studio": { as: ["studio-owner", "assistant", "owner"] },
  "invite": { as: ["invite-owner"], onRequest: true },
  "ledger": { as: ["owner"] },
  "onboarding-import": { as: ["owner"] },
  "one-entry": { as: ["owner", "assistant"] },
  "paid-lifecycle": { as: ["owner"], long: true }, // publishes the agency's agreements: owner only
  "proposal-builder": { as: ["agent", "owner"], long: true },
  "reports": { as: ["owner"] },
  "slice1": { as: ["owner"] },
  "slice2-m1m2": { as: ["owner"], long: true }, // changes the agency's pipeline settings: owner only
};

const PREFIX = { owner: "E2ECRM", agent: "E2ECRMAGENT", assistant: "E2ECRMASSISTANT" } as const;

/** The credentials of a Sen Vang member. A missing value stays empty: the spec's beforeAll names it (missingFor). */
export function crmUser(who: keyof typeof PREFIX, env: Record<string, string | undefined> = process.env): Credentials {
  const read = (name: string) => (env[`${PREFIX[who]}${name}`] ?? "").trim();
  return { email: read("EMAIL"), password: read("PASSWORD") || undefined, totpSecret: read("TOTP") || undefined };
}

/** The names of the environment values a member still needs, e.g. ["E2ECRMAGENTTOTP"]; empty when complete. */
export function missingFor(who: keyof typeof PREFIX, env: Record<string, string | undefined> = process.env): string[] {
  const user = crmUser(who, env);
  const parts = { EMAIL: user.email, PASSWORD: user.password, TOTP: user.totpSecret };
  return Object.entries(parts).flatMap(([name, value]) => (value ? [] : [`${PREFIX[who]}${name}`]));
}
