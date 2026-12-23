// AA-1466 (booking.b2b.v1 1.26): AA no longer offers the price option the agency picked for an AA line (before a
// hold). The line says so in both languages, lists the prices AA offers now by their short code (AA's default marked,
// the agency's "from" price when readable), and the bell names it. Never a supplier: the CRM only has opaque refs.
import { describe, expect, it } from "vitest";
import { repickLabel } from "@/components/ledger/AaRepickNote";
import { aaResultKey } from "@/lib/aa";
import { MESSAGES, t, type MessageKey } from "@/lib/i18n";

const DEFAULT = "opt_1a2b3c4d5e6f7a8b9c0d";
const tr = (key: string) => t("en", key as MessageKey);

describe("AA-1466 price option withdrawn", () => {
  it("words the new result codes, never as a raw code", () => {
    expect(aaResultKey("price_option_withdrawn")).toBe("aa.result.price_option_withdrawn");
    expect(aaResultKey("not_operable")).toBe("aa.result.not_operable");
    expect(tr("aa.result.price_option_withdrawn")).toContain("Pick another price");
  });

  it("has every new key in both languages", () => {
    const keys = [
      "aa.result.price_option_withdrawn",
      "aa.result.not_operable",
      "aa.repick.title",
      "aa.repick.none",
      "aa.repick.how",
      "bell.event.aa_price_option_withdrawn",
    ] as const;
    for (const key of keys) {
      expect(t("en", key)).not.toBe(key);
      expect(t("vi", key)).not.toBe(key);
      expect(t("vi", key)).not.toBe(t("en", key));
    }
    expect(Object.keys(MESSAGES).length).toBeGreaterThan(0);
  });

  it("lists an option by its short code, the default marked, with the agency's own from price", () => {
    const label = repickLabel({ price_option_ref: DEFAULT, default: true }, { amount: "1097.57", currency: "USD" }, tr);
    expect(label).toBe("Price option 1A2B3C · AA's default · from 1097.57 USD per person");
    expect(repickLabel({ price_option_ref: DEFAULT, default: false }, undefined, tr)).toBe("Price option 1A2B3C");
  });
});
