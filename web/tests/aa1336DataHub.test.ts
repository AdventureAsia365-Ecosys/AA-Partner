// AA-1336: Settings > Data and privacy as a hub. Each card shows the number its sub-page shows, a role that may not read
// the requests and the exports makes no call for them, and a failed read is an error on its own card. The pages and
// crmCall are real (only fetch is replaced), so a call outside the BFF allow-list fails here.
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/app/_kit";

const page = vi.hoisted(() => ({ role: "owner", lang: "en" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), redirect: () => {} }));
vi.mock("@/lib/crmContext", () => ({
  crmContext: async () => ({
    apiDown: false, lang: page.lang, locale: "en-AU", role: page.role, cfg: { crmApiOrigin: "http://api" }, me: { tenant_id: "t-1" },
  }),
}));
vi.mock("@/lib/serverContext", () => ({ serverContext: async () => ({ session: { at: "x", tid: "t-1" } }) }));

import HubPage from "@/app/(crm)/settings/data/page";
import ExportsPage from "@/app/(crm)/settings/data/exports/page";
import RequestsPage from "@/app/(crm)/settings/data/requests/page";
import RulesPage from "@/app/(crm)/settings/data/rules/page";
import TrashPageView from "@/app/(crm)/settings/data/trash/page";
import { exportsCard, requestsCard, rulesCard, trashCard } from "@/lib/dataHub";
import type { Hold, LifecycleView, TrashItem } from "@/lib/lifecycle";
import type { DataExport, DataRequest, ExportsView, RequestsView } from "@/lib/portability";
import { currentEntry } from "@/lib/settingsNav";

const NOW = "2027-01-01T00:00:00Z";
const LOCALE = "en-AU" as const;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const request = (n: number, over: Partial<DataRequest> = {}): DataRequest => ({
  data_request_id: id(n), kind: "access", channel: "email", traveler_id: null, received_on: "2026-12-20", due_on: "2027-01-19",
  status: "open", overdue: false, max_due_on: "2027-03-20", outcome: null, closed_at: null, erasure_request_id: null, exports: [],
  created_at: "2026-12-20T00:00:00Z", ...over,
});
const requests = (...list: DataRequest[]): RequestsView => ({
  requests: list, kinds: ["access"], channels: ["email"], outcomes: { done: ["fulfilled"], refused: ["exempt"], withdrawn: ["withdrawn_by_subject"] },
  default_due_days: 30, max_due_days: 90, today: "2027-01-01",
});
const dataExport = (n: number, over: Partial<DataExport> = {}): DataExport => ({
  export_id: id(n), scope: "tenant", subject_id: id(0), status: "ready", schema_version: 1, progress: { done: 1, total: 1 }, rows: 3, tables: 2,
  documents_included: 0, documents_skipped: 0, size_bytes: 10, content_sha256: null, created_at: "2026-12-30T00:00:00Z", completed_at: null,
  expires_at: null, downloaded_at: null, download_count: 0, failure_class: null, data_request_id: null, ...over,
});
const exportsOf = (...list: DataExport[]): ExportsView => ({ exports: list, link_minutes: 10, file_days: 7, schema_version: 1 });
const item = (n: number, purge: string): TrashItem => ({
  kind: "task", id: id(n), label: `Call the kite maker ${n}`, deleted_at: "2026-12-20T00:00:00Z", deleted_by: null, purge_after: purge,
});
const hold = (n: number, status: Hold["status"]): Hold => ({
  hold_id: id(n), scope: "tenant", subject_id: null, reason_code: "dispute", status, placed_by_aa: false, created_at: "2026-12-01T00:00:00Z", released_at: null,
});
const lifecycle = (over: Partial<LifecycleView> = {}): LifecycleView => ({
  rules: [{ code: "trash", window: "setting", amount: null, mechanism: "trash_purge", enforced_by: "crm_lifecycle", setting: "trash_days" }],
  settings: { trash_days: 9, auto_archive_months: 36 }, lost_reasons: [], archive_reasons: [], hold_reasons: ["other"], deletion_dry_run: false,
  backup_purge_days: 30, role: "owner", holds: [], runs: [], archived_inactive: [], offboarding: null, ...over,
});

describe("the numbers on the cards (lib/dataHub.ts)", () => {
  it("requests: counts the open ones and names the nearest date, an overdue one in red", () => {
    const closed = request(1, { status: "done", due_on: "2026-12-25" });
    expect(requestsCard(requests(closed), "en", LOCALE)).toEqual({ value: 0, hint: "No open request" });
    const two = requests(request(2), request(3, { status: "extended", due_on: "2027-01-10" }), closed);
    expect(requestsCard(two, "en", LOCALE)).toEqual({ value: 2, hint: "Nearest reply by 10 Jan 2027", tone: undefined });
    const late = requests(request(4, { overdue: true, due_on: "2026-12-28" }), request(5));
    expect(requestsCard(late, "en", LOCALE)).toEqual({ value: 2, hint: "Overdue, was due 28 Dec 2026", tone: "danger" });
  });

  it("trash: the next removal, or the dry-run line, and no date it cannot know", () => {
    const items = [item(1, "2027-01-20T00:00:00Z"), item(2, "2027-01-08T00:00:00Z")];
    const card = (p: Parameters<typeof trashCard>[0], dry: boolean | null = false) => trashCard(p, dry, NOW, "en", LOCALE);
    expect(card({ items: [] })).toEqual({ value: 0, hint: "The trash is empty" });
    expect(card({ items })).toEqual({ value: 2, hint: "Next removal on 8 Jan 2027" });
    expect(card({ items: [item(3, "2026-12-31T00:00:00Z")] }).hint).toBe("Next removal at the next daily clean-up");
    expect(card({ items }, true)).toEqual({ value: 2, hint: "Nothing is removed: deletion is switched off here" });
    expect(card({ items }, null)).toEqual({ value: 2 }); // the rules could not be read
    expect(card({ items, total: 612, offset: 0, limit: 200 })).toEqual({ value: 612 }); // a longer trash than was read
  });

  it("exports: the state of the newest; rules: the holds in force, for the owner only", () => {
    expect(exportsCard(exportsOf(), "en", LOCALE)).toEqual({ value: "None yet" });
    const failed = exportsOf(dataExport(1, { status: "failed", scope: "traveler" }), dataExport(2));
    expect(exportsCard(failed, "en", LOCALE)).toEqual({ value: "Failed", hint: "One client · 30 Dec 2026", tone: "danger" });
    expect(rulesCard(lifecycle(), "en")).toEqual({ value: 1, hint: "No legal hold active" });
    expect(rulesCard(lifecycle({ holds: [hold(1, "active"), hold(2, "released")] }), "en").hint).toBe("1 legal hold active");
    expect(rulesCard(lifecycle({ holds: undefined }), "en")).toEqual({ value: 1, hint: "How long each kind of data is kept" });
  });
});

describe("the pages", () => {
  let asked: string[] = [];
  let answers: Record<string, unknown> = {};

  beforeEach(() => {
    page.role = "owner";
    page.lang = "en";
    asked = [];
    answers = {
      lifecycle: lifecycle({ holds: [hold(1, "active")] }),
      trash: { items: [item(1, "2099-01-08T00:00:00Z")], total: 1, offset: 0, limit: 200 },
      "support-access": undefined,
      "data/requests": requests(request(1), request(2), request(3, { status: "done" })),
      "data/exports": exportsOf(dataExport(1)),
      "lifecycle/offboarding": { offboarding: null, deletion_dry_run: false },
    };
    vi.stubGlobal("fetch", async (url: string) => {
      const sub = new URL(url).pathname.replace("/crm/v1/", "");
      asked.push(sub);
      const body = answers[sub];
      return body === undefined ? new Response(JSON.stringify({ detail: "down" }), { status: 503 }) : new Response(JSON.stringify(body), { status: 200 });
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const draw = (node: unknown) => renderToString(createElement(ToastProvider, null, node as ReturnType<typeof createElement>));
  const noSearch = { searchParams: Promise.resolve({}) };
  const has = (html: string, testId: string) => html.includes(`data-testid="${testId}"`);
  /** The value a card shows. */
  const shown = (html: string, card: string) => new RegExp(`data-testid="data-card-${card}".*?data-kit-kpi-value=""[^>]*>([^<]*)<`).exec(html)?.[1];

  it("the owner's cards carry the numbers the sub-pages show and link to them", async () => {
    const hub = draw(await HubPage());
    expect([shown(hub, "requests"), shown(hub, "trash"), shown(hub, "exports"), shown(hub, "rules")]).toEqual(["2", "1", "Ready", "1"]);
    for (const p of ["requests", "trash", "exports", "rules"]) expect(hub).toContain(`href="/settings/data/${p}"`);
    for (const panel of ["data-settings", "data-offboarding", "data-public-pages"]) expect(has(hub, panel), panel).toBe(true);
    for (const moved of ["data-trash", "data-holds", "data-exports", "data-requests", "data-rules"]) expect(has(hub, moved), moved).toBe(false);

    const list = draw(await RequestsPage());
    expect(list.match(/data-testid="data-request"/g)).toHaveLength(3); // two open, one done
    expect(draw(await TrashPageView(noSearch)).match(/data-testid="data-trash-item"/g)).toHaveLength(1);
    expect(draw(await ExportsPage()).match(/data-testid="data-export"/g)).toHaveLength(1);
    const rules = draw(await RulesPage());
    expect(rules.match(/data-testid="data-rule"/g)).toHaveLength(1);
    expect(has(rules, "data-holds") && has(rules, "data-runs")).toBe(true);
    for (const html of [list, rules]) expect(html).toContain('href="/settings/data"'); // the way back
  });

  it("an agent: no call for the requests and the exports, a lock note on their pages, the trash open", async () => {
    page.role = "agent";
    answers.lifecycle = lifecycle({ role: "agent", holds: undefined, runs: undefined, archived_inactive: undefined });
    const hub = draw(await HubPage());
    expect(asked.sort()).toEqual(["lifecycle", "support-access", "trash"]);
    expect(shown(hub, "requests")).toBe("—");
    expect(has(hub, "data-offboarding")).toBe(false);
    asked = [];
    for (const [name, Page] of [["requests", RequestsPage], ["exports", ExportsPage]] as const) {
      const html = draw(await Page());
      expect(has(html, `data-${name}-owner-only`)).toBe(true);
    }
    expect(asked).toEqual([]);
    const trash = draw(await TrashPageView(noSearch));
    expect(has(trash, "data-trash-item")).toBe(true);
    expect(has(trash, "data-archived")).toBe(false);
    const rules = draw(await RulesPage());
    expect(has(rules, "data-rule")).toBe(true);
    expect(has(rules, "data-holds") || has(rules, "data-runs")).toBe(false);
  });

  it("one failed read is an error on its card only", async () => {
    answers["data/requests"] = undefined;
    const hub = draw(await HubPage());
    expect(has(hub, "data-card-requests-error")).toBe(true);
    expect(shown(hub, "requests")).toBeUndefined();
    expect([shown(hub, "trash"), shown(hub, "exports")]).toEqual(["1", "Ready"]);
  });

  it("says that deletion only counts here on every page that deletes", async () => {
    answers.lifecycle = lifecycle({ deletion_dry_run: true });
    answers["lifecycle/offboarding"] = { offboarding: null, deletion_dry_run: true };
    for (const node of [await HubPage(), await TrashPageView(noSearch), await RulesPage(), await RequestsPage()]) {
      expect(has(draw(node), "data-dry-run")).toBe(true);
    }
  });

  it("every word is there in Vietnamese, and the sub-nav marks Data and privacy on the sub-pages", async () => {
    page.lang = "vi";
    const hub = draw(await HubPage());
    expect(hub).toContain("Yêu cầu đang mở");
    expect(hub.toLowerCase()).not.toContain("undefined");
    expect(currentEntry(["/settings", "/settings/data", "/settings/team"], "/settings/data/trash")).toBe("/settings/data");
  });
});
