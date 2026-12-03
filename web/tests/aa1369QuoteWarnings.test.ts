// AA-1369: the builder says "Possible double dinner" when an AA item's live quote carries the warning
// (booking.b2b.v1 1.16 QuoteLine.warnings), on adding it and on Refresh AA prices; a code the page does not know is
// left out. Shown at quote time only.
import { describe, expect, it } from "vitest";
import { aaWarningMessage, aaWarningText, refreshMessage } from "@/lib/builder";
import { MESSAGES } from "@/lib/i18n";

const en = (key: string) => MESSAGES.en[key as keyof typeof MESSAGES.en];
const vi = (key: string) => MESSAGES.vi[key as keyof typeof MESSAGES.vi];
const WARN = { code: "double_dinner", date: "2027-03-01", meal_plan: "HB" };

describe("AA quote warnings in the builder", () => {
  it("words a double dinner with its nights, in English and Vietnamese", () => {
    const day = (iso: string) => `day ${iso.slice(8)}`;
    const text = aaWarningText([WARN, { ...WARN, date: "2027-03-02", meal_plan: "FB" }], en, day);
    expect(text).toBe(
      "Possible double dinner (day 01 HB, day 02 FB): the hotel night includes dinner and AA also prices a dinner that day. The price is as quoted; AA checks it with its supplier.",
    );
    expect(aaWarningText([WARN], vi)).toContain("Có thể trùng bữa tối (2027-03-01 HB)");
  });

  it("says nothing without a known warning", () => {
    expect(aaWarningText(undefined, en)).toBeNull();
    expect(aaWarningText([], en)).toBeNull();
    expect(aaWarningText([{ ...WARN, code: "later_kind" }], en)).toBeNull();
  });

  it("turns an add answer's aa_warnings into the status line, nothing otherwise", () => {
    expect(aaWarningMessage({ aa_warnings: [WARN] }, en)?.tone).toBe("warning");
    expect(aaWarningMessage({ aa_warnings: [] }, en)).toBeNull();
    expect(aaWarningMessage({ proposal_id: "p" }, en)).toBeNull();
    expect(aaWarningMessage(null, en)).toBeNull();
  });

  it("adds the warning to the Refresh AA prices message as a warning tone", () => {
    const r = refreshMessage({ quoted: 2, failed: [], skipped: 0, warnings: [{ option_id: "o1", ...WARN }] }, en);
    expect(r.tone).toBe("warning");
    expect(r.text.startsWith("2 AA prices checked. Possible double dinner (2027-03-01 HB)")).toBe(true);
    const failed = refreshMessage({ quoted: 1, failed: [{ option_id: "b", code: "day_has_no_date" }], skipped: 0, warnings: [WARN] }, en);
    expect(failed.tone).toBe("danger");
  });
});
