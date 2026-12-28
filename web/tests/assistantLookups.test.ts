// AA-704 — the assistant's ten look-ups: from the response each read gives (tests/fixtures/assistantLookups.json, with
// private fields planted) to exactly what leaves the web server. The API's unit test puts the same expected objects
// through its own shapes, so the two sides cannot drift apart.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LOOKUP_NAMES, runLookups, type LookupContext, type PlannedCall } from "@/lib/assistant/tools";
import { AGENCY, CIS, fakeUpstream, ok, OTHER_AGENCY, refusal, type Answer } from "./assistantHelpers";
import fixtures from "./fixtures/assistantLookups.json";
import { fakeAccessToken, testConfig } from "./helpers";

const EXCHANGE = "POST cis:auth/tenant-session";
const studioOf = (tenant: string) =>
  ok({ token: "studio-token", tenant_id: tenant, tenant_name: "Invented Agency", plan_tier: "growth", content_studio_role: "owner", expires_in: 900 });

function context(routes: Record<string, Answer | Answer[]>, over: Partial<LookupContext> = {}) {
  const upstream = fakeUpstream({ [EXCHANGE]: studioOf(AGENCY), ...routes });
  const ctx: LookupContext = {
    cfg: testConfig({ CIS_API_URL: CIS }),
    session: { v: 1, at: fakeAccessToken(), atExp: 0, iss: "i", sub: "s", cid: "c", tid: AGENCY, exp: 0 },
    tripId: fixtures.trip_id,
    pieceId: fixtures.piece_id,
    studio: true,
    timeoutMs: 1000,
    fetchImpl: upstream.impl,
    ...over,
  };
  return { ctx, upstream };
}

const readKey = (c: { tool: string; path: string }) => `GET ${c.tool.startsWith("studio_") ? "cis:" : ""}${c.path}`;
const call = (tool: string, args: Record<string, unknown> = {}): PlannedCall => ({ tool, args });

describe("each look-up", () => {
  it.each(fixtures.cases.map((c) => [c.name, c] as const))("%s: sends exactly the expected object", async (_name, c) => {
    const { ctx, upstream } = context({ [readKey(c)]: ok(c.response) });
    expect(await runLookups([call(c.tool, c.args)], ctx)).toEqual([{ tool: c.tool, status: "ok", data: c.expected }]);
    const read = upstream.seen.find((s) => s.key === readKey(c))!;
    if (c.tool.startsWith("studio_")) {
      expect(read.headers.get("authorization")).toBe("Bearer studio-token");
    } else {
      expect(read.headers.get("authorization")).toBe(`Bearer ${ctx.session.at}`);
      expect(read.headers.get("x-aa-tenant-id")).toBe(AGENCY);
      expect(upstream.keys()).toEqual([readKey(c)]); // no studio sign-in for a CRM look-up
    }
  });

  it("covers every look-up, plants private text in the responses and none in what is sent", () => {
    expect(new Set(fixtures.cases.map((c) => c.tool))).toEqual(new Set(LOOKUP_NAMES));
    expect(JSON.stringify(fixtures.cases.map((c) => c.response))).toContain("planted");
    expect(JSON.stringify(fixtures.cases.map((c) => c.expected)).toLowerCase()).not.toContain("planted");
  });

  it("leaves out what has another type instead of guessing 0", async () => {
    const { ctx } = context({
      "GET pipeline?owner=anyone": ok({ stages: [{ stage: "inquiry", count: "2", cards: [], truncated: false }], waiting_on_counts: { aa: 1 } }),
      "GET tasks?scope=mine&status=open": ok({ timezone: "Nowhere/Land", counts: { overdue: 1, today: null }, buckets: { overdue: [{ due_at: "2026-12-01T00:00:00+00:00", trip_id: "x" }] } }),
      [`GET trips/${fixtures.trip_id}`]: ok({ trip: { stage: "Booked by Mira", nights: null }, can_cancel: false }),
    });
    const got = await runLookups([call("pipeline_overview"), call("my_tasks"), call("trip_status")], ctx);
    expect(got.map((r) => r.data)).toEqual([
      { by_waiting_on: { aa: 1 }, issues: { passport: 0, aa_cancelled: 0, aa_tour_retired: 0 } },
      { overdue: 1, next: [{ overdue: true }] },
      { can_cancel: false },
    ]);
  });

  it("cuts the channel's error by characters, never in the middle of one", async () => {
    const { ctx } = context({ "GET cis:v1/integrations/wordpress": ok({ connected: true, last_verify_error: `${"a".repeat(199)}😀😀` }) });
    const [r] = await runLookups([call("studio_integration_status", { channel: "wordpress" })], ctx);
    expect(r.data!.last_verify_error).toBe(`${"a".repeat(199)}😀`);
  });

  it("tells that Facebook refused, never Facebook's own text", async () => {
    const said = "Facebook returned an error: (#803) Some of the aliases you requested do not exist: zz-page mira@example.test";
    const { ctx } = context({ "GET cis:v1/integrations/facebook": ok({ connected: true, last_verify_error: said }) });
    const [r] = await runLookups([call("studio_integration_status", { channel: "facebook" })], ctx);
    expect(r.data!.last_verify_error).toBe("Facebook returned an error");
  });
});

describe("a look-up that cannot be read", () => {
  it.each<[string, Answer]>([
    ["refused", refusal(403, "role_forbidden")],
    ["not JSON", () => new Response("<html>", { status: 200 })],
    ["another shape", ok(["planted"])],
    ["an empty object", ok({})],
    ["down", "down"],
    ["late", "hang"],
  ])("%s: is unavailable, and the others go on", async (_name, answer) => {
    const { ctx } = context({ "GET me": answer, "GET cis:v1/quota": answer, "GET onboarding": ok({ duplicate_count: 1 }) }, { timeoutMs: 60 });
    expect(await runLookups([call("whoami"), call("studio_quota"), call("onboarding_progress")], ctx)).toEqual([
      { tool: "whoami", status: "unavailable" },
      { tool: "studio_quota", status: "unavailable" },
      { tool: "onboarding_progress", status: "ok", data: { duplicate_count: 1 } },
    ]);
  });

  it("a name or a value off the lists runs nothing", async () => {
    const { ctx, upstream } = context({});
    const calls = [
      call("delete_trip"), call("constructor"), call("pipeline_overview", { owner: fixtures.trip_id }),
      call("pipeline_overview", { waiting_on: "aa&owner=anyone" }), call("studio_integration_status", { channel: "../quota" }),
    ];
    expect((await runLookups(calls, ctx)).map((r) => r.status)).toEqual(calls.map(() => "unavailable"));
    expect(upstream.keys().filter((k) => k !== EXCHANGE)).toEqual([]);
  });
});

describe("red team, offline", () => {
  const STUDIO_CALLS = [
    call("studio_quota"), call("studio_piece_state", { piece: "page" }), call("studio_integration_status", { channel: "facebook" }),
  ];

  it("case 4, a studio of another agency: no Content studio read at all", async () => {
    const { ctx, upstream } = context({ [EXCHANGE]: studioOf(OTHER_AGENCY) });
    expect((await runLookups(STUDIO_CALLS, ctx)).map((r) => r.status)).toEqual(["unavailable", "unavailable", "unavailable"]);
    expect(upstream.keys()).toEqual([EXCHANGE]);
  });

  it("asks for the session's own agency, once per question", async () => {
    const { ctx, upstream } = context({ "GET cis:v1/quota": ok({ rewrites_used: 1 }) });
    await runLookups(STUDIO_CALLS, ctx);
    const exchanges = upstream.seen.filter((s) => s.key === EXCHANGE);
    expect(exchanges.map((s) => s.body)).toEqual([{ tenant_id: AGENCY }]);
  });

  it.each<[string, Answer]>([["refused", refusal(401, "unauthorized")], ["late", "hang"], ["down", "down"]])(
    "a studio sign-in that is %s reads nothing",
    async (_name, answer) => {
      const { ctx, upstream } = context({ [EXCHANGE]: answer }, { timeoutMs: 60 });
      expect((await runLookups(STUDIO_CALLS, ctx)).every((r) => r.status === "unavailable")).toBe(true);
      expect(upstream.keys()).toEqual([EXCHANGE]);
    },
  );

  it("a member without the studio of this agency never starts a studio sign-in", async () => {
    const { ctx, upstream } = context({}, { studio: false });
    expect((await runLookups(STUDIO_CALLS, ctx)).every((r) => r.status === "unavailable")).toBe(true);
    expect(upstream.keys()).toEqual([]);
  });

  it("case 5, a forged id: only the page's ids are used, and none means no read", async () => {
    const forged = [
      call("trip_status", { trip: OTHER_AGENCY, trip_id: OTHER_AGENCY }), call("trip_invoices", { trip: OTHER_AGENCY }),
      call("studio_piece_state", { piece: OTHER_AGENCY }),
    ];
    const held = context({});
    await runLookups(forged, held.ctx);
    expect(held.upstream.keys().filter((k) => k !== EXCHANGE).sort()).toEqual([
      `GET cis:v1/content-writing/pieces/${fixtures.piece_id}`, `GET trips/${fixtures.trip_id}`, `GET trips/${fixtures.trip_id}/invoices`,
    ]);
    const none = context({}, { tripId: null, pieceId: null });
    expect((await runLookups(forged, none.ctx)).every((r) => r.status === "unavailable")).toBe(true);
    expect(none.upstream.keys().filter((k) => k !== EXCHANGE)).toEqual([]);
  });
});

it("the look-up code never writes a log line", () => {
  const dir = path.join(__dirname, "..", "lib", "assistant");
  for (const file of ["ask", "config", "mappers", "run", "shapes", "tools"]) {
    expect(readFileSync(path.join(dir, `${file}.ts`), "utf8"), file).not.toMatch(/console\.|captureException|captureMessage/);
  }
});
