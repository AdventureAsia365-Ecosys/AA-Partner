// AA-704 — /api/assistant and one question from start to end (lib/assistant/run.ts): who gets an answer, what is sent
// to the API, every refusal passed on, the time budget. Fake API and CIS, no model call.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/assistant/route";
import { POST as bffPost } from "@/app/bff/[...path]/route";
import { ANSWER_FLOOR_MS, PLAN_BUDGET_MS, runTurn, TURN_BUDGET_MS } from "@/lib/assistant/run";
import { parseAsk } from "@/lib/assistant/ask";
import { BFF_ROUTES, matchBff, SERVER_ONLY_ROUTES } from "@/lib/bff";
import { sessionCookie, type Session } from "@/lib/session";
import { resetStudioAccessMemo } from "@/lib/studioAccess";
import { AGENCY, CIS, closed, CONFIG, fakeUpstream, ok, OTHER_AGENCY, planned, refusal, TURN, type Answer } from "./assistantHelpers";
import { fakeAccessToken, testConfig } from "./helpers";

const ORIGIN = "https://partner.example.test";
const TRIP = "00000000-0000-4000-8000-0000000704a1";
const QUESTION = "Which zebra-striped tasks are overdue?";
const EXCHANGE = "POST cis:auth/tenant-session";
const ANSWER = `POST turns/${TURN}/answer`;
const NO_STUDIO = { "GET cis:auth/tenant-memberships": ok({ memberships: [] }) };
const WITH_STUDIO = { "GET cis:auth/tenant-memberships": ok({ memberships: [{ tenant_id: AGENCY }] }) };
const TASKS = { "GET tasks?scope=mine&status=open": ok({ counts: { overdue: 2 } }) };

let cfg = testConfig({ CIS_API_URL: CIS });
let logs: string[] = [];

beforeEach(() => {
  cfg = testConfig({ CIS_API_URL: CIS });
  resetStudioAccessMemo();
  logs = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(" ")));
  }
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function live(over: Partial<Session> = {}): Omit<Session, "v" | "exp"> {
  const now = Math.floor(Date.now() / 1000);
  return { at: fakeAccessToken(), atExp: now + 1200, iss: "i", sub: "sub-1", cid: "c", tid: AGENCY, ...over };
}

function request(path: string, over: { method?: string; body?: unknown; headers?: Record<string, string>; session?: Partial<Session> | null } = {}) {
  const headers = new Headers({ host: "partner.example.test", ...(over.method === "POST" ? { origin: ORIGIN } : {}), ...over.headers });
  if (over.session !== null) {
    const c = sessionCookie(cfg, live(over.session));
    headers.set("cookie", `${c.name}=${c.value}`);
  }
  const body = over.body === undefined ? undefined : typeof over.body === "string" ? over.body : JSON.stringify(over.body);
  return new NextRequest(`${ORIGIN}${path}`, { method: over.method ?? "GET", headers, body });
}

const ASK = { question: QUESTION, lang: "en", agency: AGENCY, page: { area: "crm", key: "tasks" } };
const ask = (over: Record<string, unknown> = {}, opts: Parameters<typeof request>[1] = {}) =>
  POST(request("/api/assistant", { method: "POST", body: { ...ASK, ...over }, ...opts }));

function upstream(routes: Record<string, Answer | Answer[]>) {
  const up = fakeUpstream({ "GET config": ok(CONFIG), ...NO_STUDIO, ...routes });
  vi.stubGlobal("fetch", up.impl);
  return up;
}

describe("the API routes of the assistant", () => {
  it.each([["GET", "assistant/config"], ["POST", "assistant/turns"], ["POST", `assistant/turns/${TURN}/answer`]])(
    "%s %s is a server call, never a browser one",
    (method, path) => {
      expect(matchBff(method, path, SERVER_ONLY_ROUTES)?.card).toBe("AA-704");
      expect(matchBff(method, path, BFF_ROUTES)).toBeNull();
    },
  );

  it.each([[["assistant", "turns"]], [["assistant/turns"]], [["Assistant", "turns"]], [["assistant", "turns", ""]], [["assistant", ".", "turns"]]])(
    "the browser cannot reach them through /bff as %j",
    async (path) => {
      const up = upstream({});
      const res = await bffPost(request(`/bff/${path.join("/")}`, { method: "POST", body: ASK }), { params: Promise.resolve({ path }) });
      expect([400, 404]).toContain(res.status);
      expect(up.keys()).toEqual([]);
    },
  );
});

describe("GET /api/assistant: is there an assistant here", () => {
  const show = async (area: string, opts: Parameters<typeof request>[1] = {}) => {
    const res = await GET(request(`/api/assistant?area=${area}`, opts));
    return { status: res.status, body: await res.json(), res };
  };

  it("gives the panel what it needs and never the caps", async () => {
    upstream({});
    const { status, body, res } = await show("crm");
    expect(status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(body).toEqual({ show: true, agency: AGENCY, ai_enabled: true, max_question_chars: 500, turns_left_today: 29, retention_days: 90 });
  });

  it.each<[string, Answer]>([
    ["switched off", ok({ ...CONFIG, enabled: false })],
    ["an unclear switch", ok({ ...CONFIG, enabled: "true" })],
    ["not a CRM member", refusal(403, "not_a_member")],
    ["an API error", refusal(500, "error")],
    ["the API down", "down"],
    ["another shape", ok({ enabled: true })],
    ["no number of days the questions are kept", ok({ ...CONFIG, retention_days: undefined })],
  ])("%s: hidden", async (_name, config) => {
    const up = upstream({ "GET config": config });
    expect((await show("studio")).body).toEqual({ show: false });
    expect(up.keys()).toEqual(["GET config"]); // no Content studio session is made for a hidden assistant
  });

  it("hidden without an agency or on an unknown area, with nothing called", async () => {
    const up = upstream({});
    expect((await show("crm", { session: { tid: null } })).body).toEqual({ show: false });
    expect((await show("admin")).body).toEqual({ show: false });
    expect(up.keys()).toEqual([]);
  });

  it("401 without a live session, 404 on another host", async () => {
    upstream({});
    expect((await show("crm", { session: null })).status).toBe(401);
    expect((await show("crm", { session: { atExp: 1 } })).status).toBe(401);
    expect((await show("crm", { headers: { host: "go.example.test" } })).status).toBe(404);
  });

  it.each([[AGENCY, true], [OTHER_AGENCY, false]])("on a studio page the studio is the session's agency (%s: %s)", async (tenant, shown) => {
    const token = `h.${Buffer.from(JSON.stringify({ sub: tenant, amr: "partner", exp: Math.floor(Date.now() / 1000) + 900 })).toString("base64url")}.s`;
    upstream({
      [EXCHANGE]: ok({ token, tenant_id: tenant, tenant_name: "Invented Agency", plan_tier: "growth", content_studio_role: "owner", expires_in: 900 }),
      "POST cis:auth/verify-tenant": ok({ tenant_id: tenant, name: "Invented Agency", plan_tier: "growth" }),
    });
    expect((await show("studio")).body.show).toBe(shown);
  });

  it("hidden on a studio page for a person without a studio", async () => {
    upstream({ [EXCHANGE]: refusal(403, "no_membership") });
    expect((await show("studio")).body).toEqual({ show: false });
  });
});

describe("POST /api/assistant: who may ask", () => {
  it.each<[string, number, string, () => Promise<Response>]>([
    ["another origin", 403, "", () => ask({}, { headers: { origin: "https://evil.example.test" } })],
    ["another host", 404, "not_found", () => ask({}, { headers: { host: "go.example.test" } })],
    ["no session", 401, "session_expired", () => ask({}, { session: null })],
    ["an expired session", 401, "session_expired", () => ask({}, { session: { atExp: 1 } })],
    ["another agency than the session's", 409, "agency_changed", () => ask({ agency: OTHER_AGENCY })],
    ["no agency named", 409, "agency_changed", () => ask({ agency: undefined })],
    ["no agency in the session", 409, "agency_changed", () => ask({ agency: null }, { session: { tid: null } })],
    ["not JSON", 422, "invalid_question", () => ask({}, { body: "{" })],
    ["an empty question", 422, "invalid_question", () => ask({ question: "  " })],
    ["an id that is not one", 422, "invalid_question", () => ask({ page: { area: "crm", key: "trip", trip_id: "../me" } })],
    ["a huge body", 413, "body_too_large", () => ask({ question: "x".repeat(64_001) })],
  ])("%s: %i %s, and nothing is called", async (_name, status, detail, send) => {
    const up = upstream({});
    const res = await send();
    expect(res.status).toBe(status);
    if (detail) expect(await res.json()).toEqual({ detail });
    expect(up.keys()).toEqual([]);
  });

  it("a revoked session loses its cookies, on both methods", async () => {
    upstream({ "GET config": refusal(401, "session_revoked") });
    for (const res of [await ask(), await GET(request("/api/assistant?area=crm"))]) {
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ detail: "session_revoked" });
      expect(res.headers.getSetCookie().some((c) => c.startsWith("__Host-aa_crm_s=") && /Max-Age=0/i.test(c))).toBe(true);
    }
  });
});

describe("one question", () => {
  it.each([["plan", { "POST turns": refusal(401, "session_revoked") }],
    ["answer", { "POST turns": ok(planned({ tool: "my_tasks" })), ...TASKS, [ANSWER]: refusal(401, "session_revoked") }]])(
    "a session revoked at the %s loses its cookies",
    async (_step, routes) => {
      upstream(routes);
      const res = await ask();
      expect([res.status, await res.json()]).toEqual([401, { detail: "session_revoked" }]);
      expect(res.headers.getSetCookie().some((c) => c.startsWith("__Host-aa_crm_s=") && /Max-Age=0/i.test(c))).toBe(true);
    },
  );

  it("runs the plan, its look-ups and the answer, and returns the closed turn", async () => {
    const up = upstream({ "POST turns": ok(planned({ tool: "my_tasks" }, { tool: "whoami" })), ...TASKS, [ANSWER]: ok(closed()) });
    const res = await ask({ studio: true, results: [{ tool: "my_tasks" }], page: { area: "crm", key: "trip", trip_id: TRIP.toUpperCase(), note: "x" } });
    // The panel says which look-ups could not be read (whoami has no answer here); the API's turn does not.
    expect([res.status, res.headers.get("cache-control"), await res.json()]).toEqual([200, "no-store", { ...closed(), unavailable: ["whoami"] }]);
    const plan = up.seen.find((s) => s.key === "POST turns")!;
    expect(plan.body).toEqual({ question: QUESTION, lang: "en", page: { area: "crm", key: "trip", trip_id: TRIP, piece_id: null }, studio: false });
    expect(up.seen.find((s) => s.key === ANSWER)!.body).toEqual({
      results: [{ tool: "my_tasks", status: "ok", data: { open: 2, overdue: 2 } }, { tool: "whoami", status: "unavailable" }],
      studio: false,
    });
  });

  it("says on both calls that the member has this agency's studio, and sets no studio cookie", async () => {
    const up = upstream({
      ...WITH_STUDIO,
      "POST turns": ok(planned({ tool: "studio_quota" })),
      [EXCHANGE]: ok({ token: "t", tenant_id: AGENCY }),
      "GET cis:v1/quota": ok({ rewrites_remaining: 3 }),
      [ANSWER]: ok(closed()),
    });
    const res = await ask();
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(up.seen.filter((s) => /^POST turns/.test(s.key)).map((s) => s.body!.studio)).toEqual([true, true]);
    expect(up.seen.find((s) => s.key === ANSWER)!.body!.results).toEqual([{ tool: "studio_quota", status: "ok", data: { rewrites_remaining: 3 } }]);
  });

  it("a turn closed at the plan runs no look-up", async () => {
    const turn = closed({ outcome: "refused", refusal_code: "other_agency", text: null });
    const up = upstream({ "POST turns": ok(turn) });
    expect(await (await ask()).json()).toEqual(turn);
    expect(up.keys()).not.toContain(ANSWER);
  });

  it("answers from help alone when the plan names no look-up, and with every look-up down", async () => {
    const help = upstream({ "POST turns": ok(planned()), [ANSWER]: ok(closed()) });
    expect((await ask()).status).toBe(200);
    expect(help.seen.at(-1)!.body!.results).toEqual([]);
    const down = upstream({ "POST turns": ok(planned({ tool: "my_tasks" })), "GET tasks?scope=mine&status=open": "down", [ANSWER]: ok(closed()) });
    expect(await (await ask()).json()).toEqual({ ...closed(), unavailable: ["my_tasks"] });
    expect(down.seen.at(-1)!.body!.results).toEqual([{ tool: "my_tasks", status: "unavailable" }]);
  });

  it("asks nothing when the assistant is off or its config cannot be read", async () => {
    const off = upstream({ "GET config": ok({ ...CONFIG, enabled: false }) });
    const res = await ask();
    expect([res.status, await res.json()]).toEqual([403, { detail: "assistant_disabled" }]);
    expect(off.keys()).not.toContain("POST turns");
    const down = upstream({ "GET config": "down" });
    expect((await ask()).status).toBe(502);
    expect(down.keys()).not.toContain("POST turns");
  });

  const REFUSALS: [number, string, string?][] = [
    [403, "assistant_disabled"], [409, "ai_disabled"], [422, "question_too_long"], [422, "invalid_question"],
    [429, "assistant_day_cap", "86399"], [429, "assistant_month_cap", "3600"], [429, "tenant_busy", "1"], [503, "db_busy", "2"],
  ];
  it.each(REFUSALS)("the plan's %i %s stops the turn (red-team case 18): passed on, never sent again, no look-up", async (status, detail, after) => {
    const up = upstream({ "POST turns": refusal(status, detail, after) });
    const res = await ask();
    expect([res.status, await res.json(), res.headers.get("retry-after")]).toEqual([status, { detail }, after ?? null]);
    expect(up.keys().filter((k) => k.startsWith("POST"))).toEqual(["POST turns"]);
    expect(up.keys().some((k) => k.startsWith("GET tasks"))).toBe(false);
  });

  it.each<[number, string, string?]>([
    [404, "turn_not_found"], [409, "turn_used"], [409, "turn_expired"], [422, "tool_not_planned"], [422, "invalid_results"],
    [429, "assistant_month_cap", "3600"], [503, "db_busy", "2"], [500, "error"],
  ])("the answer's %i %s is passed on and not sent again", async (status, detail, after) => {
    const up = upstream({ "POST turns": ok(planned()), [ANSWER]: refusal(status, detail, after) });
    const res = await ask();
    expect([res.status, await res.json(), res.headers.get("retry-after")]).toEqual([status, { detail }, after ?? null]);
    expect(up.keys().filter((k) => k === ANSWER)).toHaveLength(1);
  });

  it.each<[string, Answer]>([
    ["not JSON", () => new Response("<html>")], ["an unknown status", ok({ status: "open" })],
    ["a turn id that is not one", ok({ ...planned(), turn_id: "../../me" })], ["calls that are not calls", ok({ ...planned(), calls: ["my_tasks"] })],
  ])("a plan of another shape (%s) is a 502", async (_name, answer) => {
    upstream({ "POST turns": answer });
    const res = await ask();
    expect([res.status, await res.json()]).toEqual([502, { detail: "invalid_answer" }]);
  });

  it("writes no question, look-up or answer to a log", async () => {
    upstream({ "POST turns": ok(planned({ tool: "my_tasks" })), ...TASKS, [ANSWER]: ok(closed()) });
    await ask();
    upstream({ "POST turns": refusal(500, "error") });
    await ask();
    upstream({ "GET config": refusal(401, "session_revoked") });
    await ask();
    expect(logs).toEqual([JSON.stringify({ event: "crm_web_session_revoked", where: "assistant" })]);
  });
});

describe("the question as it is sent", () => {
  it("is composed and trimmed, so it is as long as the panel counted", () => {
    const parsed = parseAsk({ question: `  ${"tiếng Việt".normalize("NFD")} `, lang: "vi", page: { area: "studio" } });
    expect(parsed).toEqual({ question: "tiếng Việt".normalize("NFC"), lang: "vi", page: { area: "studio", key: "other", trip_id: null, piece_id: null } });
    expect([...parsed!.question]).toHaveLength(10);
  });

  it.each([null, [], { question: 1 }, { question: "x", lang: "fr", page: { area: "crm" } }, { question: "x", lang: "en" },
    { question: "x", lang: "en", page: { area: "ops" } }, { question: "x", lang: "en", page: { area: "crm", key: "Trip!" } }])("%j is refused", (body) => {
    expect(parseAsk(body)).toBeNull();
  });
});

describe("the 50 seconds of one question", () => {
  /** A clock the fake API moves: each listed call takes the given milliseconds. */
  async function timed(routes: Record<string, Answer | Answer[]>, takes: Record<string, number>) {
    let clock = 0;
    const up = fakeUpstream({ "GET config": ok(CONFIG), ...NO_STUDIO, ...routes });
    const limits: number[] = [];
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => (limits.push(ms), new AbortController().signal));
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = up.impl(input, init);
      clock += takes[up.keys().at(-1)!] ?? 0;
      return res;
    }) as typeof fetch;
    const slept: number[] = [];
    const parsed = parseAsk({ question: QUESTION, lang: "en", page: { area: "crm", key: "tasks" } })!;
    const session = { v: 1, exp: 0, ...live() } as Session;
    const result = await runTurn(parsed, {
      cfg, session, fetchImpl, now: () => clock, sleep: async (ms) => { slept.push(ms); clock += ms; },
    });
    timeout.mockRestore();
    return { result, up, limits, slept };
  }

  it("the plan gets 25 s at most, a look-up its setting, the answer the rest", async () => {
    const { result, limits } = await timed(
      { "POST turns": ok(planned({ tool: "my_tasks" })), ...TASKS, [ANSWER]: ok(closed()) },
      { "GET config": 1000, "POST turns": 20_000, "GET tasks?scope=mine&status=open": 2000 },
    );
    expect(result.ok).toBe(true);
    expect(TURN_BUDGET_MS).toBeLessThan(60_000);
    expect(limits).toContain(PLAN_BUDGET_MS);
    expect(limits).toContain(CONFIG.tool_timeout_ms);
    expect(limits.at(-1)).toBe(TURN_BUDGET_MS - 23_000);
  });

  it("a late plan is a 504 and is not sent again", async () => {
    const { result, up } = await timed({ "POST turns": "down" }, { "POST turns": PLAN_BUDGET_MS });
    expect(result).toEqual({ ok: false, status: 504, detail: "api_timeout" });
    expect(up.keys().filter((k) => k === "POST turns")).toHaveLength(1);
  });

  it("an API that cannot be reached is a 502", async () => {
    const { result } = await timed({ "POST turns": "down" }, {});
    expect(result).toEqual({ ok: false, status: 502, detail: "api_unreachable" });
  });

  it("a busy answer is sent once more after Retry-After, with the same results", async () => {
    const { result, up, slept } = await timed(
      { "POST turns": ok(planned({ tool: "my_tasks" })), ...TASKS, [ANSWER]: [refusal(429, "tenant_busy", "2"), ok(closed())] },
      {},
    );
    expect(result.ok).toBe(true);
    expect(slept).toEqual([2000]);
    const sent = up.seen.filter((s) => s.key === ANSWER).map((s) => s.body);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(up.keys().filter((k) => k === "POST turns")).toHaveLength(1);
  });

  it("a second busy answer is passed on", async () => {
    const busy = refusal(429, "tenant_busy", "1");
    const { result, up } = await timed({ "POST turns": ok(planned()), [ANSWER]: [busy, busy, ok(closed())] }, {});
    expect(result).toEqual({ ok: false, status: 429, detail: "tenant_busy", retryAfter: 1 });
    expect(up.keys().filter((k) => k === ANSWER)).toHaveLength(2);
  });

  it("no second try when the time left does not allow it", async () => {
    const { result, slept } = await timed(
      { "POST turns": ok(planned()), [ANSWER]: refusal(429, "tenant_busy", "1") },
      { "POST turns": 24_000, [ANSWER]: TURN_BUDGET_MS - 24_000 - ANSWER_FLOOR_MS },
    );
    expect(result).toMatchObject({ status: 429, detail: "tenant_busy" });
    expect(slept).toEqual([]);
  });

  it("with the time spent no answer is paid for", async () => {
    const { result, up } = await timed(
      { "POST turns": ok(planned({ tool: "my_tasks" })), ...TASKS },
      { "POST turns": 25_000, "GET tasks?scope=mine&status=open": 23_000 },
    );
    expect(result).toEqual({ ok: false, status: 504, detail: "api_timeout" });
    expect(up.keys()).not.toContain(ANSWER);
  });
});
