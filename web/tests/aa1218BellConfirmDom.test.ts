// @vitest-environment jsdom
// AA-1218 follow-up: the Content studio bell's "Put back online" and "Move to draft" change a public website at once,
// so they wait for the same confirm as the Publish page: the dialog names the page and the consequence, nothing is sent
// before the confirm, Cancel sends nothing, and a click or Escape on the confirm leaves the bell panel open behind it.
// A source scan keeps every caller of the two publish-state calls behind a confirm. Fake sites only.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import NotificationsBell, {
  PutBackNote, ReviewPagesNote, type TenantNotification,
} from "@/app/(studio)/portal/_components/NotificationsBell";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia ??= ((query: string) => ({
  matches: false, media: query, onchange: null,
  addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: unknown }) =>
    createElement("a", { href, ...rest }, children as never),
}));

const URL_A = "https://lantern-bay.example/dawn-juniper-bay/";
const PUT_BACK = "/api/tenant/v1/publish-log/p-1/put-back";
const MOVE = "/api/tenant/v1/publish-log/p-1/move-to-draft";

const putBackNote: TenantNotification = {
  id: 9, event_type: "tour.pages_to_put_back", title: "Pages to put back online", message: "server sentence",
  tour_id: "t-1", tour_name: "Juniper Bay Loop", reason: null, live_posts: 0, is_read: true, created_at: null,
  pages: [{ publish_id: "p-1", url: URL_A }],
};
const reviewNote: TenantNotification = {
  ...putBackNote, id: 11, event_type: "tour.pages_to_review", title: "Pages about a tour no longer offered",
  pages: [{ publish_id: "p-1", url: URL_A, draft_on: null }],
};

const roots: Root[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

function stubApi(notes: TenantNotification[] = []) {
  const calls: { url: string; method: string }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method });
    if (url.startsWith("/api/tenant/v1/notifications?")) return Response.json({ items: notes, unread: 0 });
    if (url === PUT_BACK && method === "POST") {
      return Response.json({ publish_id: "p-1", outcome: "published", wordpress_status: "publish", status: "published",
        external_url: URL_A, replayed: false, message: "" });
    }
    if (url === MOVE && method === "POST") {
      return Response.json({ publish_id: "p-1", outcome: "drafted", status: "unpublished", replayed: false });
    }
    return Response.json({}, { status: 404 });
  }));
  return { calls, posts: () => calls.filter((c) => c.method === "POST") };
}

async function mount(el: ReturnType<typeof createElement>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    const root = createRoot(container);
    roots.push(root);
    root.render(createElement(QueryClientProvider, { client: qc }, el));
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}

const $ = (s: string) => document.querySelector(s) as HTMLElement | null;
const text = () => document.body.textContent ?? "";

async function click(el: HTMLElement | null | undefined) {
  expect(el).toBeTruthy();
  await act(async () => { el!.click(); await new Promise((r) => setTimeout(r, 20)); });
}

function dialogButton(testId: string, label: string): HTMLButtonElement | undefined {
  return [...(($(`[data-testid=${testId}]`)?.querySelectorAll("button")) ?? [])]
    .find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
}

const CASES = [
  {
    name: "Put back online", component: PutBackNote, note: putBackNote, url: PUT_BACK,
    button: "bell-put-back-button-p-1", dialog: "bell-put-back-confirm", action: "Put back online",
    title: `Put "${URL_A}" back online?`, consequence: "published again on your WordPress site",
  },
  {
    name: "Move to draft", component: ReviewPagesNote, note: reviewNote, url: MOVE,
    button: "bell-move-to-draft-button-p-1", dialog: "bell-move-to-draft-confirm", action: "Move to draft",
    title: `Move "${URL_A}" to draft?`, consequence: "no longer find it until it is published again",
  },
] as const;

describe.each(CASES)("bell › $name", (c) => {
  it("names the page and the consequence, and sends nothing before the confirm", async () => {
    const api = stubApi();
    await mount(createElement(c.component, { note: c.note }));
    await click($(`[data-testid=${c.button}]`));
    expect(api.posts()).toHaveLength(0);
    expect($(`[data-testid=${c.dialog}]`)).not.toBeNull();
    expect(text()).toContain(c.title);
    expect(text()).toContain(c.consequence);
    await click(dialogButton(c.dialog, c.action));
    expect(api.posts()).toEqual([{ url: c.url, method: "POST" }]);
    expect($(`[data-testid=${c.dialog}]`)).toBeNull();
  });

  it("Cancel sends nothing and leaves the button to try again", async () => {
    const api = stubApi();
    await mount(createElement(c.component, { note: c.note }));
    await click($(`[data-testid=${c.button}]`));
    await click(dialogButton(c.dialog, "Cancel"));
    expect($(`[data-testid=${c.dialog}]`)).toBeNull();
    expect(api.posts()).toHaveLength(0);
    expect($(`[data-testid=${c.button}]`)).not.toBeNull();
  });
});

describe("bell panel behind the confirm", () => {
  it("a click on the confirm or Escape answers the confirm only; the panel stays open and nothing is sent", async () => {
    const api = stubApi([putBackNote]);
    await mount(createElement(NotificationsBell, { activity: [] }));
    await click($("button[aria-expanded]"));
    expect($("[data-testid=bell-put-back-9]")).not.toBeNull();

    await click($("[data-testid=bell-put-back-button-p-1]"));
    const box = $("[data-testid=bell-put-back-confirm]");
    expect(box).not.toBeNull();
    // The panel's outside-click listener runs on mousedown: on the dialog box and on its backdrop.
    await act(async () => {
      box!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      box!.parentElement!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect($("[data-testid=bell-put-back-9]")).not.toBeNull();
    expect($("[data-testid=bell-put-back-confirm]")).not.toBeNull();

    await act(async () => {
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect($("[data-testid=bell-put-back-confirm]")).toBeNull();
    expect($("[data-testid=bell-put-back-9]")).not.toBeNull();
    expect(api.posts()).toHaveLength(0);
  });
});

describe("no one-click publish-state call", () => {
  // Every component that puts a page back online or moves it to draft asks first (the API helpers only define them).
  const root = path.resolve(__dirname, "..");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (name === "node_modules" || name === "_kit") continue;
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.tsx?$/.test(name)) files.push(full);
    }
  };
  walk(path.join(root, "app"));
  walk(path.join(root, "components"));

  it("every caller of putBack / moveToDraft also awaits a confirm", () => {
    const callers = files.filter((f) => /\b(putBack|moveToDraft)\(/.test(readFileSync(f, "utf8"))
      && !/(putBackApi|retiredPagesApi)\.ts$/.test(f));
    expect(callers.length).toBeGreaterThanOrEqual(3);
    const unguarded = callers.filter((f) => !/await confirm\(\{/.test(readFileSync(f, "utf8")));
    expect(unguarded.map((f) => path.relative(root, f))).toEqual([]);
  });

  it("only the API helpers name the put-back and move-to-draft routes", () => {
    const routeUsers = files.filter((f) => /\/(put-back|move-to-draft)[`"]/.test(readFileSync(f, "utf8")));
    expect(routeUsers.map((f) => path.basename(f)).sort()).toEqual(["putBackApi.ts", "retiredPagesApi.ts"]);
  });
});
