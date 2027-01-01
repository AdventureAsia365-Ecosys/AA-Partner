// @vitest-environment jsdom
// AA-1336: the panels of Settings > Data and privacy on their own pages still write what they wrote on the one page:
// Restore, Delete with Undo for an archived client, a hold released only after its confirm, and a refusal in words
// beside the panel; a client's export shows its state beside the request, with the way to its file. The components, the BFF client and its allow-list are real; only fetch is replaced.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/app/_kit";
import { DataRequestsView } from "@/components/settings/DataRequestsView";
import { DataRulesView } from "@/components/settings/DataRulesView";
import { DataTrashView } from "@/components/settings/DataTrashView";
import { DATA_PAGES } from "@/lib/dataHub";
import { MESSAGES } from "@/lib/i18n";
import type { LifecycleView } from "@/lib/lifecycle";
import type { DataRequest, RequestsView } from "@/lib/portability";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => refresh(), push: () => {} }) }));

const EN = MESSAGES.en;
const TASK = "0d7f5c1e-3a52-4c0b-9a57-3f6c1f1d0001";
const CLIENT = "0d7f5c1e-3a52-4c0b-9a57-3f6c1f1d0002";
const HOLD = "0d7f5c1e-3a52-4c0b-9a57-3f6c1f1d0003";
const VIEW: LifecycleView = {
  rules: [], settings: { trash_days: 9, auto_archive_months: 36 }, lost_reasons: [], archive_reasons: [], hold_reasons: ["other"],
  deletion_dry_run: false, backup_purge_days: 30, role: "owner", runs: [], offboarding: null,
  holds: [{ hold_id: HOLD, scope: "tenant", subject_id: null, reason_code: "other", status: "active", placed_by_aa: false, created_at: "2026-12-01T00:00:00Z", released_at: null }],
  archived_inactive: [{ traveler_id: CLIENT, display_name: "Odalys Fennick", archived_at: "2026-12-01T00:00:00Z" }],
};
const TRASH = { items: [{ kind: "task" as const, id: TASK, label: "Order the paper lamps", deleted_at: "2026-12-20T00:00:00Z", deleted_by: null, purge_after: "2027-01-08T00:00:00Z" }] };

let writes: string[] = [];
let status = 200;
let root: Root;
let refresh = () => {};

beforeEach(() => {
  writes = [];
  status = 200;
  refresh = () => {};
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    writes.push(`${init?.method} ${String(url)}`);
    return new Response(JSON.stringify(status === 200 ? {} : { detail: "deletion_dry_run" }), { status, headers: { "Content-Type": "application/json" } });
  });
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function show(element: ReturnType<typeof createElement>) {
  const box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
  await act(async () => root.render(createElement(ToastProvider, null, element)));
}

/** Presses the last button with this text (a dialog and a toast are drawn after the page). */
async function press(text: string) {
  const button = [...document.querySelectorAll("button")].filter((b) => b.textContent === text).at(-1);
  expect(button, text).toBeTruthy();
  await act(async () => button!.click());
}

const trash = () => show(createElement(DataTrashView, { view: VIEW, trash: TRASH, now: "2027-01-01T00:00:00Z", lang: "en", locale: "en-AU" }));

describe("the trash page", () => {
  it("restores an item", async () => {
    await trash();
    await press(EN["data.trash.restore"]);
    expect(writes).toEqual([`POST /bff/trash/task/${TASK}/restore`]);
  });

  it("deletes an archived client at once, and Undo restores it", async () => {
    await trash();
    await press(EN["data.archived.delete"]);
    expect(writes).toEqual([`DELETE /bff/travelers/${CLIENT}`]);
    await press(EN["confirm.undo"]);
    expect(writes.at(-1)).toBe(`POST /bff/trash/traveler/${CLIENT}/restore`);
  });

  it("says why a write was refused", async () => {
    status = 409;
    await trash();
    await press(EN["data.archived.delete"]);
    expect(document.querySelector('[data-testid="data-archived"] [role="alert"]')!.textContent).toBe(EN["data.dryRun"]);
  });
});

describe("the rules page", () => {
  it("releases a legal hold only after the confirm", async () => {
    await show(createElement(DataRulesView, { view: VIEW, lang: "en", locale: "en-AU" }));
    await press(EN["data.hold.release"]);
    expect(writes).toEqual([]);
    expect(document.querySelector('[data-testid="data-hold-release-confirm"]')).not.toBeNull();
    await press(EN["data.hold.release"]);
    expect(writes).toEqual([`POST /bff/lifecycle/holds/${HOLD}/release`]);
  });
});

describe("the requests page", () => {
  const REQUEST: DataRequest = {
    data_request_id: TASK, kind: "portability", channel: "email", traveler_id: CLIENT, received_on: "2026-12-20", due_on: "2027-01-19", status: "open",
    overdue: false, max_due_on: "2027-03-20", outcome: null, closed_at: null, erasure_request_id: null, exports: [], created_at: "2026-12-20T00:00:00Z",
  };
  const view = (exports: DataRequest["exports"]): RequestsView => ({
    requests: [{ ...REQUEST, exports }], kinds: ["portability"], channels: ["email"], outcomes: { done: ["fulfilled"], refused: [], withdrawn: [] },
    default_due_days: 30, max_due_days: 90, today: "2027-01-01",
  });
  const panel = (exports: DataRequest["exports"], exportsHref?: string) =>
    createElement(ToastProvider, null, createElement(DataRequestsView, { view: view(exports), lang: "en", locale: "en-AU", exportsHref }));
  const line = () => document.querySelector('[data-testid="data-request-export"]');

  it("shows the client's export and the way to its file once it was asked for", async () => {
    await show(panel([], DATA_PAGES.exports));
    expect(line()).toBeNull();
    // What the server answers after the write: the newest export first.
    refresh = () => root.render(panel([{ export_id: HOLD, status: "queued" }, { export_id: TASK, status: "failed" }], DATA_PAGES.exports));
    await press(EN["data.req.exportClient"]);
    expect(writes).toEqual(["POST /bff/data/exports"]);
    expect(line()!.textContent).toContain(EN["data.exp.status.queued"]);
    expect(line()!.textContent).not.toContain(EN["data.exp.status.failed"]);
    expect(line()!.querySelector("a")!.getAttribute("href")).toBe("/settings/data/exports");
  });

  it("shows the state without a link where the exports are on the same page (plan ended)", async () => {
    await show(panel([{ export_id: HOLD, status: "ready" }]));
    expect(line()!.textContent).toContain(EN["data.exp.status.ready"]);
    expect(line()!.querySelector("a")).toBeNull();
  });
});
