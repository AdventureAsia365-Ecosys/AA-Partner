// @vitest-environment jsdom
// AA-1293 / AA-1294: the kit command palette and keys in the Content studio shell, by keyboard. Opening it asks for
// nothing; a result of the previous words is never shown or opened; one failed search leaves the others; `[` and `?` are
// kit shortcuts. Invented names only. The palette's own rules are tested in AA-CIS-App.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const push = vi.fn();
let here = "/portal/brand";
vi.mock("next/navigation", () => ({
  usePathname: () => here,
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}));
vi.mock("@/app/(studio)/portal/_components/NotificationsBell", () => ({ default: () => null }));
vi.mock("@/components/assistant/AssistantAsk", () => ({ AssistantAsk: () => null }));
vi.mock("@/components/LocaleSwitch", () => ({ LocaleSwitch: () => null }));

import { usePortalShell } from "@/app/(studio)/portal/_components/PortalShellContext";
import { PortalShell } from "@/app/_kit/local/studio/PortalShell";
import { StudioLang } from "@/app/_kit/local/studio/StudioLang";
import { NAV_GROUPS, ROUTES } from "@/app/_kit/local/studio/portalNav";
import { STUDIO_MESSAGES } from "@/app/_kit/local/studio/studio.messages";

const Shell = PortalShell as unknown as React.FC<Record<string, unknown>>;
const Lang = StudioLang as unknown as React.FC<Record<string, unknown>>;
Element.prototype.scrollIntoView = () => {}; // not in jsdom
// A desktop: the sidebar's rail exists from 900 px.
window.matchMedia = ((query: string) => ({
  matches: query.includes("min-width"), media: query, onchange: null,
  addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const REVIEWS = "/api/tenant/v1/content-writing/reviews";
const POOL = "/api/tenant/v1/tours/pool?page_size=5&search=";
const version = (id: string, tour: string, name: string) =>
  ({ id, published_tour_id: `p-${tour}`, tour_id: tour, aa_name: name, country: "Lanternia", status: "approved" });
const piece = (id: string, name: string, tour: string) =>
  ({ piece_id: id, channel: "blog", content_text: null, angle: { name }, tour: { name: tour } });

let failing: string[] = [];
let asked: string[] = [];
function answer(url: string): unknown {
  if (url.startsWith(POOL)) {
    const q = decodeURIComponent(url.slice(POOL.length));
    return { data: [{ id: `hit-${q}`, aa_name: `${q} island loop`, country: "Lanternia", duration: "3 days" }] };
  }
  if (url === REVIEWS) return { data: [piece("c1", "Evenings by the Đà Lantern", "Harbour walk"), piece("c2", "Morning market", "Harbour walk")] };
  if (url.startsWith("/api/tenant/v1/tours/my-versions")) {
    return { data: [version("v1", "t1", "Đà Lantern walk"), version("v2", "t1", "Đà Lantern walk"), version("v3", "t2", "Quiet bay")], pagination: { pages: 1 } };
  }
  return {};
}

const roots: Root[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  push.mockClear();
  here = "/portal/brand";
  failing = [];
  asked = [];
  vi.stubGlobal("fetch", async (input: unknown) => {
    const url = String(input);
    asked.push(url);
    const status = failing.some((f) => url.startsWith(f)) ? 500 : 200;
    return new Response(JSON.stringify(status === 200 ? answer(url) : { detail: "error" }), { status });
  });
});
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const $ = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const rows = () => [...document.querySelectorAll('[data-testid="studio-palette-row"]')].map((el) => el.querySelector("span > span")!.textContent);
const groups = () => [...$("studio-palette")!.querySelectorAll('[role="group"]')].map((el) => el.getAttribute("aria-label"));
const searched = () => asked.filter((u) => u.startsWith(POOL) || u === REVIEWS);
const settle = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const press = (key: string, init: KeyboardEventInit = {}) =>
  act(async () => void (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })));

/** What the Marketplace's catalog reads. */
function Searched() {
  return createElement("output", { "data-testid": "searched" }, usePortalShell().globalSearch);
}

async function mount(lang: "en" | "vi" = "en") {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  roots.push(root);
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false } } });
  await act(async () => root.render(createElement(QueryClientProvider, { client },
    createElement(Lang, { lang, locale: lang === "vi" ? "vi-VN" : "en-AU" }, createElement(Shell, null, createElement(Searched))))));
  await settle(20);
}

async function open(): Promise<HTMLInputElement> {
  await press("k", { ctrlKey: true });
  await settle(20);
  return $("studio-palette-input") as HTMLInputElement;
}

const type = (value: string) => act(async () => {
  const input = $("studio-palette-input")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});

async function search(value: string) {
  await type(value);
  await settle(300);
}

describe("the pages", () => {
  it("lists every studio page of the sidebar on opening, and asks for nothing", async () => {
    await mount();
    const box = await open();
    expect(document.activeElement).toBe(box);
    await settle(600);
    const sidebar = NAV_GROUPS.flatMap((g) => g.items).map((i) => STUDIO_MESSAGES.en[i.label]);
    expect(rows()).toEqual(expect.arrayContaining(sidebar));
    for (const hidden of ["navCreate", "navWrite"] as const) expect(rows()).not.toContain(STUDIO_MESSAGES.en[hidden]);
    expect(searched()).toEqual([]);
  });

  it("finds a page by either name in Vietnamese, from the first letter, and one letter searches nothing", async () => {
    await mount("vi");
    await open();
    await type(STUDIO_MESSAGES.en.navMarketplace);
    expect(rows()).toEqual([STUDIO_MESSAGES.vi.navMarketplace]);
    await press("Enter");
    expect(push).toHaveBeenCalledWith(ROUTES.tours);
    expect($("studio-palette")).toBeNull();
    await open();
    await search("m");
    expect(rows()).toContain(STUDIO_MESSAGES.vi.navMarketplace);
    expect(searched()).toEqual([]);
  });
});

describe("the sources", () => {
  it("finds my tours once each, my content and the Marketplace's tours, without accents", async () => {
    await mount();
    await open();
    await search("da lantern");
    expect(groups()).toEqual(["My tours", "My content", "Tours"]);
    expect(rows()).toEqual(["Đà Lantern walk", "Evenings by the Đà Lantern", "da lantern island loop", "Search all tours for “da lantern”"]);
    await press("Enter");
    expect(push).toHaveBeenLastCalledWith("/portal/tours/mine?tour_id=t1");
    await open();
    await search("da lantern");
    await press("ArrowDown");
    await press("Enter");
    expect(push).toHaveBeenLastCalledWith("/portal/content?piece=c1");
  });

  it("never opens a result of the previous words with Enter during the debounce", async () => {
    await mount();
    await open();
    await search("quiet");
    expect(rows()[0]).toBe("Quiet bay");
    await type("quiet x");
    expect(rows()).toEqual([]);
    await press("Enter");
    expect(push).not.toHaveBeenCalled();
    expect($("studio-palette")).not.toBeNull();
  });

  it("opens the Marketplace searched for a tour, or for the words typed", async () => {
    await mount();
    await open();
    await search("amber");
    expect(rows()).toEqual(["amber island loop", "Search all tours for “amber”"]);
    await press("Enter");
    expect(push).toHaveBeenLastCalledWith(ROUTES.tours);
    expect($("searched")!.textContent).toBe("amber island loop");
    await open();
    await search("amber");
    await press("ArrowDown");
    await press("Enter");
    expect($("searched")!.textContent).toBe("amber");
  });

  it("keeps the other rows when one search fails, and Search all tours when the tour search does", async () => {
    failing = [REVIEWS, POOL];
    await mount();
    await open();
    await search("quiet");
    expect(rows()).toEqual(["Quiet bay", "Search all tours for “quiet”"]);
    expect($("studio-palette-refusal")!.textContent).toContain("My content");
    expect($("studio-palette-notice")!.textContent).toBe(STUDIO_MESSAGES.en.paletteToursFailed);
  });
});

describe("the keys", () => {
  it("`?` lists the sidebar key and Ctrl K", async () => {
    await mount();
    await press("?");
    expect($("kit-shortcuts")!.textContent).toContain("Collapse or expand the sidebar");
  });

  it("no file of the studio shell compares a shortcut's key itself", () => {
    const dir = path.resolve(__dirname, "../../app/_kit/local/studio");
    const files = readdirSync(dir).filter((f) => /\.tsx?$/.test(f));
    expect(files).toContain("PortalShell.tsx");
    expect(files.filter((f) => /\.key(\.toLowerCase\(\))? *[!=]== *["'][[k?]["']/i.test(readFileSync(path.join(dir, f), "utf8")))).toEqual([]);
  });
});
