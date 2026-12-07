// e2e/unit/mobile-metrics.spec.ts — AA-1386: the pure rules of the phone measurement (mobile/metrics.ts). No browser,
// no network: npx playwright test -c playwright.unit.config.ts
import { expect, test } from "@playwright/test";
import { auditBoxes, baselinesOf, layoutFlags, median, summarise, vitalsFlags, type Box, type StepResult } from "../mobile/metrics";

const VIEW = { width: 390, height: 664 };

function box(over: Partial<Box>): Box {
  return { label: "button", kind: "target", x: 10, y: 10, width: 48, height: 48, ...over };
}

test("tap targets are counted against 24, 44 and 48 px", () => {
  const a = auditBoxes([box({ width: 20, height: 20 }), box({ width: 46, height: 46 }), box({ width: 100, height: 18 }), box({})], VIEW, 390);
  expect(a.targetsTotal).toBe(4);
  expect(a.targetsUnder24).toBe(2);
  expect(a.targetsUnder44).toBe(2);
  expect(a.targetsUnder48).toBe(3);
  expect(a.smallTargets).toHaveLength(2);
});

test("hidden boxes are ignored; a box off the left or right edge breaks the layout unless it is in a scroller", () => {
  const a = auditBoxes(
    [box({ width: 0 }), box({ label: "left", x: -57, width: 340 }), box({ label: "table", x: 300, width: 200, inScroller: true }), box({ label: "right", x: 300, width: 120 })],
    VIEW,
    430,
  );
  expect(a.targetsTotal).toBe(3);
  expect(a.overflowing).toEqual(["left (-57..283)", "right (300..420)"]);
  expect(a.pageOverflowX).toBe(40);
});

test("text fields under 16 px are listed (iOS zooms on focus); tall fixed layers are listed", () => {
  const a = auditBoxes(
    [box({ kind: "field", label: "textarea", fontSize: 13 }), box({ kind: "field", label: "input", fontSize: 16 }), box({ kind: "fixed", label: "drawer", height: 664 }), box({ kind: "fixed", label: "bar", height: 56 })],
    VIEW,
    390,
  );
  expect(a.zoomFields).toEqual(["textarea 13px"]);
  expect(a.tallFixed).toEqual(["drawer 48x664"]);
  expect(layoutFlags(a)).toEqual(["1 field(s) zoom on iOS", "1 tall fixed layer(s)"]);
});

test("Web Vitals lines and the median", () => {
  const t = { ttfb: 1, domContentLoaded: 1, load: 1, fcp: 1, lcp: 2600, longestInteraction: 250, cls: 0.2, tapToReady: 10 };
  expect(vitalsFlags(t)).toEqual(["LCP>2.5s", "INP>200ms", "CLS>0.1"]);
  expect(vitalsFlags({ ...t, lcp: null, longestInteraction: null, cls: null })).toEqual([]);
  expect(median([3, 1, 2])).toBe(2);
  expect(median([4, 1, 2, 3])).toBe(2.5);
  expect(median([])).toBeNull();
});

test("baselines keep numbers only, and a refused report says so", () => {
  const body = { success: [{ key: "first_reply_median", value: 4.4 }, { key: "quiet_leads", value: 0 }], team: { unanswered_24h: 9, members: [{ member_id: "m" }] } };
  expect(baselinesOf(200, body)).toEqual({ status: 200, period: "90d", firstReplyMedianMin: 4.4, unanswered24h: 9, quietLeads: 0 });
  expect(baselinesOf(403, null)).toEqual({ status: 403, period: "90d", firstReplyMedianMin: null, unanswered24h: null, quietLeads: null });
});

test("the summary has one table per device and the flow totals", () => {
  const step = (device: string, flow: string, taps: number): StepResult => ({
    device,
    flow,
    step: "s",
    url: "/home",
    taps,
    scrollScreens: 0,
    timings: { ttfb: 100, domContentLoaded: 200, load: 300, fcp: 150, lcp: 400, longestInteraction: 32, cls: 0, tapToReady: 60 },
    layout: auditBoxes([box({})], VIEW, 390),
    screenshot: null,
  });
  const md = summarise([step("iphone-13", "bell", 1), step("iphone-13", "bell", 2), step("pixel-7", "task", 4)], { started: "r", base: "b", engine: { "iphone-13": "chromium", "pixel-7": "chromium" } });
  expect(md).toContain("## iphone-13 (chromium)");
  expect(md).toContain("## pixel-7 (chromium)");
  expect(md).toContain("| iphone-13 | bell | 2 | 60 |");
  expect(md).toContain("| pixel-7 | task | 4 | 60 |");
});
