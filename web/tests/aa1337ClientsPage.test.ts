// @vitest-environment jsdom
// AA-1337 — the client directory (A-06): names only in the kit table (cards on a phone), sorting that asks the server
// for nothing, the page's one list read per load with the filters and the sealed search kept, and New client in a
// drawer. Also the record page's `?tab=` and its one read. Invented clients only.
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/app/_kit";
import { clientTabFrom, healthCodes, identityChanges } from "@/lib/clientRecord";
import { searchCookie, searchCookieName } from "@/lib/clientSearch";
import type { ClientRow, Directory } from "@/lib/clients";
import type { Session } from "@/lib/session";
import { testConfig } from "./helpers";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cfg = testConfig();
const session = { sub: "sub-1", tid: "tenant-1" } as unknown as Session;
const push = vi.fn();
let cookieValue: string | undefined;
let calls: { method: string; path: string; query: string; body?: unknown }[] = [];
let directory: Directory;

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push }), notFound: () => { throw new Error("404"); } }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => (n === searchCookieName(cfg) && cookieValue ? { value: cookieValue } : undefined) }) }));
const CTX = { cfg, apiDown: false, role: "owner", lang: "en", locale: "en-AU" };
vi.mock("@/lib/crmContext", () => ({ tabContext: async () => CTX, crmContext: async () => CTX }));
vi.mock("@/lib/serverContext", () => ({ serverContext: async () => ({ session }) }));
vi.mock("@/lib/crmApi", () => ({
  crmCall: async (_c: unknown, _s: unknown, method: string, path: string, opts?: { query?: URLSearchParams; body?: unknown }) => {
    calls.push({ method, path, query: opts?.query?.toString() ?? "", ...(opts?.body ? { body: opts.body } : {}) });
    if (path === "tags") return { ok: true, data: { tags: [{ tag_id: "t1", code: "walkers", name: "Walkers", kind: "agency", tone: "info", archived: false }] } };
    if (path === "members") return { ok: true, data: { members: [] } };
    if (path.startsWith("travelers/0")) return { ok: false, status: 404 };
    return { ok: true, data: directory };
  },
}));
const { default: ClientsPage } = await import("@/app/(crm)/clients/page");
const { ClientsTable } = await import("@/components/clients/ClientsTable");
const { NewClientForm } = await import("@/components/clients/NewClientForm");

const row = (n: number, name: string, over: Partial<ClientRow> = {}): ClientRow => ({
  traveler_id: `0f8fad5b-d9cb-469f-a165-70867728950${n}`,
  display_name: name,
  owner_member_id: null,
  is_mine: false,
  lead_source: "facebook_ads",
  archived: false,
  has_email: true,
  has_phone: false,
  trips: n,
  created_at: "2026-11-02T03:00:00Z",
  ...over,
});
const listOf = (items: ClientRow[], more: Partial<Directory> = {}): Directory => ({
  items, page: 1, has_more: false, filter: { q: null, search: "none", archived: false, owner: "anyone" }, ...more,
});

const roots: Root[] = [];
let phone = false;
beforeEach(() => {
  calls = [];
  cookieValue = undefined;
  phone = false;
  directory = listOf([row(2, "Mira Tolland", { tags: [{ code: "walkers", name: "Walkers", kind: "agency", tone: "info" }] as ClientRow["tags"] }), row(1, "Abel Quist")]);
  push.mockClear();
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: phone, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
});
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});
async function mount(element: ReactElement): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    const root = createRoot(container);
    roots.push(root);
    root.render(createElement(ToastProvider, null, element));
  });
  return container;
}
const load = async (params: Record<string, string> = {}) => mount(await ClientsPage({ searchParams: Promise.resolve(params) }) as ReactElement);
const names = (root: ParentNode) => [...root.querySelectorAll('[data-testid="client-row"] a')].map((a) => a.textContent);
const setValue = (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

describe("the directory page", () => {
  it("lists clients in the kit table with one list read, and a sort adds none", async () => {
    const page = await load();
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET travelers", "GET tags"]);
    expect(names(page)).toEqual(["Mira Tolland", "Abel Quist"]);
    const text = page.querySelector('[data-testid="client-list"]')!.textContent!;
    for (const shown of ["e-mail on file", "Walkers", "Facebook ads", "2 trips"]) expect(text).toContain(shown);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const header = [...page.querySelectorAll<HTMLElement>("th")].find((h) => h.textContent?.includes("Name"))!;
    await act(async () => (header.querySelector<HTMLElement>("button") ?? header).click());
    expect(names(page)).toEqual(["Abel Quist", "Mira Tolland"]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(calls).toHaveLength(2);
  });

  it("offers no sort on one page of a longer list", async () => {
    const table = renderToStaticMarkup(createElement(ToastProvider, null, createElement(ClientsTable, { clients: directory.items, whole: false, lang: "en", locale: "en-AU" })));
    const sortable = renderToStaticMarkup(createElement(ToastProvider, null, createElement(ClientsTable, { clients: directory.items, whole: true, lang: "en", locale: "en-AU" })));
    expect(table).not.toBe(sortable);
    directory = listOf(directory.items, { has_more: true });
    const page = await load();
    const header = [...page.querySelectorAll<HTMLElement>("th")].find((h) => h.textContent?.includes("Name"))!;
    await act(async () => (header.querySelector<HTMLElement>("button") ?? header).click());
    expect(names(page)).toEqual(["Mira Tolland", "Abel Quist"]);
    expect(page.querySelector('a[href="/clients?page=2"]')).not.toBeNull();
  });

  it("keeps the filters, and the search term in the sealed cookie and the body only", async () => {
    cookieValue = searchCookie(cfg, session, "mira@example.test").value;
    const page = await load({ s: "1", archived: "true", owner: "me", tag: "walkers" });
    expect(calls[0]).toEqual({ method: "POST", path: "travelers/search", query: "", body: { q: "mira@example.test", archived: true, owner: "me", page: 1, tag: "walkers" } });
    for (const a of page.querySelectorAll("a")) expect(decodeURIComponent(a.getAttribute("href") ?? "")).not.toContain("mira@");
    const form = page.querySelector<HTMLFormElement>('form[action="/clients/search"]')!;
    expect(form.method).toBe("post");
    expect(form.querySelector<HTMLInputElement>("input[name=q]")!.value).toBe("mira@example.test");
    expect(page.querySelector('[data-testid="clients-tag-filter"]')).not.toBeNull();
  });

  it("filters that leave nothing say so and link back; an agency with no client keeps its own words", async () => {
    directory = listOf([]);
    const none = await load({ archived: "true" });
    expect(none.textContent).toContain("No client matches these filters");
    expect(none.querySelector('[data-testid="kit-empty-state"] a')!.getAttribute("href")).toBe("/clients");
    expect((await load()).textContent).toContain("No clients yet");
  });

  it("shows a card per client on a phone", async () => {
    phone = true;
    const page = await load();
    expect(page.querySelector("table")).toBeNull();
    expect(names(page)).toEqual(["Mira Tolland", "Abel Quist"]);
  });
});

describe("New client", () => {
  const open = async () => {
    const page = await mount(createElement(NewClientForm, { lang: "en" }));
    expect(document.querySelector('[data-testid="new-client"]')).toBeNull();
    await act(async () => page.querySelector<HTMLElement>('[data-testid="new-client-open"] button')!.click());
    return document.querySelector<HTMLFormElement>('[data-testid="new-client-drawer"] [data-testid="new-client"]')!;
  };
  const send = (form: HTMLFormElement) => act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));

  it("opens the drawer on the name, adds the client and opens the record", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ traveler_id: row(3, "x").traveler_id }), { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    const form = await open();
    const input = form.querySelector("input")!;
    expect(document.activeElement).toBe(input);
    await setValue(input, "Abel Quist");
    await send(form);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]!.body))).toEqual({ display_name: "Abel Quist", email: null, phone: null });
    expect(push).toHaveBeenCalledWith(`/clients/${row(3, "x").traveler_id}`);
  });

  it("an e-mail on file offers that client instead of a twin", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ detail: "duplicate_traveler", traveler_id: row(4, "x").traveler_id }), { status: 409 })));
    const form = await open();
    await setValue(form.querySelector("input")!, "Abel Quist");
    await send(form);
    expect(form.querySelector('[role="alert"] a')!.getAttribute("href")).toBe(`/clients/${row(4, "x").traveler_id}`);
    expect(push).not.toHaveBeenCalled();
  });
});

describe("record rules", () => {
  it("an unknown tab opens Overview", () => {
    expect(clientTabFrom("documents")).toBe("documents");
    expect(clientTabFrom(["relations", "travel"])).toBe("relations");
    for (const bad of [undefined, null, "", "Documents", "money"]) expect(clientTabFrom(bad)).toBe("overview");
  });

  it("sends a hidden field only when a real value is typed; a visible one when it changed or was cleared", () => {
    const known = { display_name: "Mira Tolland", email: "mira@example.test" };
    expect(identityChanges(known, { ...known })).toEqual({});
    expect(identityChanges(known, { ...known, phone: "", passport_no: "•••", dob: "  " })).toEqual({});
    expect(identityChanges(known, { ...known, phone: " +61 400 000 000 " })).toEqual({ phone: "+61 400 000 000" });
    expect(identityChanges(known, { ...known, email: "" })).toEqual({ email: null });
    expect(identityChanges(known, { ...known, email: "••••" })).toEqual({});
    expect(identityChanges(known, { display_name: "", email: known.email })).toEqual({});
  });

  it("reads revealed health codes and nothing else", () => {
    expect(healthCodes({ dietary: ["vegan"], medical: ["asthma", 3] })).toEqual({ dietary: ["vegan"], mobility: [], medical: ["asthma"] });
    expect(healthCodes(null)).toEqual({ dietary: [], mobility: [], medical: [] });
  });
});
