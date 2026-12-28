// @vitest-environment jsdom
// AA-1338 — My Content's header way to the Create workspace: the orange action for an owner or an editor, a plain
// reading link for a viewer (the topics stay readable under their lock note, AA-1240), nothing while the
// studio role is not known. Fake agency names only.
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "@/app/_kit";
import { CreateLink } from "@/app/(studio)/portal/_components/CreateLink";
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

describe("My Content: the header's Create", () => {
  it("is the orange Create action for an owner and for an editor", async () => {
    for (const role of ["owner", "editor"]) {
      stubRole(role);
      const c = await mount(createElement(CreateLink));
      const action = c.querySelector('[data-testid="my-content-create"]') as HTMLAnchorElement | null;
      expect(action, role).not.toBeNull();
      expect(action?.getAttribute("href")).toBe("/portal/content/create");
      expect(c.querySelector('[data-testid="my-content-create-view"]')).toBeNull();
      for (const r of roots.splice(0)) act(() => r.unmount());
      document.body.innerHTML = "";
    }
  });

  it("is a plain reading link for a viewer, never the orange action", async () => {
    stubRole("viewer");
    const c = await mount(createElement(CreateLink));
    expect(c.querySelector('[data-testid="my-content-create"]')).toBeNull();
    const link = c.querySelector('[data-testid="my-content-create-view"]') as HTMLAnchorElement | null;
    expect(link?.textContent).toBe("See topic ideas");
    expect(link?.getAttribute("href")).toBe("/portal/content/create");
    expect(link?.style.background).toBe("");
    expect(link?.style.textTransform).toBe("");
  });

  it("says it in Vietnamese for a Vietnamese viewer", async () => {
    stubRole("viewer");
    const c = await mount(createElement(CreateLink), "vi");
    expect(c.querySelector('[data-testid="my-content-create-view"]')?.textContent).toBe("Xem ý tưởng chủ đề");
  });

  it("shows nothing while the role is not known", async () => {
    stubRole(undefined);
    const c = await mount(createElement(CreateLink));
    expect(c.querySelector("a")).toBeNull();
  });
});
