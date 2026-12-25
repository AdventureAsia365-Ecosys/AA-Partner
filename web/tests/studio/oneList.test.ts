// @vitest-environment jsdom
// AA-1338 — Create and Publish live inside My Content: the publish log joined onto the pieces, the publish and unpublish
// actions of a row with their confirm, the final-read refusal (owner only: Publish anyway), a viewer's read-only list,
// the channels panel, the Create workspace's choices, and every old address with the state it opens.
// Fake agency names, tours and sites only.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import nextConfig from "@/next.config";
import { CreateWorkspace } from "@/app/(studio)/portal/_components/CreateWorkspace";
import { MyContent } from "@/app/(studio)/portal/_components/MyContent";
import { ERROR_MESSAGES } from "@/app/(studio)/portal/_components/errors.messages";
import type { PublishedRow, ReviewItem } from "@/app/(studio)/portal/_components/reviewListApi";
import { plainError } from "@/app/(studio)/portal/_components/studioError";
import { ApiError, ToastProvider } from "@/app/_kit";
import { BOTTOM_ITEMS, NAV_GROUPS, ROUTES, allEntries, navActive, pageGroup, pageTitle } from "@/app/_kit/local/studio/portalNav";
import { createKind } from "@/lib/studio/createKind";
import { builtInViews, joinPublishLog } from "@/lib/studio/myContent";
import { NEEDS_FINAL_CHECK } from "@/lib/studio/publishCheck";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia ??= ((query: string) => ({
  matches: false, media: query, onchange: null,
  addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};

const nav = vi.hoisted(() => ({ search: "" }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(nav.search),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/portal/content",
}));
vi.mock("@/app/(studio)/portal/_components/PortalShellContext", () => ({ usePortalShell: () => ({ tenantName: "Lantern Bay Travel" }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: unknown }) => createElement("a", { href, ...rest }, children as never),
}));

const roots: Root[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
  nav.search = "";
  vi.unstubAllGlobals();
});

function piece(over: Partial<ReviewItem> = {}): ReviewItem {
  return {
    request_id: "r-1", piece_id: "c-1", channel: "blog", ready_state: "ready", content_text: "Paddle out at first light.",
    goal: { key: "awareness", label: "Awareness" },
    angle: { name: "Lantern Mornings", why_it_works: "", formula_fit: "", best_final_style: "" },
    atom: null, tour: { name: "Willowmere Lakes", destination: "Nowhereland" }, dfs_paa_snapshot: null, cta: null,
    created_at: "2026-10-01T08:00:00Z", route_hub_name: null, route_segment_count: null, ...over,
  };
}
function post(over: Partial<PublishedRow> = {}): PublishedRow {
  return {
    publish_id: "p-1", piece_id: "c-1", request_id: "r-1", title: "Lantern Mornings", channel: "blog", status: "published",
    external_url: "https://lantern-bay.example/p/1", published_at: "2026-10-02T08:00:00Z", unpublished_at: null, ...over,
  };
}

interface Stub {
  role?: string;
  items?: ReviewItem[];
  log?: PublishedRow[] | null;
  wordpress?: boolean;
  publish?: (() => Response)[];
}
function stubApi({ role = "owner", items = [], log = [], wordpress = true, publish = [] }: Stub) {
  const writes: { url: string; method: string; body?: unknown }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      writes.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return publish.shift()?.() ?? Response.json({ success: true, status: "published", external_url: null });
    }
    if (url === "/api/tenant/me") return Response.json({ tenant_name: "Lantern Bay Travel", content_studio_role: role });
    if (url === "/api/tenant/v1/content-writing/reviews") return Response.json({ data: items });
    if (url.startsWith("/api/tenant/v1/publish-log?")) return log === null ? Response.json({}, { status: 503 }) : Response.json({ data: log });
    if (url === "/api/tenant/v1/integrations/wordpress") return Response.json({ connected: wordpress, site_url: "https://lantern-bay.example" });
    if (url === "/api/tenant/v1/integrations/facebook") return Response.json({ connected: false });
    return Response.json({ data: [] });
  }));
  return writes;
}

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
async function mount(el: ReturnType<typeof createElement>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    const root = createRoot(container);
    roots.push(root);
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(ToastProvider, null, el)));
  });
  await flush();
}
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const states = () => [...document.querySelectorAll('[data-testid="publish-state"]')].map((e) => e.getAttribute("data-state"));
async function click(el: HTMLElement | null) {
  expect(el).not.toBeNull();
  await act(async () => { el!.click(); });
  await flush();
}
/** The confirm dialog: `which` = its first (Cancel) or last (the action) button. */
async function answer(id: string, which: "cancel" | "go") {
  const footer = [...(q(id)?.querySelectorAll("button") ?? [])].filter((b) => (b.textContent ?? "").trim() !== "");
  await click(footer[which === "go" ? footer.length - 1 : footer.length - 2] ?? null);
}

describe("the publish log on the pieces", () => {
  it("gives a published piece its live post, and a taken-down one the day it left", () => {
    const { rows, others } = joinPublishLog(
      [piece({ published_at: "2026-10-02T08:00:00Z", published_piece_id: "c-1" }), piece({ piece_id: "c-2", request_id: "r-2" }), piece({ piece_id: "c-3", request_id: "r-3" })],
      [post(), post({ publish_id: "p-2", piece_id: "c-2", request_id: "r-2", status: "unpublished", unpublished_at: "2026-10-05T08:00:00Z" })],
    );
    expect(rows.map((r) => [r.post?.publish_id ?? null, r.unpublished_at ?? null])).toEqual([["p-1", null], [null, "2026-10-05T08:00:00Z"], [null, null]]);
    expect(others).toEqual([]);
  });

  it("finds the live post of an earlier version, and keeps a second live post as a row of its own", () => {
    const { rows, others } = joinPublishLog(
      [piece({ piece_id: "c-9", published_at: "2026-10-02T08:00:00Z", published_piece_id: "c-1" })],
      [post(), post({ publish_id: "p-0", piece_id: "c-0" })],
    );
    expect(rows[0].post?.publish_id).toBe("p-1");
    expect(others.map((p) => p.publish_id)).toEqual(["p-0"]);
  });

  it("a rewritten piece never takes the live post of another version for its own", () => {
    const { rows, others } = joinPublishLog([piece({ piece_id: "c-9" })], [post()]);
    expect(rows[0].post).toBeNull();
    expect(rows[0].published_at ?? null).toBeNull();
    expect(others.map((p) => p.publish_id)).toEqual(["p-1"]);
  });

  it("a post the log already has makes the piece published before the list is read again", () => {
    const { rows } = joinPublishLog([piece()], [post()]);
    expect(rows[0].published_at).toBe("2026-10-02T08:00:00Z");
  });
});

describe("My Content: publish and unpublish on the piece", () => {
  it("publishes one piece only after the confirm that names it and the channel", async () => {
    const writes = stubApi({ items: [piece()] });
    await mount(createElement(MyContent));
    expect(states()).toEqual(["ready"]);
    await click(q("piece-publish"));
    expect(q("publish-confirm")?.textContent).toContain("Lantern Mornings");
    await answer("publish-confirm", "cancel");
    expect(writes).toEqual([]);
    await click(q("piece-publish"));
    await answer("publish-confirm", "go");
    expect(writes).toEqual([{ url: "/api/tenant/v1/publish-log/c-1/publish", method: "POST", body: undefined }]);
  });

  const refusal = (anyway: boolean) => () => Response.json({ detail: "x", code: NEEDS_FINAL_CHECK, can_publish_anyway: anyway }, { status: 409 });

  it("owner: a final-read refusal stays on the piece, and Publish anyway asks again", async () => {
    const writes = stubApi({ items: [piece()], publish: [refusal(true)] });
    await mount(createElement(MyContent));
    await click(q("piece-publish"));
    await answer("publish-confirm", "go");
    expect(q("publish-refusal")?.textContent).toContain(String(ERROR_MESSAGES.en.needsFinalCheckOwner));
    expect(q("publish-refusal")?.textContent).not.toMatch(/\(409\)|score/i);
    await click(q("publish-anyway"));
    expect(writes).toHaveLength(1);
    await answer("publish-confirm", "go");
    expect(writes[1]).toEqual({ url: "/api/tenant/v1/publish-log/c-1/publish", method: "POST", body: { publish_anyway: true } });
    expect(q("publish-refusal")).toBeNull();
  });

  it("editor: the refusal hands the piece to an owner, with no Publish anyway", async () => {
    stubApi({ role: "editor", items: [piece()], publish: [refusal(false)] });
    await mount(createElement(MyContent));
    await click(q("piece-publish"));
    await answer("publish-confirm", "go");
    expect(q("publish-refusal")?.textContent).toContain(String(ERROR_MESSAGES.en.needsFinalCheckEditor));
    expect(q("publish-anyway")).toBeNull();
  });

  it.each([
    ["Cannot connect to host blog.example.test:443 ssl:default [Name or service not known]", "channelUnreachable"],
    ['WordPress API 401: {"code":"incorrect_password"}', "channelRefused"],
    ["Facebook Graph API error (190): Error validating access token", "channelRefused"],
    ["WordPress API 500: <html>", "channelFailed"],
    ["", "postNotThrough"],
  ] as const)("a post the channel did not take says what to do, never the raw error: %s", async (raw, key) => {
    stubApi({ items: [piece()], publish: [() => Response.json({ success: false, status: "failed", external_url: null, last_error: raw })] });
    await mount(createElement(MyContent));
    await click(q("piece-publish"));
    await answer("publish-confirm", "go");
    expect(q("publish-refusal")?.textContent).toContain(ERROR_MESSAGES.en[key]);
    if (raw) expect(document.body.textContent).not.toContain(raw);
  });

  it("an unpublish or a put-back the channel did not confirm reads the same way; any other refusal keeps CIS's sentence", () => {
    const told = (detail: string) => plainError(new ApiError("failed", 502, detail), "x", "vi");
    expect(told("Could not remove the post from WordPress: Cannot connect to host blog.example.test:443")).toBe(ERROR_MESSAGES.vi.channelUnreachable);
    expect(told("Could not remove the post from Facebook: Facebook API delete 403: {}")).toBe(ERROR_MESSAGES.vi.channelRefused);
    expect(told("Could not put the page back online: Connection timeout. It is still in draft; try again in a minute.")).toBe(ERROR_MESSAGES.vi.channelUnreachable);
    expect(told("Could not read saved credentials")).toBe("Could not read saved credentials");
  });

  it("unpublishes the live post after a confirm", async () => {
    const writes = stubApi({ items: [piece({ published_at: "2026-10-02T08:00:00Z", published_piece_id: "c-1" })], log: [post()] });
    await mount(createElement(MyContent));
    expect(states()).toEqual(["published"]);
    expect(q("piece-publish")).toBeNull();
    await click(q("piece-unpublish"));
    expect(writes).toEqual([]);
    await answer("unpublish-confirm", "go");
    expect(writes).toEqual([{ url: "/api/tenant/v1/publish-log/p-1", method: "DELETE", body: undefined }]);
  });

  it("the drawer offers no publish while an edit is open or being saved, and offers it again after", async () => {
    let saved: () => void = () => {};
    const writes = stubApi({ items: [piece()] });
    const answerNow = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method && init.method !== "GET") await new Promise<void>((r) => { saved = r; });
      return answerNow(url, init);
    }));
    await mount(createElement(MyContent));
    await click([...document.querySelectorAll<HTMLElement>("tbody td")].find((td) => td.textContent?.includes("Lantern Mornings")) ?? null);
    const drawer = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
    const inDrawer = (id: string) => drawer().querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const button = (label: string) => [...drawer().querySelectorAll("button")].find((b) => b.textContent?.trim() === label) ?? null;
    expect(inDrawer("piece-publish")).not.toBeNull();

    await click(button("Edit"));
    expect(drawer().querySelector("textarea")).not.toBeNull();
    expect(inDrawer("piece-publish")).toBeNull();
    expect(inDrawer("publish-after-edit")).not.toBeNull();
    await click(button("Cancel"));
    expect(inDrawer("piece-publish")).not.toBeNull();
    expect(inDrawer("publish-after-edit")).toBeNull();

    await click(button("Edit"));
    await click(button("Save"));
    expect(button("Saving…")).not.toBeNull();
    expect(inDrawer("piece-publish")).toBeNull();
    await act(async () => { saved(); });
    await flush();
    expect(writes).toHaveLength(1);
    expect(inDrawer("piece-publish")).not.toBeNull();
  });

  it("a viewer reads every state and gets no publish, unpublish or connect control", async () => {
    stubApi({ role: "viewer", items: [piece(), piece({ piece_id: "c-2", request_id: "r-2", published_at: "2026-10-02T08:00:00Z" })], log: [post({ piece_id: "c-2", request_id: "r-2" })], wordpress: false });
    await mount(createElement(MyContent));
    expect(states().sort()).toEqual(["published", "ready"]);
    for (const id of ["piece-publish", "piece-unpublish", "piece-connect"]) expect(q(id), id).toBeNull();
  });

  it("offers the channel's connect form when it is not connected", async () => {
    stubApi({ items: [piece()], wordpress: false });
    await mount(createElement(MyContent));
    expect(q("piece-publish")).toBeNull();
    expect(q("publish-channels-toggle")?.getAttribute("aria-expanded")).toBe("false");
    await click(q("piece-connect"));
    expect(q("publish-channels-toggle")?.getAttribute("aria-expanded")).toBe("true");
  });

  it("says so when the published posts cannot be read (no silent missing Unpublish)", async () => {
    stubApi({ items: [piece({ published_at: "2026-10-02T08:00:00Z" })], log: null });
    await mount(createElement(MyContent));
    expect(q("published-posts-error")).not.toBeNull();
    expect(q("piece-unpublish")).toBeNull();
  });

  it("the old Publish address opens the ready pieces with the channels open", async () => {
    nav.search = ROUTES.publish.split("?")[1];
    stubApi({ items: [piece(), piece({ piece_id: "c-2", request_id: "r-2", published_at: "2026-10-02T08:00:00Z" })] });
    await mount(createElement(MyContent));
    expect(states()).toEqual(["ready"]);
    expect(q("publish-wp-summary")).not.toBeNull();
  });
});

describe("the Create workspace", () => {
  it("opens the choice the address names", () => {
    const kind = (s: string) => createKind(new URLSearchParams(s));
    expect([kind(""), kind("type=social"), kind("type=article"), kind("type=write"), kind("type=nope"), kind("resume_request_id=r-1")])
      .toEqual(["social", "social", "article", "write", "social", "write"]);
  });

  it("shows the three choices as links, the open one marked", async () => {
    stubApi({});
    await mount(createElement(CreateWorkspace, { kind: "write" }));
    const links = [...q("create-choices")!.querySelectorAll("a")];
    expect(links.map((a) => a.getAttribute("href"))).toEqual([ROUTES.createSocial, ROUTES.createArticle, ROUTES.createWrite]);
    expect(links.map((a) => a.getAttribute("aria-current"))).toEqual([null, null, "page"]);
    expect(q("create-back")?.getAttribute("href")).toBe("/portal/content");
  });
});

describe("addresses and menu", () => {
  it("every old address opens the matching state in one hop", async () => {
    const redirects = await nextConfig.redirects!();
    const map = new Map(redirects.map((r) => [r.source, r.destination]));
    expect(map.get("/portal/create")).toBe(ROUTES.createSocial);
    expect(map.get("/portal/create/social")).toBe(ROUTES.createSocial);
    expect(map.get("/portal/create/article")).toBe(ROUTES.createArticle);
    expect(map.get("/portal/content/publish")).toBe(ROUTES.publish);
    expect(map.get("/portal/t7-planning")).toBe(ROUTES.createSocial);
    expect(map.get("/portal/t11-publish")).toBe(ROUTES.publish);
    expect(map.has("/portal/create/write")).toBe(false); // a page of its own: the writer's deep link
    for (const [, to] of map) expect(map.has(to.split("?")[0]), to).toBe(false);
  });

  it("the views the addresses name exist", () => {
    const ids = builtInViews(new Date(2026, 9, 17)).map((v) => v.id);
    for (const r of [ROUTES.publish, ROUTES.published]) expect(ids).toContain(new URLSearchParams(r.split("?")[1]).get("view"));
  });

  it("the menu has My Content and no Create or Publish entry; the workspace keeps My Content active", () => {
    expect(NAV_GROUPS.map((g) => g.id)).toEqual(["Overview", "Tours", "Brand", "Content", "Account"]);
    const content = NAV_GROUPS.find((g) => g.id === "Content")!.items;
    expect(content.map((i) => i.href)).toEqual([ROUTES.content]);
    for (const p of [ROUTES.content, ROUTES.create, ROUTES.createWrite]) {
      expect(navActive(content[0], p), p).toBe(true);
      expect(pageGroup(p), p).toBe("groupContent");
      expect(BOTTOM_ITEMS.filter((b) => navActive(b, p)).map((b) => b.href), p).toEqual([ROUTES.content]);
    }
    expect([pageTitle(ROUTES.content), pageTitle(ROUTES.create), pageTitle(ROUTES.createWrite)]).toEqual(["navMyContent", "navCreate", "navWrite"]);
    const palette = allEntries().filter((e) => !e.paletteHidden).map((e) => e.href);
    for (const r of [ROUTES.createSocial, ROUTES.createArticle, ROUTES.publish]) expect(palette).toContain(r);
  });
});
