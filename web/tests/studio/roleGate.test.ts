// @vitest-environment jsdom
// AA-1240 — the Content studio's role on its writing pages: the scope rule (lib/studio/roleGate.ts, mirroring CIS
// api/middleware/tenant_role.py), the StudioRoleGate around the kit RoleGate (one lock note, WriteOnly controls hidden,
// nested gates silent), a viewer on the Publish lists, and the 403 studio_role_forbidden sentence. Fake agency names only.
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError, I18nProvider, WriteOnly } from "@/app/_kit";
import { StudioLockNote, StudioRoleGate } from "@/app/(studio)/portal/_components/StudioRoleGate";
import { PutBackList } from "@/app/(studio)/portal/_components/PutBackList";
import { TourRewritePanel } from "@/app/(studio)/portal/_components/TourRewritePanel";
import type { Version } from "@/app/(studio)/portal/_components/catalogApi";
import { StudioError, isStudioRoleForbidden, plainError } from "@/app/(studio)/portal/_components/studioError";
import { studioLangStore } from "@/lib/studio/lang";
import { studioGateAllowed } from "@/lib/studio/roleGate";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

/** /api/tenant/me answers `role` (undefined: never answers, the role stays unknown); other routes as given. */
function stubApi(role: string | null | undefined, routes: Record<string, () => Response> = {}) {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url === "/api/tenant/me") {
      if (role === undefined) return new Promise<Response>(() => {});
      return Response.json({ tenant_name: "Lantern Bay Travel", content_studio_role: role });
    }
    const handler = routes[url];
    return handler ? handler() : Response.json({}, { status: 404 });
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
  return {
    q: (s: string) => container.querySelector(s),
    all: (s: string) => container.querySelectorAll(s),
    text: () => container.textContent ?? "",
  };
}

const write = (label: string) => createElement(WriteOnly, null, createElement("button", { type: "button" }, label));

describe("studio role scope (mirrors CIS tenant_role)", () => {
  it("owners change everything, editors content only, viewers and unknown roles nothing", () => {
    expect(studioGateAllowed("content", "owner", "success")).toBe(true);
    expect(studioGateAllowed("account", "owner", "success")).toBe(true);
    expect(studioGateAllowed("content", "editor", "success")).toBe(true);
    expect(studioGateAllowed("account", "editor", "success")).toBe(false);
    expect(studioGateAllowed("content", "viewer", "success")).toBe(false);
    expect(studioGateAllowed("account", "viewer", "success")).toBe(false);
    expect(studioGateAllowed("content", "auditor", "success")).toBe(false);
    // a token with no role is the owner for CIS (the legacy shape)
    expect(studioGateAllowed("account", null, "success")).toBe(true);
  });

  it("is not known while the role loads or when its read failed", () => {
    expect(studioGateAllowed("content", null, "pending")).toBeNull();
    expect(studioGateAllowed("content", "owner", "error")).toBeNull();
  });
});

describe("StudioRoleGate", () => {
  it("shows a viewer one lock note and no write control", async () => {
    stubApi("viewer");
    const { q, text } = await mount(createElement(StudioRoleGate, { testId: "g" }, createElement("p", null, "Lantern Bay tours"), write("Publish")));
    expect(q("[data-testid=g-note]")?.textContent).toContain("Only an owner or editor can change this.");
    expect(text()).toContain("Lantern Bay tours");
    expect(text()).not.toContain("Publish");
  });

  it("lets an editor write content but not change account settings", async () => {
    stubApi("editor");
    const content = await mount(createElement(StudioRoleGate, { testId: "c" }, write("Publish")));
    expect(content.q("[data-testid=c-note]")).toBeNull();
    expect(content.text()).toContain("Publish");
    const account = await mount(createElement(StudioRoleGate, { scope: "account", testId: "a" }, write("Connect")));
    expect(account.q("[data-testid=a-note]")?.textContent).toContain("Only the account owner can change this.");
    expect(account.text()).not.toContain("Connect");
  });

  it("says it once when gates are nested, and still speaks for a narrower scope that is locked", async () => {
    stubApi("viewer");
    const viewer = await mount(createElement(StudioRoleGate, { testId: "outer" },
      createElement(StudioRoleGate, { scope: "account", testId: "inner" }, write("Connect"))));
    expect(viewer.all("[role=note]")).toHaveLength(1);
    expect(viewer.q("[data-testid=outer-note]")).not.toBeNull();
    expect(viewer.text()).not.toContain("Connect");
    vi.unstubAllGlobals();
    stubApi("editor");
    const editor = await mount(createElement(StudioRoleGate, { testId: "outer2" },
      createElement(StudioRoleGate, { scope: "account", testId: "inner2" }, write("Connect"))));
    expect(editor.q("[data-testid=outer2-note]")).toBeNull();
    expect(editor.q("[data-testid=inner2-note]")).not.toBeNull();
  });

  it("hides write controls and shows no note until the role is known", async () => {
    stubApi(undefined);
    const { q, text } = await mount(createElement(StudioRoleGate, { testId: "p" }, write("Publish")));
    expect(q("[data-testid=p-note]")).toBeNull();
    expect(q("[data-testid=p]")?.getAttribute("data-role-gate")).toBe("pending");
    expect(text()).not.toContain("Publish");
  });

  it("speaks Vietnamese in a Vietnamese studio", async () => {
    stubApi("viewer");
    const { q } = await mount(createElement(StudioLockNote, { need: "see", testId: "vi" }), "vi");
    expect(q("[data-testid=vi]")?.textContent).toContain("Chỉ chủ tài khoản hoặc biên tập viên mới xem được mục này.");
  });
});

describe("a viewer on the Publish lists", () => {
  it("reads the pages to put back online without the Put back button", async () => {
    stubApi("viewer", {
      "/api/tenant/v1/publish-log/put-back": () => Response.json({ data: [{
        publish_id: "p1", title: "Harbour Lantern day walk", tour_name: "Harbour Lantern walk",
        external_url: "https://lanternbay.example/walk",
      }] }),
    });
    const { q, text } = await mount(createElement(StudioRoleGate, { testId: "publish" }, createElement(PutBackList)));
    expect(text()).toContain("Harbour Lantern day walk");
    expect(q("[data-testid=put-back-button-p1]")).toBeNull();
    expect(q("[data-testid=publish-note]")).not.toBeNull();
  });
});

describe("a failed rewrite opened from My Tours", () => {
  // the rewrite panel's own Retry is the second way to the same write as the table's Retry
  const failed = { id: "v-9", status: "pending", edit_source: "ai_generated", job_status: "stopped_budget", job_stop_code: null } as unknown as Version;
  const panel = () => createElement(StudioRoleGate, { testId: "tours" }, createElement(TourRewritePanel, {
    target: { versionId: "v-9", publishedTourId: "pt-9", title: "Lantern Bay river day", language: "en-US" },
    version: failed, retries: 0, retrying: false, exporting: false,
    onClose: () => {}, onRetry: () => {}, onOpenResult: () => {}, onExportDocx: () => {},
  }));

  it("shows a viewer that writing did not finish, without Retry", async () => {
    stubApi("viewer");
    await mount(panel());
    expect(document.querySelector("[data-testid=tour-rewrite-failed]")).not.toBeNull();
    expect(document.querySelector("[data-testid=tour-rewrite-retry]")).toBeNull();
  });

  it("keeps Retry for an editor", async () => {
    stubApi("editor");
    await mount(panel());
    expect(document.querySelector("[data-testid=tour-rewrite-retry]")).not.toBeNull();
  });
});

describe("403 studio_role_forbidden", () => {
  it("has its own sentence in English and Vietnamese, whatever carried the code", () => {
    const en = "Your role in this Content studio cannot make this change. Ask the account owner.";
    expect(plainError(new Error("studio_role_forbidden"), "Fallback.", "en")).toBe(en);
    expect(plainError(new ApiError("x", 403, "", "studio_role_forbidden"), "Fallback.", "en")).toBe(en);
    expect(plainError(new ApiError("x", 403, "studio_role_forbidden"), "Fallback.", "en")).toBe(en);
    expect(plainError(new StudioError("unknown", 403, "studio_role_forbidden"), "Fallback.", "en")).toBe(en);
    expect(plainError("studio_role_forbidden", "Fallback.", "vi"))
      .toBe("Vai trò của bạn trong Content studio này không thực hiện được thay đổi này. Hãy hỏi chủ tài khoản.");
  });

  it("leaves other refusals alone", () => {
    expect(isStudioRoleForbidden(new ApiError("x", 403, "", "role_forbidden"))).toBe(false);
    expect(plainError(new ApiError("x", 403), "Fallback.", "en")).toBe("Request failed (403)");
  });
});
