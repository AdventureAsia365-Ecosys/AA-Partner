// AA-1477 (booking.b2b.v1 1.26) — a tariff row without an end date reads "no end date" on the CRM AA prices page and
// in the studio CSV, whether AA sends null (1.26) or the 9999-12-31 of an older AA; never "9999". The tours AA could
// not price right now are said in one note. Invented tours only.
import { describe, expect, it } from "vitest";
import { isOpenEnded, tariffNotes, validToText } from "@/lib/aaTariff";
import { MESSAGES } from "@/lib/i18n";
import { pricesCsv } from "@/lib/studio/aaPrices";
import { tariffItem } from "./aaTariffFixture";

describe("AA-1477 no end date", () => {
  it("reads null and 9999-12-31 as no end date and keeps a real end", () => {
    expect(isOpenEnded(null)).toBe(true);
    expect(isOpenEnded("9999-12-31")).toBe(true);
    expect(isOpenEnded("2031-03-31")).toBe(false);
    expect(validToText(null, "en")).toBe("no end date");
    expect(validToText("9999-12-31", "vi")).toBe(MESSAGES.vi["tariff.noEndDate"]);
    expect(validToText("2031-03-31", "en", (d) => `on ${d}`)).toBe("on 2031-03-31");
  });

  it("never writes 9999 in the studio CSV", () => {
    const rows = [tariffItem({ valid_to: null }), tariffItem({ valid_to: "9999-12-31" }), tariffItem()];
    const csv = pricesCsv(rows, "USD", "en");
    expect(csv).not.toContain("9999");
    expect(csv.split("no end date")).toHaveLength(3);
    expect(csv).toContain("2031-03-31");
  });

  it("says once how many tours AA left out, and nothing when none", () => {
    expect(tariffNotes({ skipped: 2 }, "en")).toContain(
      MESSAGES.en["tariff.note.skipped"].replace("{n}", "2"),
    );
    expect(tariffNotes({ skipped: 1 }, "en")).toContain(MESSAGES.en["tariff.note.skipped.one"]);
    expect(tariffNotes({ skipped: 0 }, "en")).toEqual(tariffNotes({}, "en"));
    expect(tariffNotes({ skipped: null }, "en")).toEqual(tariffNotes({}, "en"));
  });
});
