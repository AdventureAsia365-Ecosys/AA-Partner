// @vitest-environment jsdom
// AA-963 / AA-1293 / AA-1294: the kit command palette and keys in the CRM shell, by keyboard. A result of the previous
// term is never shown or opened; "New trip" opens the drawer from any page, and only for a member with the Pipeline tab;
// with search off for the agency the palette has pages and actions and sends nothing; `[` is a kit shortcut. Invented
// names only. The palette's own rules are tested in AA-CIS-App.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MESSAGES } from "@/lib/i18n";
import type { SearchConfig, SearchResult } from "@/lib/search";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const push = vi.fn();
let here = "/settings";
vi.mock("next/navigation", () => ({
  usePathname: () => here,
  useRouter: () => ({ push, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}));
vi.mock("@/components/BellMenu", () => ({ BellMenu: () => null }));
vi.mock("@/components/LocaleSwitch", () => ({ LocaleSwitch: () => null }));
const answers = new Map<string, unknown>();
const sent: string[] = [];
vi.mock("@/lib/bffClient", () => ({
  bffSend: async (_method: string, url: string, body?: { q?: string }) => {
    if (url !== "search") return { ok: false, status: 500, detail: "error" };
    sent.push(body!.q!);
    return answers.get(body!.q!) ?? { ok: false, status: 500, detail: "error" };
  },
}));
const pieces = vi.fn();
vi.mock("@/lib/searchContent", () => ({ loadContentPieces: () => pieces() }));

import { CrmShell, type ShellProps } from "@/app/_kit/local/CrmShell";
import { StudioLang } from "@/app/_kit/local/studio/StudioLang";

const Shell = CrmShell as unknown as React.FC<Omit<ShellProps, "children">>;
const Lang = StudioLang as unknown as React.FC<Record<string, unknown>>;
// A desktop: the sidebar's rail exists from 900 px.
window.matchMedia = ((query: string) => ({
  matches: query.includes("min-width"), media: query, onchange: null,
  addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const TENANT = "00000000-0000-4000-8000-0000000009a1";
const TRIP_A = "00000000-0000-4000-8000-0000000009b1";
const TRIP_B = "00000000-0000-4000-8000-0000000009b2";
const ON: SearchConfig = { enabled: true, kinds: ["trip", "client"], query_max_chars: 120, min_text_chars: 2, results_per_kind: 5 };

const found = (id: string, label: string, more: Partial<SearchResult> = {}) => ({
  ok: true,
  data: { mode: "text", kinds: ["trip", "client"], groups: id ? [{ kind: "trip", items: [{ id, label, meta: {} }] }] : [], notice: null, ...more },
});

const roots: Root[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  push.mockClear();
  here = "/settings";
  pieces.mockReset();
  answers.clear();
  sent.length = 0;
});
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
});

const $ = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const texts = (id: string) => [...document.querySelectorAll(`[data-testid="${id}"]`)].map((el) => el.textContent ?? "");
const settle = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const press = (key: string, init: KeyboardEventInit = {}) =>
  act(async () => void (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })));

async function mount({ on = true, content = false, lang = "en", tabs = null }: {
  on?: boolean; content?: boolean; lang?: "en" | "vi"; tabs?: string[] | null;
} = {}) {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  roots.push(root);
  const shell = {
    dict: MESSAGES[lang], role: "agent", tabs, agencyName: "Lantern Bay Travel", agencyCount: 1, contentStudioHref: null,
    apps: [], locale: lang === "vi" ? "vi-VN" : "en-AU", syntheticBadge: false,
    search: on ? { config: ON, contentEnabled: content, tenantId: TENANT, lang } : null,
  } as Omit<ShellProps, "children">;
  const render = () => act(async () => root.render(createElement(Lang, { lang, locale: lang === "vi" ? "vi-VN" : "en-AU" }, createElement(Shell, shell))));
  await render();
  return render;
}

async function open(): Promise<HTMLInputElement> {
  await press("k", { ctrlKey: true });
  await settle(20);
  return $("crm-search-input") as HTMLInputElement;
}

const type = (value: string) => act(async () => {
  const input = $("crm-search-input")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});

describe("the records", () => {
  it("never opens a result of the previous term with Enter during the debounce", async () => {
    answers.set("Lantern Hill", found(TRIP_A, "Lantern Hill weekend"));
    answers.set("Lantern Hill x", found(TRIP_B, "Lantern Hill x tour"));
    await mount();
    const box = await open();
    expect(document.activeElement).toBe(box);
    await type("Lantern Hill");
    await settle(300);
    expect(texts("crm-search-row-trip")).toEqual(["Lantern Hill weekend"]);

    await type("Lantern Hill x"); // typed on: the debounce has not sent it yet
    expect(texts("crm-search-row-trip")).toEqual([]);
    await press("Enter");
    expect(push).not.toHaveBeenCalled();

    await settle(300);
    expect(sent).toEqual(["Lantern Hill", "Lantern Hill x"]);
    await press("Enter");
    expect(push).toHaveBeenCalledWith(`/pipeline/${TRIP_B}`);
    expect($("crm-search-palette")).toBeNull();
  });

  it("says when clients were left out, why a term is refused, and how clients are found", async () => {
    answers.set("100% Lantern", found(TRIP_A, "100% Lantern loop", { notice: "partial_search_refused" }));
    answers.set("mira@", { ok: false, status: 422, detail: "partial_contact_search" });
    answers.set("Mir", found("", ""));
    await mount();
    await open();
    await type("100% Lantern");
    await settle(300);
    expect(texts("crm-search-notice")).toEqual([MESSAGES.en["search.notice.partial_search_refused"]]);
    expect(texts("crm-search-row-trip")).toEqual(["100% Lantern loop"]);
    await type("mira@");
    await settle(300);
    expect(texts("crm-search-refusal")).toEqual([MESSAGES.en["search.refusal.partial_contact_search"]]);
    await type("Mir");
    await settle(300);
    expect(texts("crm-search-notice")).toEqual([MESSAGES.en["search.hint"]]);
  });

  it("keeps the Content pieces when the record search fails, and no error while the session renews", async () => {
    pieces.mockResolvedValue([{ pieceId: "p1", title: "Lantern evenings", tour: null }]);
    answers.set("evenings", { ok: false, status: 401, detail: "session_expired", redirecting: true });
    await mount({ content: true });
    await open();
    await type("Lantern");
    await settle(300);
    expect(texts("crm-search-refusal")).toEqual([MESSAGES.en["search.error"]]);
    expect(texts("crm-search-row-content")).toEqual(["Lantern evenings"]);
    await type("evenings");
    await settle(300);
    expect(texts("crm-search-refusal")).toEqual([]);
  });

  it("drops a record of a tab the member does not see, and its page", async () => {
    answers.set("Pipeline", found(TRIP_A, "Pipeline walk"));
    await mount({ tabs: ["home", "clients", "settings", "help"] });
    await open();
    await type("Pipeline");
    await settle(300);
    expect(sent).toEqual(["Pipeline"]);
    expect(texts("crm-search-row-trip")).toEqual([]);
    expect(texts("crm-search-row-page")).toEqual([]);
  });
});

describe("pages and actions", () => {
  it("opens the New trip drawer from another page", async () => {
    await mount();
    await open();
    await type("new trip");
    expect(texts("crm-search-row-action")).toEqual(["New trip"]);
    await press("Enter");
    vi.useRealTimers(); // the drawer is a module loaded on demand
    await vi.waitFor(async () => {
      await act(async () => {});
      expect($("new-trip-drawer")).not.toBeNull();
    }, { timeout: 15_000 });
    expect($("crm-search-palette")).toBeNull();
    await press("Escape");
    expect($("new-trip-drawer")).toBeNull();
  }, 20_000);

  it("closes the untouched New trip drawer when the page changes, and does not bring it back", async () => {
    const render = await mount();
    await open();
    await type("new trip");
    await press("Enter");
    vi.useRealTimers();
    await vi.waitFor(async () => {
      await act(async () => {});
      expect($("new-trip-drawer")).not.toBeNull();
    }, { timeout: 15_000 });
    here = "/clients"; // browser Back
    await render();
    expect($("new-trip-drawer")).toBeNull();
    here = "/settings";
    await render();
    expect($("new-trip-drawer")).toBeNull();
  }, 20_000);

  it("offers no New trip to a member without the Pipeline tab", async () => {
    await mount({ tabs: ["home", "clients", "settings", "help"] });
    await open();
    expect(texts("crm-search-row-action")).toEqual(["Keyboard shortcuts?"]);
    expect(texts("crm-search-row-page")).toEqual(["Home", "Clients", "Settings", "Help & what's new"]);
  });

  it("finds a page by either name in Vietnamese", async () => {
    await mount({ lang: "vi" });
    await open();
    for (const words of ["Travelling now", "dang di"]) {
      await type(words);
      expect(texts("crm-search-row-page")).toEqual(["Đang đi"]);
    }
    await press("Enter");
    expect(push).toHaveBeenCalledWith("/travelling");
  });

  it("with search off: pages and actions, the box says so, nothing is sent", async () => {
    await mount({ on: false });
    expect($("crm-search-open")!.textContent).toContain(MESSAGES.en["search.pagesOnly"]);
    expect((await open()).placeholder).toBe(MESSAGES.en["search.pagesOnly"]);
    await type("clients");
    await settle(600);
    expect(texts("crm-search-row-page")).toEqual(["Clients"]);
    expect(sent).toEqual([]);
  });
});

describe("the keys", () => {
  const collapsed = () => $("crm-sidebar")!.querySelector("[data-agency=collapse-btn]")!.getAttribute("aria-label");

  it("`[` toggles the sidebar, not while typing, and stands in the `?` list", async () => {
    await mount();
    const before = collapsed();
    await press("[");
    const after = collapsed();
    expect(after).not.toBe(before);
    await open();
    await press("[");
    expect(collapsed()).toBe(after);
    await press("Escape");
    await press("?");
    expect($("kit-shortcuts")!.textContent).toContain("Collapse or expand the sidebar");
  });

  // Escape of an open menu (AgencyTopbar) stays: it is no shortcut.
  it("no shell or palette file of the CRM compares a shortcut's key itself", () => {
    const root = path.resolve(__dirname, "..");
    const files = ["app/_kit/local", "components/search"].flatMap((dir) =>
      readdirSync(path.join(root, dir)).filter((f) => /\.tsx?$/.test(f)).map((f) => path.join(dir, f)));
    expect(files.length).toBeGreaterThan(5);
    const own = files.filter((f) => /\.key(\.toLowerCase\(\))? *[!=]== *["'][[k?]["']/i.test(readFileSync(path.join(root, f), "utf8")));
    expect(own).toEqual([]);
  });
});
