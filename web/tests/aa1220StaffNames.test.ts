// AA-1220 — the staff console names a trip for a person (AA tour or destinations, and the start), never by an id; the
// studio shows no internal score; message files carry no internal label (the kit copy check covers the patterns).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MESSAGES } from "@/lib/i18n";
import { departureHref, shortRef, tripName } from "@/lib/staffConsole";
import { tourNames } from "@/lib/studio/tourNames";

const day = (iso: string) => `D(${iso})`;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

describe("tripName", () => {
  it("uses the AA tour and the start date", () => {
    expect(tripName({ tour: "Tropical Jewels", start: "2026-11-20" }, day)).toBe("Tropical Jewels · D(2026-11-20)");
  });
  it("falls back to the destinations, then the month", () => {
    expect(tripName({ destinations: ["Vietnam", "Laos"], start: null, month: "2027-03" }, day)).toBe("Vietnam, Laos · 2027-03");
    expect(tripName({ tour: "  ", destinations: ["Vietnam"] }, day)).toBe("Vietnam");
  });
  it("is empty when nothing names the trip (the page shows its own word)", () => {
    expect(tripName({}, day)).toBe("");
  });
  it("never returns an id", () => {
    expect(tripName({ tour: "Tour", start: "2026-01-02" }, day)).not.toMatch(UUID);
  });
});

describe("shortRef", () => {
  it("is the first 8 characters, or empty", () => {
    expect(shortRef("824ac043-95cd-4b98-9e6a-9ba539a26202")).toBe("824ac043");
    expect(shortRef(null)).toBe("");
  });
});

describe("staff console titles", () => {
  it("no message names a trip by its reference", () => {
    for (const lang of ["en", "vi"] as const) {
      const msgs = MESSAGES[lang] as Record<string, string>;
      expect(Object.keys(msgs).filter((k) => /\{ref\}/.test(msgs[k]) && k.startsWith("staff."))).toEqual([]);
      expect(msgs["staff.trip.unnamed"]).toBeTruthy();
    }
  });
  it("the release, board and support pages do not cut an id into a title", () => {
    const files = [
      "app/staff/(console)/ops/[tenantId]/[tripId]/page.tsx",
      "app/staff/(console)/support/[tenantId]/trips/[tripId]/page.tsx",
      "components/staff/AgencyTrips.tsx",
      "components/staff/OpsBoard.tsx",
    ];
    for (const f of files) {
      const src = readFileSync(join(process.cwd(), f), "utf8");
      expect(src, f).not.toMatch(/trip_id\.slice\(0, 8\)/);
      expect(src, f).not.toMatch(/departure_ids\.join\(", "\) \|\| "—"\}<\/span>/);
    }
  });
});

describe("staff console sources (AA-1340)", () => {
  const files = ["app/staff", "components/staff"].flatMap((dir) =>
    (readdirSync(join(process.cwd(), dir), { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f)).map((f) => `${dir}/${f}`),
  );
  it.each(files)("%s cuts no id into a name and prints no fixed UTC time", (f) => {
    const src = readFileSync(join(process.cwd(), f), "utf8");
    expect(src).not.toMatch(/_?id\.slice\(0, ?8\)|Id\.slice\(0, ?8\)/);
    expect(src).not.toMatch(/formatInstant\([^;]*"UTC"/);
  });
  it("prints no moment as a bare UTC calendar day", () => {
    for (const f of files) {
      const src = readFileSync(join(process.cwd(), f), "utf8");
      expect(src, f).not.toMatch(/\bday\([\w.]*(last_activity_at|refreshed_at|withdrawn_at|started_at|ended_at|expires_at)\)/);
    }
  });
  it("a sentence in a badge may wrap (it was 44 and 162 px too wide on a phone)", () => {
    const wraps = { "components/ledger/AaItemForm.tsx": 1, "components/ledger/LinesPanel.tsx": 1, "components/proposals/BuilderPage.tsx": 3 };
    for (const [f, n] of Object.entries(wraps)) {
      const src = readFileSync(join(process.cwd(), f), "utf8");
      const badges = src.match(/<Badge [^>]*>\{tr\((?:"aa\.belowFrom"|checkKey\(c\))\)\}/g) ?? [];
      expect(badges, f).toHaveLength(n);
      for (const b of badges) expect(b, f).toContain('whiteSpace: "normal"');
    }
  });
  it("finds the files", () => expect(files.length).toBeGreaterThan(10));
});

describe("studio writer", () => {
  it("shows no subject score badge", () => {
    const src = readFileSync(join(process.cwd(), "app/(studio)/portal/_components/AngleGateWizard.tsx"), "utf8");
    expect(src).not.toMatch(/t\("score"/);
    const msgs = readFileSync(join(process.cwd(), "app/(studio)/portal/_components/writer.messages.ts"), "utf8");
    expect(msgs).not.toMatch(/`Score \$\{n\}`/);
  });
});

describe("departureHref", () => {
  it("opens one departure on the Booking admin board", () => {
    expect(departureHref("https://bk.example.test/departures", "824ac043-95cd-4b98-9e6a-9ba539a26202")).toBe(
      "https://bk.example.test/departures?departure=824ac043-95cd-4b98-9e6a-9ba539a26202",
    );
  });
  it("is null without an admin or an id", () => {
    expect(departureHref(null, "x")).toBeNull();
    expect(departureHref("https://bk.example.test/departures", null)).toBeNull();
  });
});

describe("tourNames (studio reallocation card)", () => {
  it("names the tours from the plan's scored trips and counts the rest", () => {
    const scores = [{ trip_id: "a", name: "River loop 5 days" }, { trip_id: "b", name: " Hill tribes " }];
    expect(tourNames(["a", "b", "zz-gone"], scores)).toEqual({ names: ["River loop 5 days", "Hill tribes"], unnamed: 1 });
    expect(tourNames([], scores)).toEqual({ names: [], unnamed: 0 });
  });
});
