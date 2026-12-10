// AA-1219 — no CRM or studio page keeps a currency list of its own: the kit lint (app/_kit/core/check-currency-literals.mjs)
// reports 0 here, and the CRM's enabled-currency reader is the kit rule (USD first, always enabled).
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { enabledCurrencies } from "@/lib/currencies";
import { formatMoney } from "@/app/_kit/core/format";
import { moneyBody } from "@/lib/ledger";
import { moneyLang } from "@/lib/money";

const WEB = fileURLToPath(new URL("..", import.meta.url));

describe("AA-1219 enabled currencies", () => {
  it("the web app holds no literal currency list (the kit core and tests excepted)", () => {
    const out = execFileSync(process.execPath, ["app/_kit/core/check-currency-literals.mjs", "app", "lib", "components"], {
      cwd: WEB, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    });
    expect(out).toMatch(/0 literal currency lists/);
  });

  it("reads the enabled list with the kit rule", () => {
    expect(enabledCurrencies(["vnd", "USD", "VND"])).toEqual(["USD", "VND"]);
    expect(enabledCurrencies(null)).toEqual(["USD"]);
  });

  it("formats with the currency's own minor units (kit), not a hand list", () => {
    expect(formatMoney("2540000.00", "VND", moneyLang("en-AU"))).toBe("2,540,000 VND");
    expect(formatMoney("12.5", "USD", moneyLang("en-AU"))).toBe("12.50 USD");
    expect(formatMoney("1000", "JPY", moneyLang("en-AU"))).toBe("1,000 JPY");
  });

  it("a line's sell price takes its own (enabled) currency; cost and commission keep the supplier currency", () => {
    expect(moneyBody({ cost: "90", sell: "120" }, "VND", "USD")).toEqual({
      cost: { amount: "90", currency: "VND" },
      sell: { amount: "120", currency: "USD" },
    });
    expect(moneyBody({ sell: "5" }, "USD")).toEqual({ sell: { amount: "5", currency: "USD" } });
    expect(moneyBody({ sell: "5" }, "USD", "")).toBeNull();
  });
});
