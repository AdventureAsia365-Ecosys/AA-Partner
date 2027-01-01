// AA-1336: the pages of the trash on Settings > Data and privacy > Trash. The page and crmCall are real (only fetch is replaced),
// so a call the BFF allow-list refuses fails here: a page number written into the path threw and took the whole page.
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/app/_kit";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), redirect: () => {} }));
vi.mock("@/lib/crmContext", () => ({
  crmContext: async () => ({
    apiDown: false, lang: "en", locale: "en-AU", role: "agent", cfg: { crmApiOrigin: "http://api" }, me: { tenant_id: "t-1" },
  }),
}));
vi.mock("@/lib/serverContext", () => ({ serverContext: async () => ({ session: { at: "x", tid: "t-1" } }) }));

import DataTrashPage from "@/app/(crm)/settings/data/trash/page";

afterEach(() => vi.unstubAllGlobals());

async function calls(searchParams: Record<string, string>): Promise<string[]> {
  const urls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    urls.push(url);
    return new Response(JSON.stringify({ detail: "down" }), { status: 503 });
  });
  const page = await DataTrashPage({ searchParams: Promise.resolve(searchParams) });
  renderToString(createElement(ToastProvider, null, page as ReturnType<typeof createElement>));
  return urls.filter((u) => u.includes("/trash"));
}

describe("the pages of the trash", () => {
  it("reads the first page without a number", async () => {
    expect(await calls({})).toEqual(["http://api/crm/v1/trash"]);
  });

  it("reads a later page by its first item", async () => {
    expect(await calls({ trash_from: "200" })).toEqual(["http://api/crm/v1/trash?offset=200"]);
  });
});
