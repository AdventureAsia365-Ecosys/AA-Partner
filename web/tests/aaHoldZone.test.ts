// AA-1355 (S307 finding): the builder printed AA's hold end as "3:32 am UTC". An AA hold time now shows in the agency's
// zone (Settings > Pipeline, sent with the builder view and the trip page), else the browser's zone once hydrated,
// else UTC; the time always carries its zone label. Server render and the first client render agree (no browser zone
// before hydration, S262 AA-957).
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { browserZone, displayZone, useDisplayZone } from "@/components/useDisplayZone";
import { formatInstant } from "@/lib/dates";

describe("the zone of AA hold times", () => {
  it("is the agency's, else the browser's, else UTC", () => {
    expect(displayZone("Asia/Bangkok", "Europe/Paris")).toBe("Asia/Bangkok");
    expect(displayZone(null, "Europe/Paris")).toBe("Europe/Paris");
    expect(displayZone(undefined, null)).toBe("UTC");
    expect(displayZone("", null)).toBe("UTC");
    expect(typeof browserZone()).toBe("string");
  });

  it("prints the time in that zone with its label", () => {
    const at = "2026-12-08T20:32:00+00:00";
    expect(formatInstant(at, "en-AU", displayZone("Asia/Ho_Chi_Minh", null))).toMatch(/9 Dec 2026, 3:32\s?am GMT\+7/i);
    expect(formatInstant(at, "en-AU", displayZone(null, null))).toMatch(/UTC/);
  });

  it("the server render uses the agency zone, or UTC until the browser's is known", () => {
    const Probe = ({ agency }: { agency: string | null }) => createElement("span", null, useDisplayZone(agency));
    expect(renderToString(createElement(Probe, { agency: "Asia/Bangkok" }))).toContain("Asia/Bangkok");
    expect(renderToString(createElement(Probe, { agency: null }))).toContain("UTC");
  });
});
