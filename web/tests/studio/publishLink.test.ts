// @vitest-environment jsdom
// AA-1240 (S310 live check) — My Content's header way to the Publish page: the orange Publish action for an owner or
// an editor, a plain reading link for a viewer (the Publish page stays readable under its lock note), nothing while the
// studio role is not known. Fake agency names only.
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "@/app/_kit";
import { PublishLink } from "@/app/(studio)/portal/_components/PublishLink";
import { studioLangStore } from "@/lib/studio/lang";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

/** /api/tenant/me answers `role` (undefined: never answers, the role stays unknown). */
function stubRole(role: string | undefined) {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url === "/api/tenant/me") {
      if (role === undefined) return new Promise<Response>(() => {});
      return Response.json({ tenant_name: "Lantern Bay Travel", content_studio_role: role });
    }
    return Response.json({}, { status: 404 });
  }));
}

async function mount(el: ReactNode, lang: "en" | "vi" = "en") {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    const root = createRoot(container);
    roots.push(root);
    root.render(createElement(QueryClientProvider, { client: qc },
      createElement(I18nProvider, { store: studioLangStore(lang, lang === "vi" ? "vi-VN" : "en-GB"), initialLang: lang }, el)));
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  return container;
}

describe("My Content: the header's Publish", () => {
  it("is the orange Publish action for an owner and for an editor", async () => {
    for (const role of ["owner", "editor"]) {
      stubRole(role);
      const c = await mount(createElement(PublishLink));
      const action = c.querySelector('[data-testid="my-content-publish"]') as HTMLAnchorElement | null;
      expect(action, role).not.toBeNull();
      expect(action?.getAttribute("href")).toBe("/portal/content/publish");
      expect(c.querySelector('[data-testid="my-content-publish-view"]')).toBeNull();
      for (const r of roots.splice(0)) act(() => r.unmount());
      document.body.innerHTML = "";
    }
  });

  it("is a plain reading link for a viewer, never the orange action", async () => {
    stubRole("viewer");
    const c = await mount(createElement(PublishLink));
    expect(c.querySelector('[data-testid="my-content-publish"]')).toBeNull();
    const link = c.querySelector('[data-testid="my-content-publish-view"]') as HTMLAnchorElement | null;
    expect(link?.textContent).toBe("See what is published");
    expect(link?.getAttribute("href")).toBe("/portal/content/publish");
    expect(link?.style.background).toBe("");
    expect(link?.style.textTransform).toBe("");
  });

  it("says it in Vietnamese for a Vietnamese viewer", async () => {
    stubRole("viewer");
    const c = await mount(createElement(PublishLink), "vi");
    expect(c.querySelector('[data-testid="my-content-publish-view"]')?.textContent).toBe("Xem nội dung đã đăng");
  });

  it("shows nothing while the role is not known", async () => {
    stubRole(undefined);
    const c = await mount(createElement(PublishLink));
    expect(c.querySelector("a")).toBeNull();
  });
});
