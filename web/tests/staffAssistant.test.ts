// web/tests/staffAssistant.test.ts — AA-704: the staff view of the agency assistant's use: who may open it, what its query
// may carry, its helpers, and that a row type names no text and nobody. Run: npm test (CI: Web Build, "Unit tests").
import { expect, it } from "vitest";
import { MESSAGES } from "@/lib/i18n";
import {
  capShare, monthLabel, purgeOutcomeKey, shiftMonth, usageBy, usageHref, usageMonth, type AssistantPurgeRun,
} from "@/lib/staffAssistant";
import { allowedQuery, groupAllowed, matchStaffBff } from "@/lib/staffBff";

const RUN: AssistantPurgeRun = {
  finished_at: "2026-12-28T18:00:09+00:00", status: "succeeded", dry_run: true, reason_code: null, retention_days: 90,
  due_count: 1, held_count: 0, deleted_count: 0, failed_count: 0,
};

it("is a read for the operations desk only, with a month and a grouping in its query", () => {
  const route = matchStaffBff("GET", "assistant/usage")!;
  expect(groupAllowed(route, ["crm-ops"])).toBe(true);
  expect(groupAllowed(route, ["crm-support"])).toBe(false);
  for (const method of ["POST", "PUT", "DELETE"]) expect(matchStaffBff(method, "assistant/usage")).toBeNull();
  const sent = allowedQuery("assistant/usage", new URLSearchParams("month=2026-12&by=day&by=member&tenant=x&month=now"));
  expect(sent.toString()).toBe("month=2026-12&by=day");
});

it("reads the month and the grouping from the URL, or leaves them to the API", () => {
  expect([usageMonth("2026-12"), usageMonth("2026-13"), usageMonth("x"), usageMonth(undefined)]).toEqual(["2026-12", null, null, null]);
  expect([usageBy("day"), usageBy("member"), usageBy(undefined)]).toEqual(["day", "month", "month"]);
  expect([shiftMonth("2026-12", 1), shiftMonth("2027-01", -1)]).toEqual(["2027-01", "2026-12"]);
  expect(monthLabel("2026-12", "en-AU")).toBe("December 2026");
  expect(usageHref("2026-12", "day")).toBe("/staff/assistant?month=2026-12&by=day");
});

it("shows the spend as a share of the cap, and no share where there is no cap", () => {
  const total = { questions: 3, cost_usd: "4.036400", reserved_usd: "0", cap_usd: "10" };
  expect(capShare(total)).toBe(40);
  expect(capShare({ ...total, cap_usd: null })).toBeNull();
  expect(capShare({ ...total, cap_usd: "0" })).toBeNull();
});

it("says what the last cleanup did, in both languages", () => {
  const cases: [Partial<AssistantPurgeRun>, string][] = [
    [{}, "counted"],
    [{ dry_run: false }, "deleted"],
    [{ dry_run: null }, "counted"],
    [{ reason_code: "window_not_counted" }, "uncounted"],
    [{ dry_run: false, reason_code: "growth_stopped" }, "stopped"],
    [{ dry_run: false, reason_code: "dry_run_switched_on" }, "switched"],
    [{ status: "failed", dry_run: null }, "broken"],
  ];
  for (const [change, word] of cases) {
    const key = purgeOutcomeKey({ ...RUN, ...change });
    expect(key).toBe(`staff.assistant.purge.${word}`);
    for (const lang of ["en", "vi"] as const) expect(MESSAGES[lang][key]).toBeTruthy();
  }
});
