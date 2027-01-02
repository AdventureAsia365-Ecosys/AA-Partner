// @vitest-environment jsdom
// AA-1390 (root ADR 0025 decision 6): what the staff console shows of CIS and Booking — the rules of lib/peerRows.ts
// (a number that is not known is never 0), the registry copy, Today with and without an answer, the Apps menu, the one
// read they share, the BFF line and the two admin hosts. Invented numbers only.
import { readFileSync } from "node:fs";
import path from "node:path";
import { act, createElement, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { config, setConfigForTests } from "@/lib/config";
import { MESSAGES, type Lang } from "@/lib/i18n";
import {
  PEER_APPS, PEER_QUEUES, peerMenu, peerRows, peerSources, peerStatus, todayPeersAnswer,
  type PeerCounts, type PeerHosts, type PeersRead,
} from "@/lib/peerRows";
import { groupAllowed, matchStaffBff } from "@/lib/staffBff";
import { ENV, testConfig } from "./helpers";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("next/link", () => ({
  default: ({ prefetch, children, ...rest }: { prefetch?: boolean; children?: ReactNode }) =>
    createElement("a", { ...rest, "data-prefetch": String(prefetch) }, children),
}));
const { StudioLang } = await import("@/app/_kit/local/studio/StudioLang");
const { StaffAppsMenu } = await import("@/components/staff/StaffAppsMenu");
const { StaffPeers } = await import("@/components/staff/StaffPeers");
const { StaffToday } = await import("@/components/staff/StaffToday");

const HOSTS: PeerHosts = { cis: "https://cis.example.test", booking: "https://booking.example.test" };
const AT = "2031-03-04T11:58:00+00:00";
const queue = (key: string, counted: number | null, band = "decide") =>
  ({ key, band, counted, late: null, due_today: null, available: counted !== null });
const peer = (app: string, state: string, queues: ReturnType<typeof queue>[] = [], checked_at: string | null = AT): PeerCounts =>
  ({ app, state, checked_at, age_s: 0, queues });
const read = (...peers: PeerCounts[]): PeersRead => ({ data: { peers }, isError: false, isFetching: false });
const quiet = () => {};

describe("the registry copy", () => {
  const registry = JSON.parse(readFileSync(path.resolve(__dirname, "../../docs/contracts/rules/workqueue.registry.v1.json"), "utf8")) as {
    apps: Record<string, { queues?: Record<string, { label: string; path: string; query?: Record<string, string>; counts_toward_total: boolean }> }>;
  };

  it.each(PEER_APPS)("%s: same keys in the same order, paths, totals and English names; a Vietnamese name for each", (app) => {
    const queues = registry.apps[app].queues!;
    expect(Object.keys(PEER_QUEUES[app])).toEqual(Object.keys(queues));
    for (const [key, q] of Object.entries(queues)) {
      const query = q.query && Object.keys(q.query).length ? `?${new URLSearchParams(q.query)}` : "";
      expect(PEER_QUEUES[app][key]).toEqual({ path: `${q.path}${query}`, countsTowardTotal: q.counts_toward_total });
      const name = `staff.peers.${app}.${key}` as keyof (typeof MESSAGES)["en"];
      expect(MESSAGES.en[name]).toBe(q.label);
      expect(MESSAGES.vi[name]).toMatch(/\S/);
      expect(MESSAGES.vi[name]).not.toBe(q.label);
    }
  });
});

describe("the rules", () => {
  it("lists what waits, in the registry's order, with the owning app's number, band and link", () => {
    const rows = peerRows(
      read(peer("cis", "ok", [queue("review_waiting", 14), queue("settings_to_approve", 2), queue("compliance_holds", 0), queue("not_in_this_copy", 9)]),
        peer("booking", "ok", [queue("supplier_bills_overdue", 3, "late"), queue("contracts_ending_soon", 5, "watch")])),
      HOSTS, "en",
    );
    expect(rows.map((r) => [r.label, r.count, r.band, r.countsTowardTotal])).toEqual([
      ["CIS: Settings to approve", 2, "decide", true],
      ["CIS: Review Queue: ready to review", 14, "decide", true],
      ["Booking: Supplier bills overdue", 3, "late", true],
      ["Booking: Contracts ending soon", 5, "watch", false],
    ]);
    expect(rows[0].href).toBe("https://cis.example.test/admin/platform/settings?pending=1");
    expect(rows[2].href).toBe("https://booking.example.test/billing?bill_status=open&bill_due=overdue");
  });

  it("a number that is not known is never 0", () => {
    const [row] = peerRows(read(peer("cis", "partial", [queue("settings_to_approve", null)])), HOSTS, "en");
    expect(row).toMatchObject({ count: null, available: false });
    // A number in a queue the app calls not available is not a number either.
    const odd = { ...queue("settings_to_approve", 0), available: false };
    expect(peerRows(read(peer("cis", "ok", [odd])), HOSTS, "en")[0]).toMatchObject({ count: null, available: false });
  });

  it.each([
    ["ok", AT, "fresh"], ["partial", AT, "fresh"], ["none", AT, "hidden"], ["disabled", null, "hidden"],
    ["link_required", AT, "blocked"], ["mfa_required", AT, "blocked"], ["stale", AT, "old"], ["rate_limited", AT, "old"],
    ["unavailable", null, "failed"], ["a_new_state", null, "failed"],
  ])("state %s reads as it should", (state, at, status) => {
    expect(peerStatus(read(peer("booking", state, [], at)), "booking")).toBe(status);
  });

  it("no answer yet is loading, a failed read or a missing app did not answer, a failed refresh keeps the old counts", () => {
    const none = { data: null, isFetching: false };
    expect(peerStatus({ ...none, isError: false }, "cis")).toBe("loading");
    expect(peerStatus({ ...none, isError: true }, "cis")).toBe("failed");
    expect(peerStatus(read(peer("booking", "ok")), "cis")).toBe("failed");
    expect(peerStatus({ ...read(peer("cis", "ok")), isError: true }, "cis")).toBe("old");
  });

  it("a source says what is known: nothing for `none` and `disabled`, an error when the app did not answer", () => {
    const sources = (r: PeersRead) => peerSources(r, HOSTS, quiet).map((s) => [s.id, s.state, s.checkedAt]);
    expect(sources(read(peer("cis", "none"), peer("booking", "disabled")))).toEqual([]);
    expect(sources(read(peer("cis", "ok"), peer("booking", "stale")))).toEqual([["cis", "ok", AT], ["booking", "error", AT]]);
    expect(sources(read(peer("cis", "link_required"), peer("booking", "unavailable", [], null)))).toEqual([["cis", "error", null], ["booking", "error", null]]);
  });

  it.each([["link_required", "CIS: link your account"], ["mfa_required", "CIS: use 2-step sign-in"]])("%s is one row that says what to do", (state, label) => {
    expect(peerRows(read(peer("cis", state)), HOSTS, "en")).toEqual([
      expect.objectContaining({ label, count: null, available: false, href: "https://cis.example.test/admin/my-work" }),
    ]);
  });

  it("the menu: the total of the rows Today shows, null when not wholly known, no number while off, no app without access", () => {
    const totals = (r: PeersRead, hosts = HOSTS) => peerMenu(r, hosts).map((e) => [e.app, e.total]);
    const counted = [queue("supplier_bills_overdue", 3, "late"), queue("contracts_ending_soon", 5, "watch")];
    expect(totals(read(peer("cis", "ok"), peer("booking", "ok", counted)))).toEqual([["cis", 0], ["booking", 3]]);
    expect(totals(read(peer("cis", "partial", [queue("settings_to_approve", null)]), peer("booking", "stale", counted)))).toEqual([["cis", null], ["booking", null]]);
    expect(totals(read(peer("cis", "none"), peer("booking", "disabled")))).toEqual([["booking", undefined]]);
    expect(totals(read(peer("cis", "mfa_required"), peer("booking", "unavailable", [], null)))).toEqual([["cis", null], ["booking", null]]);
    expect(totals({ data: null, isError: false, isFetching: true })).toEqual([["cis", null], ["booking", null]]);
  });

  it("an app without a configured host is left out everywhere", () => {
    const only = { cis: "", booking: HOSTS.booking };
    const r = read(peer("cis", "ok", [queue("settings_to_approve", 2)]), peer("booking", "ok"));
    expect(peerRows(r, only, "en")).toEqual([]);
    expect(peerSources(r, only, quiet).map((s) => s.id)).toEqual(["booking"]);
    expect(peerMenu(r, only).map((e) => e.app)).toEqual(["booking"]);
  });

  it("takes only a body with peers for an answer", () => {
    expect(todayPeersAnswer({ peers: [peer("cis", "ok")] })).not.toBeNull();
    for (const bad of [null, {}, { peers: {} }, { peers: [null] }, { peers: [{ app: "cis", state: "ok" }] }]) expect(todayPeersAnswer(bad)).toBeNull();
  });
});

describe("the BFF line and the hosts", () => {
  it("either staff group may read it, nobody else, and only with GET", () => {
    const route = matchStaffBff("GET", "today/peers")!;
    expect([["crm-ops"], ["crm-support"], ["cis-admin"]].map((g) => groupAllowed(route, g))).toEqual([true, true, false]);
    expect([matchStaffBff("POST", "today/peers"), matchStaffBff("GET", "today/peers/cis")]).toEqual([null, null]);
  });

  it("a missing or malformed admin host leaves the app out, is named once in the log and keeps sign-in on", () => {
    expect(testConfig({ STAFF_CIS_ADMIN_URL: HOSTS.cis, STAFF_BOOKING_ADMIN_URL: HOSTS.booking })).toMatchObject({ staffPeerHosts: HOSTS, staffPeerProblems: [] });
    const cfg = testConfig({ STAFF_CIS_ADMIN_URL: "https://cis.example.test/admin", STAFF_BOOKING_ADMIN_URL: undefined });
    expect(cfg).toMatchObject({ staffPeerHosts: { cis: "", booking: "" }, staffPeerProblems: ["STAFF_CIS_ADMIN_URL", "STAFF_BOOKING_ADMIN_URL"], staffAuthConfigured: true });
    const warn = vi.spyOn(console, "warn").mockImplementation(quiet);
    for (const [name, value] of Object.entries(ENV)) vi.stubEnv(name, value);
    vi.stubEnv("STAFF_CIS_ADMIN_URL", HOSTS.cis);
    vi.stubEnv("STAFF_BOOKING_ADMIN_URL", "");
    setConfigForTests(null);
    config();
    config();
    expect(warn.mock.calls).toEqual([[JSON.stringify({ event: "crm_web_staff_peer_host_missing", names: ["STAFF_BOOKING_ADMIN_URL"] })]]);
  });
});

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  setConfigForTests(null);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function draw(el: ReactElement, lang: Lang = "en"): Promise<HTMLElement> {
  const box = document.createElement("div");
  document.body.appendChild(box);
  root = createRoot(box);
  const inPeers = createElement(StaffPeers, { hosts: HOSTS } as ComponentProps<typeof StaffPeers>, el);
  await act(async () => root!.render(createElement(StudioLang, { lang, locale: "en-GB" } as ComponentProps<typeof StudioLang>, inPeers)));
  return box;
}

/** The CRM's own answer, and what the peers route answers next (a promise is awaited; null = the server failed). */
function api(own: number, ...peers: unknown[]) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    calls.push(url);
    if (url === "/staff/bff/today") {
      return Response.json({
        contract: "crm.staff_today.v1", generated_at: AT,
        rows: [{ id: "support.waiting", kind: "queue", band: "do", count: own, href: "/staff/support", oldest_at: null, due_at: null }],
      });
    }
    const next = await peers.shift();
    return next === null ? Response.json({ detail: "upstream" }, { status: 502 }) : Response.json(next);
  }));
  return calls;
}

const today = (lang: Lang = "en") => createElement(StaffToday, { groups: ["crm-ops", "crm-support"], lang, locale: "en-GB" });
const menu = createElement(StaffAppsMenu, { lang: "en" });
const byTest = (box: HTMLElement, id: string) => box.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const press = (box: HTMLElement, id: string) => act(async () => byTest(box, id)!.click());
const body = (...peers: PeerCounts[]) => ({ peers });

describe("Today", () => {
  it("draws the CRM rows first, never waits for the other apps and is no all clear while they load", async () => {
    let answer: (v: unknown) => void = quiet;
    const calls = api(0, new Promise((resolve) => (answer = resolve)));
    const box = await draw(today());
    expect(calls).toEqual(["/staff/bff/today", "/staff/bff/today/peers"]);
    expect(byTest(box, "kit-needs-source-crm")!.dataset.kitNeedsSource).toBe("ok");
    expect(byTest(box, "kit-needs-source-cis")!.dataset.kitNeedsSource).toBe("loading");
    expect(box.textContent).not.toContain("All clear");
    await act(async () => answer(body(peer("cis", "ok"), peer("booking", "none"))));
    expect(box.querySelector('[data-kit-needs-empty="all-clear"]')).not.toBeNull();
    expect(byTest(box, "kit-needs-source-booking")).toBeNull();
  });

  it("adds the rows; the other app opens in a new tab, the console's own pages do not", async () => {
    api(1, body(peer("cis", "ok", [queue("settings_to_approve", 2)]), peer("booking", "none")));
    const box = await draw(today("vi"), "vi");
    expect(box.textContent).toContain("CIS: Cài đặt cần duyệt");
    const link = [...box.querySelectorAll("a")].find((a) => a.href.startsWith(HOSTS.cis))!;
    expect([link.target, link.rel]).toEqual(["_blank", "noopener noreferrer"]);
    const own = [...box.querySelectorAll("a")].find((a) => a.getAttribute("href") === "/staff/support")!;
    expect([own.target, own.dataset.prefetch]).toEqual(["", "false"]);
  });

  it("an app that did not answer is never an all clear; Refresh reads the CRM and the apps again", async () => {
    const calls = api(0, null, body(peer("cis", "ok"), peer("booking", "ok")));
    const box = await draw(today());
    expect(box.querySelector('[data-kit-needs-empty="unconfirmed"]')).not.toBeNull();
    await press(box, "staff-today-refresh");
    expect(calls.filter((c) => c.endsWith("/peers"))).toHaveLength(2);
    expect(calls).toHaveLength(4);
    expect(box.querySelector('[data-kit-needs-empty="all-clear"]')).not.toBeNull();
  });
});

describe("the Apps menu", () => {
  it("asks only when it opens, once; then shows each app with its number", async () => {
    const calls = api(0, body(peer("cis", "ok", [queue("settings_to_approve", 2)]), peer("booking", "stale", [queue("my_open_cases", 4)])));
    const box = await draw(menu);
    expect(calls).toEqual([]);
    await press(box, "staff-apps");
    expect(byTest(box, "staff-apps")!.getAttribute("aria-expanded")).toBe("true");
    expect(byTest(box, "staff-apps-crm")!.textContent).toContain("You are here");
    expect(byTest(box, "staff-apps-count-cis")!.textContent).toBe("2");
    expect(byTest(box, "staff-apps-cis")!.title).toBe("2 waiting for you, opens in a new tab");
    expect(byTest(box, "staff-apps-count-booking")!.textContent).toBe("–");
    expect(byTest(box, "staff-apps-booking")!.title).toBe("Number waiting: not known, opens in a new tab");
    const link = byTest(box, "staff-apps-booking") as HTMLAnchorElement;
    expect([link.href, link.target, link.rel]).toEqual(["https://booking.example.test/today", "_blank", "noopener noreferrer"]);
    await press(box, "staff-apps");
    await press(box, "staff-apps");
    expect(calls).toEqual(["/staff/bff/today/peers"]);
  });

  it("uses the answer Today has", async () => {
    const calls = api(0, body(peer("cis", "ok", [queue("settings_to_approve", 2)]), peer("booking", "disabled")));
    const box = await draw(createElement("div", null, menu, today()));
    await press(box, "staff-apps");
    expect(calls.filter((c) => c.endsWith("/peers"))).toHaveLength(1);
    expect(byTest(box, "staff-apps-count-cis")!.textContent).toBe("2");
    // The relay is off: a plain link, no number and no dash.
    expect(byTest(box, "staff-apps-booking")!.title).toBe("opens in a new tab");
    expect(byTest(box, "staff-apps-count-booking")).toBeNull();
  });

  it("closes on Escape (the focus goes back to the button) and on a click outside", async () => {
    api(0, body(peer("cis", "none"), peer("booking", "ok")));
    const box = await draw(menu);
    await press(box, "staff-apps");
    expect(byTest(box, "staff-apps-cis")).toBeNull();
    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(byTest(box, "staff-apps-panel")).toBeNull();
    expect(document.activeElement).toBe(byTest(box, "staff-apps"));
    await press(box, "staff-apps");
    act(() => void document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    expect(byTest(box, "staff-apps-panel")).toBeNull();
  });
});
