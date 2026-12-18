// S310 kit adoption in the CRM web and the Content studio: AA-1237 (FilterTabs folded into the kit link tabs),
// AA-1242 (the kit DateField for every calendar day, the kit CountrySelect for the visa template country), AA-1248 (money
// through the kit rule only) and AA-1230 (the app-local shell's accessible names start with their visible text). The
// lint rules 15 and 16 refuse new hand-made money and native date inputs; these tests pin what the lint cannot see.
import { PRODUCT_BRAND, PRODUCT_LINE } from "@/lib/product";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { STUDIO_MESSAGES } from "@/app/_kit/local/studio/studio.messages";
import { MESSAGES } from "@/lib/i18n";
import { moneyLang } from "@/lib/money";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
const { TravelSettingsView } = await import("@/components/travelOps/TravelSettingsView");

const WEB = path.resolve(__dirname, "..");

/** Every .ts / .tsx file of the app's own code (the vendored kit core excluded). */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (full.includes(`${path.sep}_kit${path.sep}core`)) return [];
    if (statSync(full).isDirectory()) return sources(full);
    return /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

const APP_CODE = ["app", "components", "lib"].flatMap((d) => sources(path.join(WEB, d)));

function hits(re: RegExp): string[] {
  return APP_CODE.filter((f) => re.test(readFileSync(f, "utf8"))).map((f) => path.relative(WEB, f));
}

describe("kit adoption (S310)", () => {
  it("has no FilterTabs, native date input or hand-made currency format left in app code", () => {
    expect(hits(/components\/FilterTabs|<FilterTabs\b/)).toEqual([]);
    expect(hits(/type="date"/)).toEqual([]);
    expect(hits(/style:\s*["']currency["']/)).toEqual([]);
  });

  it("reads a CRM page's money in its locale's grouping", () => {
    expect(moneyLang("vi-VN")).toBe("vi");
    expect(moneyLang("en-AU")).toBe("en");
    expect(moneyLang(undefined)).toBe("en");
  });

  it("asks the owner for the visa template country with the kit country picker, not a typed code", () => {
    const html = renderToString(createElement(TravelSettingsView, { months: 6, templates: [], isOwner: true, lang: "en" }));
    expect(html).toContain('data-testid="visa-template-country"');
    expect(html).toMatch(/<select[^>]*data-testid="visa-template-country"/);
    expect(html).not.toContain('maxLength="2"');
  });
});

describe("label in name (AA-1230)", () => {
  it("the studio brand link and the account button names start with their visible text", () => {
    for (const lang of ["en", "vi"] as const) {
      const m = STUDIO_MESSAGES[lang];
      // AA-1437: the brand block shows the one product name (lib/product.ts) in both languages.
      expect(m.brandHomeAria.startsWith(`${PRODUCT_BRAND} ${PRODUCT_LINE}`)).toBe(true);
      expect(m.accountMenuFor("Lantern Bay Travel").startsWith("Lantern Bay Travel")).toBe(true);
    }
  });

  it("the bell's name starts with the badge's count", () => {
    expect(MESSAGES.en["bell.unseen"].startsWith("{n} ")).toBe(true);
    expect(MESSAGES.vi["bell.unseen"].startsWith("{n} ")).toBe(true);
  });
});
