// @vitest-environment jsdom
// AA-1340: the staff console's Today page — the rows of GET /crm/staff/v1/today in words, a failed read that is never
// an "All clear", Refresh and Retry, the next job and the menu per group, no prefetched link, and what a row opens
// (a view of the ops board, the extra nights, the support page). Invented names and numbers only.
import { act, createElement, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dictionary, MESSAGES, type Lang } from "@/lib/i18n";
import { allowedQuery, groupAllowed, matchStaffBff } from "@/lib/staffBff";
import type { Board, BreakglassAgency, GrantedAgency } from "@/lib/staffConsole";
import type { StaffGroup } from "@/lib/staffSession";
import { staffNextJob, staffQueues, staffTodayAnswer, type StaffTodayAnswer } from "@/lib/staffToday";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const nav = vi.hoisted(() => ({ path: "/staff" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), usePathname: () => nav.path }));
vi.mock("next/link", () => ({
  default: ({ prefetch, children, ...rest }: { prefetch?: boolean; children?: ReactNode }) =>
    createElement("a", { ...rest, "data-prefetch": String(prefetch) }, children),
}));
const { StudioLang } = await import("@/app/_kit/local/studio/StudioLang");
const { StaffShell } = await import("@/app/_kit/local/StaffShell");
const { AnchorSection } = await import("@/components/staff/AnchorSection");
const { BreakglassStart } = await import("@/components/staff/BreakglassStart");
const { OpsBoard } = await import("@/components/staff/OpsBoard");
const { StaffToday } = await import("@/components/staff/StaffToday");
const { SupportStart } = await import("@/components/staff/SupportStart");

const ID = "824ac043-95cd-4b98-9e6a-9ba539a26202";
const ROW_IDS = ["releases.missing", "extra_nights", "releases.withdrawn", "support.waiting", "sessions.mine"];
const BOTH: StaffGroup[] = ["crm-ops", "crm-support"];
const row = (id: string, band: string, count: number, href = "/staff/support") =>
  ({ id, kind: "queue" as const, band, count, href, oldest_at: null, due_at: null });
const answer = (...rows: ReturnType<typeof row>[]): StaffTodayAnswer =>
  ({ contract: "crm.staff_today.v1", generated_at: "2031-03-04T12:00:00+00:00", rows });
const FULL = answer(
  { ...row("releases.missing", "late", 4, "/staff/ops?view=missing"), due_at: "2031-02-27" as never },
  row("extra_nights", "do", 2, "/staff/ops#extra-nights"),
  row("releases.withdrawn", "watch", 7, "/staff/ops?view=withdrawn"),
  row("support.waiting", "do", 1),
  row("sessions.mine", "do", 0, `/staff/support/${ID}`),
);

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  window.location.hash = "";
  nav.path = "/staff";
  vi.unstubAllGlobals();
});

async function draw(el: ReactElement, lang: Lang = "en"): Promise<HTMLElement> {
  act(() => root?.unmount());
  const box = document.createElement("div");
  document.body.appendChild(box);
  root = createRoot(box);
  await act(async () => root!.render(createElement(StudioLang, { lang, locale: lang === "vi" ? "vi-VN" : "en-GB" } as ComponentProps<typeof StudioLang>, el)));
  return box;
}

/** Each call of the page takes the next answer; `null` = the server failed. */
function api(...answers: unknown[]) {
  const mock = vi.fn(async (...call: [url: string, init?: RequestInit]) => {
    void call;
    const next = answers.shift();
    return next === null ? Response.json({ detail: "upstream" }, { status: 502 }) : Response.json(next);
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

const today = (lang: Lang = "en", groups = BOTH) => createElement(StaffToday, { groups, lang, locale: lang === "vi" ? "vi-VN" : "en-GB" });
const byTest = (box: HTMLElement, id: string) => box.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const press = (box: HTMLElement, id: string) => act(async () => byTest(box, id)!.click());

describe("the rows", () => {
  it("words every row the API sends, in both languages", () => {
    for (const lang of ["en", "vi"] as const) {
      const labels = staffQueues(answer(...ROW_IDS.map((id) => row(id, "do", 1))), lang).map((q) => q.label);
      expect(new Set(labels).size).toBe(ROW_IDS.length);
      for (const label of labels) expect(label).toMatch(/\S/);
      expect(labels).not.toContain(MESSAGES[lang]["staff.today.row.unknown"]);
    }
  });

  it("an unknown id and band of a newer API still show; a watch row is outside the total", () => {
    const [unknown, watch] = staffQueues(answer(row("invoices.odd", "soonish", 3), row("releases.withdrawn", "watch", 7)), "en");
    expect(unknown).toMatchObject({ band: "waiting", label: "Other work", count: 3, countsTowardTotal: true });
    expect(watch).toMatchObject({ band: "watch", countsTowardTotal: false });
  });

  it("takes only a body with rows and a time for an answer", () => {
    expect(staffTodayAnswer(FULL)).toBe(FULL);
    for (const bad of [null, {}, { rows: [] }, { rows: [], generated_at: "soon" }, { generated_at: FULL.generated_at }]) {
      expect(staffTodayAnswer(bad)).toBeNull();
    }
  });
});

describe("the page", () => {
  it("asks the staff BFF once and shows the total, the late row and the links, none of them prefetched", async () => {
    const fetchMock = api(FULL);
    const box = await draw(today());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/staff/bff/today");
    expect(byTest(box, "kit-needs-summary")!.textContent).toBe("7 waiting on you · 4 late");
    const links = [...box.querySelectorAll("a")];
    expect(links.map((a) => a.getAttribute("href"))).toEqual(
      expect.arrayContaining(["/staff/ops?view=missing", "/staff/ops#extra-nights", "/staff/ops?view=withdrawn", "/staff/support"]),
    );
    expect(links.map((a) => a.dataset.prefetch)).toEqual(links.map(() => "false"));
  });

  it("speaks Vietnamese", async () => {
    api(FULL);
    const box = await draw(today("vi"), "vi");
    expect(box.textContent).toContain("Đại lý đang chờ hỗ trợ");
    expect(byTest(box, "staff-today-refresh")!.textContent).toContain("Làm mới");
  });

  it.each([["a server error", null], ["an empty body", {}]])("%s on the first read is not an all clear; Retry reads again", async (_, bad) => {
    const fetchMock = api(bad, answer(row("sessions.mine", "do", 0)));
    const box = await draw(today());
    expect(box.querySelector('[data-kit-needs-empty="unconfirmed"]')).not.toBeNull();
    expect(box.textContent).not.toContain("All clear");
    await press(box, "kit-needs-retry-crm");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(box.querySelector('[data-kit-needs-empty="all-clear"]')).not.toBeNull();
  });

  it("a failed Refresh keeps the last rows, with the day of the answer they came from", async () => {
    api(FULL, null);
    const box = await draw(today());
    await press(box, "staff-today-refresh");
    const chip = byTest(box, "kit-needs-source-crm")!;
    expect(chip.dataset.kitNeedsSource).toBe("error");
    expect(chip.textContent).toMatch(/could not refresh, last checked 4 Mar/);
    expect(byTest(box, "kit-needs-summary")!.textContent).toContain("At least 7 waiting on you");
  });

  it("with nothing waiting it points at the first section of the person's groups", async () => {
    expect(staffNextJob(BOTH, "en")).toEqual({ label: "Ops releases", href: "/staff/ops" });
    expect(staffNextJob(["crm-support"], "en")).toEqual({ label: "Support access", href: "/staff/support" });
    api(answer(row("support.waiting", "do", 0)));
    const box = await draw(today("en", ["crm-support"]));
    const next = byTest(box, "kit-needs-next-job")!;
    expect([next.getAttribute("href"), next.dataset.prefetch]).toEqual(["/staff/support", "false"]);
  });
});

describe("the menu and the calls", () => {
  const menu = async (path: string, groups: StaffGroup[]) => {
    nav.path = path;
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
    const box = await draw(createElement(StaffShell, { dict: dictionary("en"), groups, locale: "en-GB", environment: "test" } as ComponentProps<typeof StaffShell>));
    const links = [...box.querySelectorAll("nav a")];
    return { names: links.map((a) => a.textContent), current: links.filter((a) => a.getAttribute("aria-current")).map((a) => a.textContent) };
  };

  it("Today is first for both groups and marked on its own page only", async () => {
    expect(await menu("/staff", BOTH)).toEqual({ names: ["Today", "Ops releases", "Assistant", "Support access"], current: ["Today"] });
    expect(await menu("/staff/ops", ["crm-ops"])).toMatchObject({ current: ["Ops releases"] });
    expect(await menu(`/staff/support/${ID}`, ["crm-support"])).toEqual({ names: ["Today", "Support access"], current: ["Support access"] });
  });

  it("the staff BFF lets either group read it, and the board's view only when the API knows it", () => {
    const route = matchStaffBff("GET", "today")!;
    expect([["crm-ops"], ["crm-support"], ["cis-admin"]].map((g) => groupAllowed(route, g))).toEqual([true, true, false]);
    expect([matchStaffBff("POST", "today"), matchStaffBff("GET", "today/x")]).toEqual([null, null]);
    const query = (sub: string, q: string) => allowedQuery(sub, new URLSearchParams(q)).toString();
    expect(query("ops-releases", "view=missing&x=1")).toBe("view=missing");
    expect(query("ops-releases", "view=all")).toBe("");
    expect(query("today", "view=missing&days=3")).toBe("");
  });
});

describe("what a row opens", () => {
  const board = (over: Partial<Board>) =>
    createElement(OpsBoard, {
      board: { items: [], horizon_days: 60, incident_admin_url: null, window_choices: [30, 60], past_days: 14, t21_days: 21, ...over },
      days: 60, lang: "en", locale: "en-GB",
    });

  it("a view of the board names its filter from the answer and offers the whole board instead of the window", async () => {
    let box = await draw(board({ view: "missing" }));
    expect(byTest(box, "staff-ops-view")!.textContent).toBe("Showing only trips that leave within 21 days with traveller details missing. Show all");
    expect(byTest(box, "staff-ops-view")!.querySelector("a")!.getAttribute("href")).toBe("/staff/ops");
    expect(box.innerHTML).not.toContain("Departing within");
    expect(byTest(box, "staff-ops-past")).toBeNull();
    box = await draw(board({ view: "withdrawn" }));
    expect(byTest(box, "staff-ops-view")!.textContent).toContain("withdrawn in the last 14 days");
    box = await draw(board({}));
    expect(byTest(box, "staff-ops-view")).toBeNull();
    expect(box.innerHTML).toContain("Departing within");
  });

  it("the extra nights section comes into view when the link names it, and only then", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    await draw(createElement(AnchorSection, { id: "extra-nights" } as ComponentProps<typeof AnchorSection>, "x"));
    expect(scroll).not.toHaveBeenCalled();
    window.location.hash = "#extra-nights";
    await draw(createElement(AnchorSection, { id: "extra-nights" } as ComponentProps<typeof AnchorSection>, "x"));
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it("support access says which agencies nobody has started on, only when the API says so", async () => {
    const agency = (agency_name: string, started?: boolean): GrantedAgency =>
      ({ tenant_id: agency_name, agency_name, expires_at: "2031-03-05T02:00:00Z", show_identity: false, in_use: false, mine: false, started });
    const agencies = [agency("Brackenford Trails", true), agency("Quillfeather Travel", false), agency("Tidewater Journeys")];
    const box = await draw(createElement(SupportStart, { agencies, lang: "en", locale: "en-GB" }));
    const rows = [...box.querySelectorAll('[data-testid="staff-support-agency"]')];
    expect(rows.map((r) => r.querySelector("strong")!.textContent)).toEqual(["Quillfeather Travel", "Brackenford Trails", "Tidewater Journeys"]);
    expect(rows.map((r) => r.textContent!.includes("Not started"))).toEqual([true, false, false]);
  });

  it("the caller's live emergency sessions are listed before an agency is picked", async () => {
    const agency = (tenant_id: string, agency_name: string, my_session_expires_at: string | null): BreakglassAgency =>
      ({ tenant_id, agency_name, agency_status: "active", my_session_expires_at });
    const props = { minutes: null, lang: "en" as const, locale: "en-GB" as const };
    let box = await draw(createElement(BreakglassStart, { ...props, agencies: [agency("t1", "Brackenford Trails", null), agency(ID, "Quillfeather Travel", "2031-03-04T03:00:00Z")] }));
    const mine = byTest(box, "staff-breakglass-mine")!;
    expect(mine.querySelectorAll("li")).toHaveLength(1);
    expect(mine.textContent).toContain("Quillfeather Travel");
    expect(mine.querySelector("a")!.getAttribute("href")).toBe(`/staff/support/${ID}`);
    box = await draw(createElement(BreakglassStart, { ...props, agencies: [agency("t1", "Brackenford Trails", null)] }));
    expect(byTest(box, "staff-breakglass-mine")).toBeNull();
  });
});
