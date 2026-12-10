// AA-1397 (S309 first-sign-up run): the join pages tell the truth for every case. They name the agency and the role,
// word a new account, an existing one (another agency, or a member removed earlier), an invitation opened before whose
// account is set up / never set up / unknown, and link to managed login's "Forgot your password?" page wherever the
// person signs in with their own password. EN + VI.
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as signIn } from "@/app/auth/sign-in/route";
import { MESSAGES, type MessageKey } from "@/lib/i18n";
import {
  claimCookie,
  claimHelp,
  claimInvitation,
  FORGOT_PASSWORD_HREF,
  invitedLine,
  inviteCookie,
  inviteCookieNames,
  shownAnswer,
  type ClaimResult,
} from "@/lib/invite";
import { cookieNames } from "@/lib/session";
import { testConfig } from "./helpers";

const jar = new Map<string, string>();

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
  }),
  headers: async () => new Headers({ host: "partner.example.test" }),
}));

const { default: JoinInvitePage } = await import("@/app/join/invite/page");
const { default: JoinAcceptPage } = await import("@/app/join/accept/page");

const TOKEN = "E".repeat(20) + "k_m-" + "5".repeat(19);
const AGENCY = "Lantern Bay Journeys";
let cfg = testConfig();

beforeEach(() => {
  cfg = testConfig();
  jar.clear();
  jar.set(inviteCookieNames(cfg).token, inviteCookie(cfg, TOKEN).value);
});
afterEach(() => vi.unstubAllGlobals());

function claimed(claim: ClaimResult) {
  const c = claimCookie(cfg, claim, TOKEN);
  jar.set(c.name, c.value);
}

async function invitePage(): Promise<string> {
  return renderToStaticMarkup(await JoinInvitePage({ searchParams: Promise.resolve({}) }));
}

const base = { email: "mai@lantern.example", agency: AGENCY, role: "agent" } as const;

describe("claim help (which text is true)", () => {
  it("picks the text for each case", () => {
    expect(claimHelp({ ...base, state: "created", temporaryPassword: "x" })).toBe("temporary");
    expect(claimHelp({ ...base, state: "existing", temporaryPassword: null })).toBe("existing");
    expect(claimHelp({ ...base, state: "already_claimed", temporaryPassword: null, account: "set_up" })).toBe("claimedSetUp");
    expect(claimHelp({ ...base, state: "already_claimed", temporaryPassword: null, account: "not_set_up" })).toBe("claimedNotSetUp");
    expect(claimHelp({ ...base, state: "already_claimed", temporaryPassword: null })).toBe("claimedUnknown");
  });

  it("names the agency and the role, in English and Vietnamese", () => {
    expect(invitedLine("en", base)).toBe(`${AGENCY} invites you to join as Agent.`);
    expect(invitedLine("vi", { agency: AGENCY, role: "assistant" })).toBe(`${AGENCY} mời bạn tham gia với vai trò Trợ lý.`);
    expect(invitedLine("en", { agency: null, role: "owner" })).toBe("You are invited to join an agency as Owner.");
    expect(invitedLine("en", { agency: AGENCY, role: null })).toBeNull();
  });
});

describe("/join/invite after the claim", () => {
  it("a new account: the agency, the role and the one-time password, no reset link", async () => {
    const pw = ["Tmp", "shown"].join("-");
    claimed({ ...base, state: "created", temporaryPassword: pw });
    const html = await invitePage();
    expect(html).toContain(`${AGENCY} invites you to join as Agent.`);
    expect(html).toContain(pw);
    expect(html).toContain("works for one day");
    expect(html).not.toContain('data-testid="join-forgot-password"');
  });

  it("an existing account (another agency, or removed earlier): no new password, and the ways back in", async () => {
    claimed({ ...base, state: "existing", temporaryPassword: null });
    const html = await invitePage();
    expect(html).toContain('data-testid="join-help-existing"');
    expect(html).toContain("from another agency, or from an earlier time with this one");
    expect(html).toContain(`href="${FORGOT_PASSWORD_HREF.replace(/&/g, "&amp;")}"`);
    expect(html).toContain(MESSAGES.en["join.lostAuthenticator"]);
  });

  it("opened before and set up: sign in with the password chosen, with the reset link", async () => {
    claimed({ ...base, state: "already_claimed", temporaryPassword: null, account: "set_up" });
    const html = await invitePage();
    expect(html).toContain(MESSAGES.en["join.alreadyClaimedSetUp"]);
    expect(html).toContain('data-testid="join-forgot-password"');
  });

  it("opened before and never set up: never says the account is set up, asks for a new invitation", async () => {
    claimed({ ...base, state: "already_claimed", temporaryPassword: null, account: "not_set_up" });
    const html = await invitePage();
    expect(html).toContain(MESSAGES.en["join.alreadyClaimedNotSetUp"]);
    expect(html).not.toContain("account is set up");
    expect(html).not.toContain('data-testid="join-forgot-password"');
  });

  it("opened before, account state unknown: words both cases and never claims the account is set up", async () => {
    claimed({ ...base, state: "already_claimed", temporaryPassword: null });
    const html = await invitePage();
    expect(html).toContain('data-testid="join-help-claimedUnknown"');
    expect(MESSAGES.en["join.alreadyClaimedHelp"]).not.toContain("is set up");
    expect(MESSAGES.vi["join.alreadyClaimedHelp"]).not.toContain("đã được thiết lập");
    expect(html).toContain('data-testid="join-forgot-password"');
  });
});

describe("/join/accept", () => {
  it("names the agency and the role while the claim answer is still here", async () => {
    claimed({ ...base, state: "existing", temporaryPassword: null });
    const html = renderToStaticMarkup(await JoinAcceptPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain(`Accept to join ${AGENCY} as Agent.`);
  });

  it("without the answer it keeps the generic text", async () => {
    const html = renderToStaticMarkup(await JoinAcceptPage({ searchParams: Promise.resolve({}) }));
    expect(html).not.toContain('data-testid="join-accept-as"');
    expect(html).toContain("You are signed in. Accept the invitation to join the agency");
  });
});

describe("the claim answer", () => {
  it("reads the agency, the role and the account state, and seals them with the answer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ state: "already_claimed", email: base.email, agency: AGENCY, role: "assistant", account: "not_set_up" }),
      ),
    );
    const out = await claimInvitation(cfg, TOKEN);
    expect(out.ok && out.claim).toMatchObject({ agency: AGENCY, role: "assistant", account: "not_set_up", temporaryPassword: null });
    if (!out.ok) throw new Error("claim failed");
    claimed(out.claim);
    const shown = shownAnswer(cfg, { get: (n) => (jar.has(n) ? { value: jar.get(n)! } : undefined) }, TOKEN);
    expect(shown).toMatchObject({ agency: AGENCY, role: "assistant", account: "not_set_up" });
  });

  it("drops a role or an account state it cannot word", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ state: "existing", email: base.email, role: "superuser", account: "maybe" })));
    const out = await claimInvitation(cfg, TOKEN);
    expect(out.ok && out.claim).toMatchObject({ agency: null, role: null, account: null });
  });
});

describe("Forgot your password", () => {
  it("opens managed login's reset page with the sign-in parameters and logs one PII-free line", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const req = new NextRequest(`https://partner.example.test${FORGOT_PASSWORD_HREF}`, { headers: { host: "partner.example.test" } });
    const res = signIn(req);
    const url = new URL(res.headers.get("location")!);
    expect(url.pathname).toBe("/forgotPassword");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("scope")).not.toContain("aws.cognito.signin.user.admin");
    expect(res.headers.getSetCookie().join("\n")).toContain(`${cookieNames(cfg).tx}=`);
    expect(info.mock.calls.map((a) => String(a[0]))).toContain(JSON.stringify({ event: "crm_web_forgot_password_started" }));
    info.mockRestore();
  });

  it("a plain sign-in still goes to the authorize endpoint", () => {
    const res = signIn(new NextRequest("https://partner.example.test/auth/sign-in?next=%2F", { headers: { host: "partner.example.test" } }));
    expect(new URL(res.headers.get("location")!).pathname).toBe("/oauth2/authorize");
  });

  it("every new text has a Vietnamese version", () => {
    for (const key of [
      "join.alreadyClaimedSetUp",
      "join.alreadyClaimedNotSetUp",
      "join.invitedAs",
      "join.invitedRole",
      "join.forgotPassword",
      "join.forgotPasswordHelp",
      "join.lostAuthenticator",
      "join.acceptAs",
    ] as MessageKey[]) {
      expect(MESSAGES.vi[key], key).toBeTruthy();
      expect(MESSAGES.vi[key]).not.toBe(MESSAGES.en[key]);
    }
  });
});
