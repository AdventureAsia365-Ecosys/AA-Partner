// @vitest-environment jsdom
// AA-1221 (S300 UI audit P0-11, "Done when": a test that blocks the API). Every read of the listed cards fails here
// (503); each card shows the kit LoadError (role="alert", Retry), never nothing, an empty list or "all clear". A
// refused read (403 / 404) keeps an optional section out as before. The data calls are replaced; pages, components
// and the kit are real. Plus the guard: no CRM or studio file renders a section only when its read succeeded
// (`x.ok && <Section/>`), the pattern that hid a failure.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/app/_kit";
import { MESSAGES } from "@/lib/i18n";
import { readFailed } from "@/lib/loadState";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Answer = { ok: true; status: number; data: unknown } | { ok: false; status: number; detail: string };
const state: { answers: Record<string, Answer>; role: "owner" | "agent" | "assistant" } = { answers: {}, role: "owner" };
const DOWN: Answer = { ok: false, status: 503, detail: "down" };

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  redirect: () => {},
}));
// AA-1433: the tab list pages read their context through tabContext (the same answer here).
vi.mock("@/lib/crmContext", () => {
  const crmContext = async () => ({
    apiDown: false, lang: "en", locale: "en-AU", role: state.role, cfg: {}, me: { tenant_id: "t-1" },
  });
  return { crmContext, tabContext: crmContext };
});
vi.mock("@/lib/serverContext", () => ({ serverContext: async () => ({ session: { at: "x", tid: "t" } }) }));
vi.mock("@/lib/crmApi", () => ({
  crmCall: async (_cfg: unknown, _s: unknown, _m: string, p: string) => {
    return state.answers[p] ?? DOWN;
  },
}));

const EN = MESSAGES.en;
const ok = (data: unknown): Answer => ({ ok: true, status: 200, data });
const roots: Root[] = [];

beforeEach(() => {
  state.answers = {};
  state.role = "owner";
});
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

function html(node: unknown): string {
  return renderToString(createElement(ToastProvider, null, node as ReturnType<typeof createElement>));
}

function errors(markup: string): string[] {
  return [...markup.matchAll(/data-kit-load-error="" data-testid="([^"]+)"/g)].map((m) => m[1]);
}

async function mount(element: ReturnType<typeof createElement>): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    const root = createRoot(container);
    roots.push(root);
    root.render(createElement(ToastProvider, null, element));
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  return container;
}

function fetchDown(): { calls: string[] } {
  return fetchAnswers(() => ({ status: 503, body: { detail: "down" } }));
}

/** Every browser read answers what `answer` returns for its URL and call number (the calls are recorded). */
function fetchAnswers(answer: (url: string, n: number) => { status: number; body: unknown }): { calls: string[] } {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls.push(String(url));
      const { status, body } = answer(String(url), calls.length);
      return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    }),
  );
  return { calls };
}

describe("readFailed", () => {
  it("counts an outage, not a refusal or a record that is not there", () => {
    expect(readFailed({ ok: false, status: 503 })).toBe(true);
    expect(readFailed({ ok: false, status: 0 })).toBe(true);
    expect(readFailed({ ok: false, status: 429 })).toBe(true);
    expect(readFailed({ ok: false, status: 403 })).toBe(false);
    expect(readFailed({ ok: false, status: 404 })).toBe(false);
    expect(readFailed({ ok: true, status: 200 })).toBe(false);
    expect(readFailed(null)).toBe(false);
  });
});

describe("ReadSection (server sections: payments refunds, inbox, trip incidents / ops release / signed documents, ...)", () => {
  it("renders the section on success, the LoadError on an outage, nothing on a refusal or no read", async () => {
    const { ReadSection } = await import("@/components/ReadSection");
    const section = (result: Answer | null) =>
      html(createElement(
        ReadSection<{ n: number }>,
        { result: result as never, what: "the invented panel", testId: "panel-error" } as never,
        ((d: { n: number }) => createElement("p", { "data-testid": "panel" }, String(d.n))) as never,
      ));
    expect(section(ok({ n: 7 }))).toContain('data-testid="panel"');
    expect(errors(section(DOWN))).toEqual(["panel-error"]);
    expect(section(DOWN)).toContain("Could not load the invented panel.");
    for (const quiet of [section({ ok: false, status: 403, detail: "forbidden" }), section(null)]) {
      expect(quiet).not.toContain("data-kit-load-error");
      expect(quiet).not.toContain('data-testid="panel"');
    }
  });
});

describe("Home", () => {
  it("today's numbers, the 12-month tiles and 'Needs you' each say they could not load, never 'Nothing needs you'", async () => {
    const { AgendaTiles } = await import("@/components/finance/AgendaTiles");
    const { NeedsYou } = await import("@/components/home/NeedsYou");
    const { HomeTiles } = await import("@/components/reports/HomeTiles");
    const tiles = await HomeTiles({ cfg: {} as never, session: {} as never, lang: "en", locale: "en-AU" });
    const markup = html([
      createElement(AgendaTiles, { key: "a", agenda: null, lang: "en", locale: "en-AU" }),
      createElement("div", { key: "t" }, tiles),
      createElement(NeedsYou, { key: "n", agenda: null, lang: "en" }),
    ]);
    expect(errors(markup)).toEqual(["crm-home-agenda-error", "crm-home-tiles-error", "crm-home-needs-error"]);
    expect(markup).not.toContain(EN["home.needs.none"]);
    expect(markup).toContain("Could not load today&#x27;s numbers. Check your connection and try again.");
    expect(markup.match(/>Retry</g)?.length).toBe(3);
  });
});

describe("Settings", () => {
  it("AI voices: an outage shows the error, a refusal keeps the panel out", async () => {
    const { default: Page } = await import("@/app/(crm)/settings/ai/page");
    expect(errors(html(await Page()))).toContain("ai-voices-error");
    state.answers["ai/voices"] = { ok: false, status: 403, detail: "forbidden" };
    expect(errors(html(await Page()))).not.toContain("ai-voices-error");
  });

  it("Data and privacy: each card and the support access whose read failed say so, never a 0", async () => {
    const { default: Page } = await import("@/app/(crm)/settings/data/page");
    const markup = html(await Page());
    expect(errors(markup)).toEqual(["data-card-requests-error", "data-card-trash-error", "data-card-exports-error", "data-card-rules-error", "data-support-error"]);
    expect(markup).not.toContain("data-kit-kpi-value");
  });

  it("Data and privacy: a sub-page whose read failed says so", async () => {
    for (const page of ["requests", "exports", "rules", "trash"]) {
      const { default: Page } = await import(`../app/(crm)/settings/data/${page}/page.tsx`);
      const id = page === "trash" ? "data-rules-error" : `data-${page}-error`;
      expect(errors(html(await Page({ searchParams: Promise.resolve({}) }))), page).toEqual([id]);
    }
  });

  it("Import: a failed history read is not 'no import yet'", async () => {
    const { default: Page } = await import("@/app/(crm)/settings/import/page");
    const markup = html(await Page());
    expect(errors(markup)).toContain("onb-import-recent-error");
    expect(markup).not.toContain(EN["onb.imp.none"]);
  });

  it("Import: Retry reads the history again and shows it once the API answers", async () => {
    const { calls } = fetchAnswers((url) =>
      url.endsWith("/bff/client-imports") ? { status: 200, body: { imports: [] } } : { status: 503, body: { detail: "down" } },
    );
    const { ImportWizard } = await import("@/components/onboarding/ImportWizard");
    const c = await mount(createElement(ImportWizard, { recent: null, lang: "en", locale: "en-AU" }));
    expect(c.querySelector("[data-testid=onb-import-recent-error]")).toBeTruthy();
    await act(async () => {
      c.querySelector<HTMLButtonElement>("[data-testid=onb-import-recent-error] button")!.click();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(calls).toContain("/bff/client-imports");
    expect(c.querySelector("[data-testid=onb-import-recent-error]")).toBeNull();
    expect(c.textContent).toContain(EN["onb.imp.none"]);
  });

  it("Mailbox: a failed sender table or forward-in read is an error, not an empty list or 'not configured'", async () => {
    state.answers.mailbox = ok({ mailboxes: [], providers: { google: true, microsoft: true, smtp: true }, billing_note: "" });
    const { default: Page } = await import("@/app/(crm)/settings/mailbox/page");
    const markup = html(await Page({ searchParams: Promise.resolve({}) }));
    expect(errors(markup)).toEqual(expect.arrayContaining(["mailbox-forward-error", "mailbox-senders-error"]));
    expect(markup).not.toContain(EN["mail.forward.notConfigured"]);
  });

  it("Team: a failed reassign-queue read is not 'Nothing to reassign'", async () => {
    const { TeamAdmin } = await import("@/components/team/TeamAdmin");
    const page = { members: [], invitations: [], plan: { plan: "core", member_limit: 5, seats_used: 1 } } as never;
    const failed = html(createElement(TeamAdmin, { page, queue: null, lang: "en", locale: "en-AU" }));
    expect(errors(failed)).toContain("team-reassign-error");
    expect(failed).not.toContain(EN["team.queueEmpty"]);
    const empty = html(createElement(TeamAdmin, { page, queue: { trips: [], clients_by_member: {} } as never, lang: "en", locale: "en-AU" }));
    expect(empty).toContain(EN["team.queueEmpty"]);
  });
});

describe("Money, inbox and the trip workspace", () => {
  it("Payments: a failed refunds read shows the error under the receivables", async () => {
    state.answers.invoices = ok({ invoices: [], timezone: "UTC" });
    const { default: Page } = await import("@/app/(crm)/payments/page");
    expect(errors(html(await Page({ searchParams: Promise.resolve({}) } as never)))).toContain("refunds-error");
  });

  it("Calendar: a failed read of the team's links says so; a refusal keeps the panel out", async () => {
    state.answers.calendar = ok({ events: [], timezone: "UTC", truncated: false });
    state.answers["calendar/feed"] = ok({ feed: null });
    state.answers.members = ok({ members: [] });
    const { default: Page } = await import("@/app/(crm)/calendar/page");
    const page = async () => html(await Page({ searchParams: Promise.resolve({}) } as never));
    expect(errors(await page())).toContain("calendar-team-error");
    state.answers["calendar/feeds"] = { ok: false, status: 403, detail: "forbidden" };
    expect(errors(await page())).not.toContain("calendar-team-error");
  });

  it("Trip workspace: every card fed by its own read is a ReadSection (an outage says so per card)", () => {
    const src = readFileSync(path.resolve(__dirname, "..", "app/(crm)/pipeline/[tripId]/page.tsx"), "utf8");
    for (const id of [
      "trip-incidents-error", "trip-proposal-error", "trip-invoices-error", "trip-money-error", "trip-ops-error",
      "trip-signed-error", "trip-lines-error", "trip-messages-error",
    ]) {
      expect(src).toContain(`testId="${id}"`);
    }
  });

  it("Inbox: a failed read of the conversations says so, never an empty list", async () => {
    const { default: Page } = await import("@/app/(crm)/inbox/page");
    const page = html(await Page({ searchParams: Promise.resolve({}) }));
    expect(errors(page)).toContain("inbox-error");
    expect(page).not.toContain(EN["inbox.empty.needs_reply"]);
  });
});

describe("client sections (browser reads)", () => {
  it("Grow: 'Trips missing an automation' shows the error with Retry, then reads again", async () => {
    const { calls } = fetchDown();
    const { CoveragePanel } = await import("@/components/tags/CoveragePanel");
    const c = await mount(createElement(CoveragePanel, { role: "owner", lang: "en" }));
    expect(c.querySelector("[data-testid=workflow-coverage-error]")).toBeTruthy();
    expect(c.textContent).not.toContain(EN["tag.coverage.none"]);
    const before = calls.length;
    await act(async () => {
      c.querySelector<HTMLButtonElement>("[data-testid=workflow-coverage-error] button")!.click();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(calls.length).toBeGreaterThan(before);
  });

  it("Travelling: a failed roster read shows the error, not an empty space", async () => {
    fetchDown();
    const { DepartureRoster } = await import("@/components/travelOps/DepartureRoster");
    const c = await mount(createElement(DepartureRoster, { departureRef: "GRP-OAK-01", lang: "en", locale: "en-AU" }));
    expect(c.querySelector("[data-testid=departure-roster-error]")?.getAttribute("role")).toBe("alert");
  });

  it("Travelling: the agency's own group code (404, no AA departure) shows nothing, not an error or a skeleton", async () => {
    fetchAnswers(() => ({ status: 404, body: { detail: "departure_not_found" } }));
    const { DepartureRoster } = await import("@/components/travelOps/DepartureRoster");
    const c = await mount(createElement(DepartureRoster, { departureRef: "GRP-OWN-07", lang: "en", locale: "en-AU" }));
    expect(c.querySelector("[data-testid=departure-roster-error]")).toBeNull();
    expect(c.querySelector("[data-testid=departure-roster-loading]")).toBeNull();
    expect(c.textContent).toBe("");
  });

  it("Grow: a refused coverage read (403) shows neither the error, a skeleton nor 'every trip has its automations'", async () => {
    fetchAnswers(() => ({ status: 403, body: { detail: "forbidden" } }));
    const { CoveragePanel } = await import("@/components/tags/CoveragePanel");
    const c = await mount(createElement(CoveragePanel, { role: "assistant", lang: "en" }));
    expect(c.querySelector("[data-testid=workflow-coverage-error]")).toBeNull();
    expect(c.querySelector("[data-testid=workflow-coverage-loading]")).toBeNull();
    expect(c.textContent).not.toContain(EN["tag.coverage.none"]);
  });
});

describe("guard: a section never renders only on a successful read", () => {
  const ROOT = path.resolve(__dirname, "..");
  const DIRS = ["app/(crm)", "app/(studio)", "components"];
  // `x.ok && <Section`, `x.ok && (` at the end of the line (the multi-line form), `x[0].ok && (`, `x && x.ok && (`,
  // and `x?.ok && x.data.n > 0 && <Section` (a condition between the read and the section).
  const SWALLOW = [
    /\b[A-Za-z_]\w*(\[\d+\])?\??\.ok && (\(\s*)?(<|$)/,
    /\??\.ok && [^;{}]*&& \(?\s*(<|$)/,
  ];

  function files(dir: string): string[] {
    const out: string[] = [];
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) out.push(...files(full));
      else if (/\.tsx$/.test(name)) out.push(full);
    }
    return out;
  }

  it("catches the single-line, multi-line and conditional forms", () => {
    for (const line of [
      "    {lines.ok && <LinesPanel view={lines.data} />}",
      "    {lifecycle.ok && (",
      "    {money && money[0].ok && (",
      "      {team && team.ok && (",
      "          {coverage?.ok && coverage.data.rules.length > 0 && <CoveragePanel />}",
    ]) {
      expect(SWALLOW.some((re) => re.test(line)), line).toBe(true);
    }
    for (const line of ["      if (testRes.ok && testBody.success) {", "  return ships.ok && ships.data.some((m) => m.ok);"]) {
      expect(SWALLOW.some((re) => re.test(line)), line).toBe(false);
    }
  });

  it("has no `x.ok && <Section/>` in the CRM, the studio or the components (use ReadSection / readFailed + LoadError)", () => {
    const hits: string[] = [];
    for (const d of DIRS) {
      for (const f of files(path.join(ROOT, d))) {
        readFileSync(f, "utf8").split("\n").forEach((line, i) => {
          if (SWALLOW.some((re) => re.test(line))) hits.push(`${path.relative(ROOT, f)}:${i + 1}`);
        });
      }
    }
    expect(hits).toEqual([]);
  });
});
