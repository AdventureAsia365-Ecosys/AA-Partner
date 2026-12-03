// @vitest-environment jsdom
// AA-1369 (booking.b2b.v1 1.16): the AA prices page says what each tour's price includes. The helper words the counts
// in the member's language ("4 nights BB, 2 dinners" / "4 đêm BB, 2 bữa tối"), a row without the block (an older AA)
// shows nothing new, and "What's included" opens a kit Drawer with the boards, the meals and AA's included and not
// included lists. Invented tours only.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AaTariffTable } from "@/components/aaTariff/AaTariffView";
import { hasIncludes, includesText, type TariffIncludes } from "@/lib/aaTariff";
import { tariffItem } from "./aaTariffFixture";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia ??= ((query: string) => ({
  matches: false, media: query, onchange: null,
  addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));

const BLOCK: TariffIncludes = {
  source: "components",
  summary: "4 nights BB, 1 night HB, 2 dinners",
  hotel_nights: [
    { meal_plan: "BB", nights: 4 },
    { meal_plan: "HB", nights: 1 },
  ],
  meal_services: { breakfast: 0, lunch: 1, dinner: 2, other: 0 },
  inclusions: ["Accommodation in twin share", "Daily breakfast, 1 lunch and 2 dinners"],
  exclusions: ["International flights"],
};

const roots: Root[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
});

function mount(items: ReturnType<typeof tariffItem>[]) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(createElement(AaTariffTable, { items, lang: "en", locale: "en-GB" })));
  return host;
}

describe("includesText", () => {
  it("words the counts in English and Vietnamese, one and many", () => {
    expect(includesText(BLOCK, "en")).toBe("4 nights BB, 1 night HB, 1 lunch, 2 dinners");
    expect(includesText(BLOCK, "vi")).toBe("4 đêm BB, 1 đêm HB, 1 bữa trưa, 2 bữa tối");
  });

  it("is null without nights and meals, or without the block", () => {
    const whole: TariffIncludes = { ...BLOCK, source: "none", summary: null, hotel_nights: [], meal_services: {} };
    expect(includesText(whole, "en")).toBeNull();
    expect(includesText(null, "en")).toBeNull();
    expect(includesText(undefined, "en")).toBeNull();
    expect(hasIncludes(whole)).toBe(true); // the CIS lines still open the detail
    expect(hasIncludes({ ...whole, inclusions: [], exclusions: [] })).toBe(false);
  });
});

describe("AA prices table", () => {
  it("shows the summary under the tour and opens the detail", () => {
    const host = mount([tariffItem({ includes: BLOCK })]);
    expect(host.querySelector('[data-testid="tariff-includes"]')?.textContent).toBe(
      "Includes: 4 nights BB, 1 night HB, 1 lunch, 2 dinners",
    );
    const open = host.querySelector<HTMLButtonElement>('[data-testid="tariff-includes-open"]');
    expect(open?.textContent).toBe("What's included");
    act(() => open?.click());
    const drawer = document.querySelector('[data-testid="tariff-includes-drawer"]');
    expect(drawer?.textContent).toContain("What the price includes");
    const priced = document.querySelector('[data-testid="tariff-includes-priced"]')?.textContent ?? "";
    expect(priced).toContain("4 nights BB · Bed and breakfast");
    expect(priced).toContain("1 night HB · Half board (breakfast and dinner)");
    expect(priced).toContain("1 lunch, 2 dinners");
    expect(document.querySelector('[data-testid="tariff-includes-cis"]')?.textContent).toContain("Accommodation in twin share");
    expect(document.querySelector('[data-testid="tariff-excludes-cis"]')?.textContent).toContain("International flights");
  });

  it("says a tour priced as a whole has only AA's lists", () => {
    const whole: TariffIncludes = { ...BLOCK, source: "none", summary: null, hotel_nights: [], meal_services: {}, exclusions: [] };
    const host = mount([tariffItem({ includes: whole })]);
    expect(host.querySelector('[data-testid="tariff-includes"]')).toBeNull();
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="tariff-includes-open"]')?.click());
    expect(document.querySelector('[data-testid="tariff-includes-drawer"]')?.textContent).toContain(
      "AA prices this tour as a whole; see its included list.",
    );
    expect(document.querySelector('[data-testid="tariff-excludes-cis"]')).toBeNull();
  });

  it("shows nothing new for a row from an older AA", () => {
    const host = mount([tariffItem(), tariffItem({ includes: null, pax_min: 5, pax_max: null })]);
    expect(host.querySelector('[data-testid="tariff-includes"]')).toBeNull();
    expect(host.querySelector('[data-testid="tariff-includes-open"]')).toBeNull();
  });
});
