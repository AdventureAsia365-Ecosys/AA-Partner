// @vitest-environment jsdom
// AA-1243: the builder drawer's tour field is the kit TourPicker. A tour is picked by mouse or keyboard in EN and VI,
// carries the "Agency price" badge and the simulated mark, shows no price, and goes away when its name is changed.
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StudioLang } from "@/app/_kit/local/studio/StudioLang";
import type { BuilderView } from "@/lib/builder";
import type { Lang } from "@/lib/i18n";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
const bffSend = vi.fn();
vi.mock("@/lib/bffClient", () => ({ bffSend: (...args: unknown[]) => bffSend(...args) }));
const { BuilderAaDrawer } = await import("@/components/proposals/BuilderAaDrawer");

const TOURS = [
  { source_id: "T-1", title: "Lantern Valley", country_code: "VN", duration_days: 5, aa_priced: true, net_amount: "812.34" },
  { source_id: "T-2", title: "Lantern Coast", country_code: "VN", duration_days: 3, aa_priced: false },
];
const VIEW = { proposal_id: "p1", trip_id: "t1", currency: "USD", days: [] } as unknown as BuilderView;
const product = (id: string) => ({
  source_id: id, components: [{ component_id: `tp:${id}`, kind: "trip_plan", day_no: null }], departures: [], from_price: null, simulated_label: null,
});

type Answer = { ok: true; data: unknown } | { ok: false; status: number; detail: string };
const ok = (data: unknown): Answer => ({ ok: true, data });
let search: () => Answer;
let products: (id: string) => Answer | Promise<Answer>;
let root: Root;
let box: HTMLElement;

beforeEach(() => {
  vi.useFakeTimers();
  Element.prototype.scrollIntoView = () => {};
  search = () => ok({ tours: TOURS });
  products = (id) => ok(product(id));
  bffSend.mockImplementation(async (_method: string, path: string) => {
    if (path.startsWith("aa/catalog")) return search();
    if (path.startsWith("aa/simulated-labels")) return ok({ labels: { "T-2": "simulated - rehearsal" } });
    if (path.startsWith("aa/products/")) return products(path.slice("aa/products/".length, path.indexOf("?")));
    return { ok: false, status: 409, detail: "aa_quote_refused" };
  });
  box = document.body.appendChild(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
  bffSend.mockReset();
  vi.useRealTimers();
});

const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(1000); });
const all = (id: string) => [...box.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const input = () => all("builder-aa-search")[0] as HTMLInputElement;
const addButton = () => [...box.querySelectorAll("button")].find((b) => b.textContent === "Add AA item")!;

async function open(lang: Lang) {
  root = createRoot(box);
  const drawer = createElement(BuilderAaDrawer, {
    view: VIEW, blockId: "b1", blockType: "lodging", canMoney: true, suppliers: [], lang, locale: "en-AU", write: async () => true, onClose: () => {},
  });
  await act(async () => root.render(createElement(StudioLang, { lang, locale: "en-AU" } as ComponentProps<typeof StudioLang>, drawer)));
}
async function type(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), text);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function press(key: string) {
  await act(async () => { input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
}
const click = (el: Element) =>
  act(async () => { el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 })); });

describe("the builder's AA tour field", () => {
  it.each([["en", "Agency price", "5 days"], ["vi", "Có giá đại lý", "5 ngày"]] as const)("%s: picks by mouse", async (lang, badge, length) => {
    await open(lang);
    await type("lantern");
    await settle();
    const [first, second] = all("builder-aa-tour-option");
    for (const words of ["Lantern Valley", "VN", length, badge]) expect(first.textContent).toContain(words);
    expect(first.textContent).not.toContain("812");
    expect(second.textContent).toContain("Lantern Coast · simulated - rehearsal");
    await click(first);
    await settle();
    expect(input().value).toBe("Lantern Valley");
    expect(all("builder-aa-component")).toHaveLength(1);
  });

  it("picks by keyboard, and a changed name takes the tour away", async () => {
    await open("en");
    await press("ArrowDown");
    await settle();
    await press("ArrowDown");
    await press("Enter");
    await settle();
    expect(input().value).toBe("Lantern Coast");
    expect(all("builder-aa-component")).toHaveLength(1);
    expect(addButton().disabled).toBe(false);
    await type("Lantern C");
    expect(all("builder-aa-component")).toHaveLength(0);
    expect(addButton().disabled).toBe(true);
  });

  it("drops the answer about a tour that is no longer picked", async () => {
    let late: (a: Answer) => void = () => {};
    products = () => new Promise((resolve) => { late = resolve; });
    await open("en");
    await type("lantern");
    await settle();
    await click(all("builder-aa-tour-option")[0]);
    await type("Lantern V");
    await act(async () => late(ok(product("T-1"))));
    expect(all("builder-aa-component")).toHaveLength(0);
  });

  it("words a refused search and clears it once a search answers", async () => {
    search = () => ({ ok: false, status: 503, detail: "booking_unavailable" });
    await open("en");
    await type("lantern");
    await settle();
    expect(all("builder-drawer-error")).toHaveLength(1);
    search = () => ok({ tours: TOURS });
    await type("lantern v");
    await settle();
    expect(all("builder-drawer-error")).toHaveLength(0);
    expect(all("builder-aa-tour-option")).toHaveLength(2);
  });
});
