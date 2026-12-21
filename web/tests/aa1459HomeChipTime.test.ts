// AA-1459: the two source chips of the agency Today on Home (CRM, read on the server; Content studio, read in the
// browser) print their checked-at time with ONE formatter in the agency's zone, labelled, so the same moment shows the
// same time (before: the server render printed UTC and the browser its own zone, 7 hours apart). Fixed instants only.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { NeedsYouNow, type NeedsSource } from "@/app/_kit";
import type { TodayView } from "@/lib/agencyToday";
import { formatClock } from "@/lib/dates";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }), usePathname: () => "/home" }));
const { AgencyToday, sourceClock } = await import("@/components/home/AgencyToday");

const AT = "2031-03-04T07:05:00Z"; // 14:05 in Asia/Ho_Chi_Minh (GMT+7)
const NOW = Date.parse("2031-03-04T08:00:00Z");
const ZONE = "Asia/Ho_Chi_Minh";

/** The text of every <time> element in the markup. */
const times = (html: string) => [...html.matchAll(/<time[^>]*>([^<]*)<\/time>/g)].map((m) => m[1]);

describe("formatClock (lib/dates.ts)", () => {
  it("prints the time in the named zone with the zone's label, the day only when it is another day there", () => {
    expect(formatClock(AT, "en-AU", ZONE, NOW)).toBe("14:05 GMT+7");
    expect(formatClock(AT, "en-AU", "UTC", NOW)).toBe("07:05 UTC");
    // 23:30 UTC on 3 March is 06:30 on 4 March in the agency zone: the same agency day as NOW, so no date.
    expect(formatClock("2031-03-03T23:30:00Z", "en-AU", ZONE, NOW)).toBe("06:30 GMT+7");
    expect(formatClock("2031-03-02T07:05:00Z", "en-AU", ZONE, NOW)).toBe("2 Mar, 14:05 GMT+7");
  });

  it("an unknown zone prints UTC, labelled; an unreadable value is a dash", () => {
    expect(formatClock(AT, "en-AU", "Not/AZone", NOW)).toBe("07:05 UTC");
    expect(formatClock("not a time", "en-AU", ZONE, NOW)).toBe("—");
  });
});

describe("the Home source chips", () => {
  it("both chips print the same text for the same moment (one formatter, the agency zone)", () => {
    const sources: NeedsSource[] = [
      { id: "crm", label: "CRM", state: "ok", checkedAt: AT },
      { id: "studio", label: "Content studio", state: "ok", checkedAt: AT },
    ];
    const html = renderToStaticMarkup(
      createElement(NeedsYouNow, { rows: [], now: NOW, sources, clock: sourceClock("en-AU", ZONE) }),
    );
    expect(times(html)).toEqual(["14:05 GMT+7", "14:05 GMT+7"]);
  });

  it("the server render of the CRM chip uses the agency zone from the Today answer, not the server's", () => {
    const view: TodayView = {
      contract: "crm.today.v1", generated_at: AT, timezone: ZONE, role: "owner", strip: "owner", rows: [],
    };
    const html = renderToStaticMarkup(createElement(AgencyToday, {
      view, role: "owner", lang: "en", locale: "en-AU", studioSeat: false, tenantId: "t-1", builtAt: NOW,
    }));
    expect(times(html)).toEqual(["14:05 GMT+7"]);
  });

  it("an older API without the zone prints UTC, labelled, on the server (the browser's zone after hydration)", () => {
    const view: TodayView = { contract: "crm.today.v1", generated_at: AT, role: "owner", strip: "owner", rows: [] };
    const html = renderToStaticMarkup(createElement(AgencyToday, {
      view, role: "owner", lang: "en", locale: "en-AU", studioSeat: false, tenantId: "t-1", builtAt: NOW,
    }));
    expect(times(html)).toEqual(["07:05 UTC"]);
  });
});
