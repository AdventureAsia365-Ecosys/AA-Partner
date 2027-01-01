// AA-1189 D6 — the agency's CRM plan ended: /crm/v1/me plan_lapse drives the grace banner and the "plan ended" page
// (lib/planLapse.ts); the CRM pages go to /plan-ended past the grace period, the page uses only the routes the API
// leaves open (add-ons, data export and requests), and every message exists in English and Vietnamese.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BFF_ROUTES, matchBff } from "@/lib/bff";
import { disconnectPath } from "@/lib/calendarSync";
import { MESSAGES } from "@/lib/i18n";
import {
  CRM_NOT_ENTITLED,
  PLAN_ENDED_PATH,
  isPlanEndedRefusal,
  planEnded,
  planLapseOf,
  renewText,
} from "@/lib/planLapse";

const WEB = path.resolve(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(WEB, rel), "utf8");
const lapse = (state: string, msg: unknown = { en: "Call AA.", vi: "Gọi AA." }) => ({
  plan_lapse: { state, lapsed_at: "2026-12-01T00:00:00+00:00", grace_ends_at: "2026-12-08T00:00:00+00:00", renew_message: msg },
});

describe("the plan lapse from /me", () => {
  it("reads grace and ended, and nothing for a live plan, an older API or a malformed answer", () => {
    expect(planLapseOf(lapse("grace"))?.state).toBe("grace");
    expect(planEnded(lapse("ended"))).toBe(true);
    expect(planEnded(lapse("grace"))).toBe(false);
    for (const me of [{}, { plan_lapse: null }, lapse("paused"), { plan_lapse: { state: "ended" } }, null, undefined]) {
      expect(planLapseOf(me as never)).toBeNull();
      expect(planEnded(me as never)).toBe(false);
    }
  });

  it("the renewal message follows the language, English when Vietnamese is missing", () => {
    expect(renewText(planLapseOf(lapse("ended"))!, "vi")).toBe("Gọi AA.");
    expect(renewText(planLapseOf(lapse("ended"))!, "en")).toBe("Call AA.");
    expect(renewText(planLapseOf(lapse("ended", { en: "Call AA." }))!, "vi")).toBe("Call AA.");
  });

  it("a 403 crm_not_entitled is the plan-ended state, any other refusal is not", () => {
    expect(isPlanEndedRefusal(403, CRM_NOT_ENTITLED)).toBe(true);
    expect(isPlanEndedRefusal(403, "tenant_locked")).toBe(false);
    expect(isPlanEndedRefusal(409, CRM_NOT_ENTITLED)).toBe(false);
  });
});

describe("the web", () => {
  it("every CRM page goes to the plan-ended page once the grace period is over", () => {
    const ctx = read("lib/crmContext.ts");
    expect(ctx).toContain("const away = elsewhere(me.data, back);");
    expect(ctx).toContain("return planEnded(me) ? PLAN_ENDED_PATH : null;");
    expect(PLAN_ENDED_PATH).toBe("/plan-ended");
    const layout = read("app/(crm)/layout.tsx");
    expect(layout).toContain("<PlanGraceBanner");
  });

  it("the plan-ended page lives outside the CRM shell and calls only the routes the API leaves open", () => {
    const page = read("app/plan-ended/page.tsx");
    expect(page).not.toMatch(/from "@\/lib\/crmContext"/);
    const calls = [...page.matchAll(/crmCall<[^>]+>\(cfg, session, "(GET|POST)", "([^"]+)"/g)].map((m) => `${m[1]} ${m[2]}`);
    expect(calls.sort()).toEqual([
      "GET add-ons",
      "GET calendar/connections",
      "GET data/exports",
      "GET data/requests",
      "GET lifecycle/offboarding",
    ]);
    for (const [method, sub] of [["GET", "add-ons"], ["POST", "add-on-requests"], ["GET", "data/exports"], ["POST", "data/exports"]] as const) {
      expect(matchBff(method, sub, BFF_ROUTES), `${method} ${sub}`).toBeTruthy();
    }
  });

  // S299 follow-up: the owner's exit paths the API exempts are reachable from the page, and every route the page and
  // its panels call is one the API leaves open (app.plan_lapse.EXEMPT_ROUTES, read from the API source).
  it("every call of the page and its panels is an exempt route of the API", () => {
    const api = readFileSync(path.join(WEB, "..", "api", "app", "plan_lapse.py"), "utf8");
    const exempt = [...api.matchAll(/\("(GET|POST)", "(\/[^"]*)"\)/g)].map(([, method, route]) => ({
      method,
      re: new RegExp(`^${route.slice(1).replace(/\{[a-z_]+\}/g, "[^/]+")}$`),
    }));
    expect(exempt.length).toBeGreaterThanOrEqual(20);
    const isExempt = (method: string, sub: string) => exempt.some((e) => e.method === method && e.re.test(sub));
    const ID = "0b3c6a52-7f4e-4d7b-9a51-2c8e6f1d4a90";
    const used = [
      // the server page
      ["GET", "add-ons"], ["GET", "data/exports"], ["GET", "data/requests"], ["GET", "lifecycle/offboarding"],
      ["GET", "calendar/connections"],
      // the browser: AddOnsView, DataExportsView, DataRequestsView, OffboardingPanel, PlanEndedCalendar
      ["POST", "add-on-requests"], ["POST", "data/exports"], ["POST", `data/exports/${ID}/link`],
      ["POST", "lifecycle/offboarding"], ["POST", `lifecycle/offboarding/${ID}/cancel`],
      ["POST", `lifecycle/offboarding/${ID}/erase`], ["POST", `lifecycle/offboarding/${ID}/accept`],
      ["GET", `lifecycle/offboarding/${ID}/export`], ["POST", `calendar/connections/${ID}/disconnect`],
    ] as const;
    for (const [method, sub] of used) expect(isExempt(method, sub), `${method} ${sub}`).toBe(true);
    // the routes the browser calls go through the BFF allow-list
    for (const [method, sub] of used.slice(5)) expect(matchBff(method, sub, BFF_ROUTES), `${method} ${sub}`).toBeTruthy();
    expect(isExempt("GET", "lifecycle")).toBe(false); // the full Data and privacy view stays closed
    // the panels' own source names these paths
    const off = read("components/settings/OffboardingPanel.tsx");
    for (const p of ["lifecycle/offboarding/${off.request_id}/erase", "lifecycle/offboarding/${requestId}/export", '"lifecycle/offboarding"']) {
      expect(off).toContain(p);
    }
    expect(disconnectPath({ calendar_connection_id: ID })).toBe(`calendar/connections/${ID}/disconnect`);
    const page = read("app/plan-ended/page.tsx");
    expect(page).toContain("<OffboardingPanel");
    // the dry-run notice of Settings > Data and privacy shows above the panel when deletions only count
    expect(page).toMatch(/leaving\.data\.deletion_dry_run && \(\s*<p data-testid="data-dry-run"/);
    expect(page).toContain("<CalendarPart");
    expect(read("app/(crm)/settings/data/page.tsx")).toContain("<OffboardingPanel");
  });

  it("a live plan reads 'open', never 'open again' (/me cannot tell a renewal from a plan that never ended)", () => {
    expect(MESSAGES.en["plan.ended.active"]).toBe("The CRM is open for this agency.");
    expect(MESSAGES.vi["plan.ended.active"]).not.toMatch(/lại/);
  });

  it("every plan message exists in both languages", () => {
    const keys = Object.keys(MESSAGES.en).filter((k) => k.startsWith("plan."));
    expect(keys).toEqual(expect.arrayContaining(["plan.grace", "plan.ended.title", "plan.ended.help", "plan.ended.ownerOnly"]));
    for (const k of keys) expect((MESSAGES.vi as Record<string, string>)[k], k).toBeTruthy();
  });

  it("the plan-ended page is in the visual run", () => {
    expect(readFileSync(path.join(WEB, "..", "e2e", "visual", "pages.ts"), "utf8")).toContain('crm("plan-ended", "/plan-ended")');
  });
});
