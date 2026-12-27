// AA-1395 (root ADR 0025 decision 8, Jira PR-38): the agency Today on Home — the role strip per role, the studio rows,
// "What you sell" with AA prices (or without, when the owner turned them off), the owner's switch, and the AA prices
// page for the assistant. Invented names and values only.
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  catalogTours,
  crmQueues,
  sellState,
  sellTours,
  stripOf,
  stripTitle,
  studioQueues,
  type TodayRow,
  type TodayView,
} from "@/lib/agencyToday";
import { readStudioPieces } from "@/lib/agencyTodayStudio";
import { downloadsAaTariff, seesAaTariff } from "@/lib/aaTariff";
import { BFF_ROUTES, matchBff, SERVER_ONLY_ROUTES } from "@/lib/bff";
import { MESSAGES } from "@/lib/i18n";
import { toTariffView } from "@/lib/studio/aaPrices";
import { tariffItem } from "./aaTariffFixture";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }), usePathname: () => "/home" }));
const { AgencyToday } = await import("@/components/home/AgencyToday");
const { SettingsPage } = await import("@/app/_kit");
const { AaPricesSwitch } = await import("@/components/team/AaPricesSwitch");

const WEB = path.resolve(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(WEB, rel), "utf8");

const row = (id: string, band: string, count: number, over: Partial<TodayRow> = {}): TodayRow => ({
  id, kind: "queue", band, count, href: "/pipeline", oldest_at: null, due_at: null, ...over,
});

const COMMON = [
  row("tasks_overdue", "late", 2, { href: "/tasks", due_at: "2031-03-03T01:00:00+00:00" }),
  row("tasks_today", "due_today", 1, { href: "/tasks" }),
  row("replied", "do", 3, { href: "/pipeline?waiting_on=agency" }),
];
const VIEWS: Record<string, TodayView> = {
  owner: {
    contract: "crm.today.v1", generated_at: "2031-03-04T02:00:00+00:00", role: "owner", strip: "owner",
    rows: [
      ...COMMON,
      row("planner_leads", "do", 4),
      row("approvals.discount", "decide", 1),
      row("approvals.refund", "decide", 0, { href: "/payments" }),
      row("aa.holds", "due_today", 2, { href: "/aa-bookings", due_at: "2031-03-04T10:00:00+00:00" }),
      row("aa.final_price", "watch", 1, { href: "/aa-bookings" }),
      row("money.overdue", "late", 5, { href: "/payments", due_at: "2031-02-20" }),
      row("money.aa_invoices", "late", 0, { href: "/aa-bookings" }),
    ],
  },
  agent: {
    contract: "crm.today.v1", generated_at: "2031-03-04T02:00:00+00:00", role: "agent", strip: "consultant",
    rows: [
      ...COMMON,
      row("my_trips.inquiry", "do", 0, { href: "/pipeline?owner=me" }),
      row("my_trips.qualifying", "do", 1, { href: "/pipeline?owner=me" }),
      row("my_trips.proposal", "do", 2, { href: "/pipeline?owner=me" }),
      row("my_trips.booked", "watch", 3, { href: "/pipeline?owner=me" }),
      row("my_trips.pre_departure", "watch", 0, { href: "/pipeline?owner=me" }),
      row("planner_leads", "do", 4),
    ],
  },
  assistant: {
    contract: "crm.today.v1", generated_at: "2031-03-04T02:00:00+00:00", role: "assistant", strip: "reader", rows: COMMON,
  },
};

describe("the strip by role", () => {
  it("maps roles to strips, also without an API answer", () => {
    expect([stripOf("owner"), stripOf("agent"), stripOf("assistant"), stripOf(null)]).toEqual(["owner", "consultant", "reader", "reader"]);
    expect(stripTitle("consultant", "en")).toBe("Today · Consultant");
    expect(stripTitle("reader", "en")).toBe("Today · Assistant");
    expect(stripTitle("reader", "vi")).toBe("Hôm nay · Trợ lý");
  });

  it("the assistant's note says only AA tours and prices are read only (the matrix gives them the rest of their CRM work)", () => {
    for (const lang of ["en", "vi"] as const) {
      expect(stripTitle("reader", lang)).not.toMatch(/read only|chỉ xem/i);
    }
    expect(MESSAGES.en["today.readOnly"]).toMatch(/^AA tours and prices are read only for you\./);
    expect(MESSAGES.en["today.readOnly"]).not.toMatch(/trips/i);
    expect(MESSAGES.vi["today.readOnly"]).toMatch(/^Tour và giá AA chỉ để bạn xem\./);
  });

  it("words every row the API sends, in both languages (api/app/today.py)", () => {
    const api = read("../api/app/today.py");
    const ids = [...api.matchAll(/queue\(\s*"([a-z_.]+)"/g)].map((m) => m[1]);
    const stages = [...api.matchAll(/\("([a-z_]+)", "(?:do|watch)"\)/g)].map((m) => `my_trips.${m[1]}`);
    expect(ids.length).toBeGreaterThanOrEqual(10);
    expect(stages).toHaveLength(5);
    for (const id of [...ids, ...stages, "studio.ready", "studio.readyView", "studio.writing"]) {
      for (const lang of ["en", "vi"] as const) {
        expect(MESSAGES[lang][`today.row.${id}` as keyof (typeof MESSAGES)["en"]], `${lang} ${id}`).toBeTruthy();
      }
    }
  });

  it("the owner sees approvals, AA events, money at risk and leads; a watch row is never in the total", () => {
    const rows = crmQueues(VIEWS.owner, "en");
    const labels = rows.map((r) => r.label);
    expect(labels).toEqual(expect.arrayContaining([
      "Discounts to approve", "Refunds to decide", "AA holds expiring", "AA final prices changed", "Client payments overdue",
      "AA invoices overdue", "New Trip planner leads",
    ]));
    const final = rows.find((r) => r.id === "crm:aa.final_price");
    expect(final?.countsTowardTotal).toBe(false);
    expect(rows.find((r) => r.id === "crm:aa.holds")).toMatchObject({ band: "due_today", count: 2, href: "/aa-bookings" });
  });

  it("the consultant sees their trips by next step; the assistant only their own work", () => {
    expect(crmQueues(VIEWS.agent, "en").map((r) => r.label)).toEqual(expect.arrayContaining([
      "My trips: new inquiries", "My trips: proposal out", "My trips: booked", "Clients who replied",
    ]));
    expect(crmQueues(VIEWS.assistant, "en").map((r) => r.id)).toEqual(["crm:tasks_overdue", "crm:tasks_today", "crm:replied"]);
  });

  it("an unknown band or row from a newer API still shows", () => {
    const [r] = crmQueues({ ...VIEWS.assistant, rows: [row("new.thing", "someday", 1)] }, "en");
    expect([r.band, r.label]).toEqual(["waiting", "Other work"]);
    expect(crmQueues(null, "en")).toEqual([]);
  });

  for (const role of ["owner", "agent", "assistant"] as const) {
    it(`renders the ${role}'s strip (kit Needs you now, with the right title)`, () => {
      const html = renderToStaticMarkup(createElement(AgencyToday, {
        view: VIEWS[role], role, lang: "en", locale: "en-AU", studioSeat: false, tenantId: "t-1", builtAt: Date.parse("2031-03-04T02:00:00Z"),
      }));
      expect(html).toContain(`data-strip="${VIEWS[role].strip}"`);
      expect(html).toContain(stripTitle(VIEWS[role].strip, "en"));
      expect(html).toContain('data-testid="agency-today-strip"');
      expect(html.includes('data-testid="agency-today-read-only"')).toBe(role === "assistant");
      expect(html).not.toMatch(/\$|USD|₫/); // counts and links only
    });
  }

  it("a failed Today read keeps the strip with the CRM source in error, never an all clear", () => {
    const html = renderToStaticMarkup(createElement(AgencyToday, {
      view: null, role: "agent", lang: "en", locale: "en-AU", studioSeat: false, tenantId: "t-1", builtAt: Date.parse("2031-03-04T02:00:00Z"),
    }));
    expect(html).toContain('data-strip="consultant"');
    expect(html).not.toContain('data-kit-needs-empty="all-clear"');
  });
});

describe("studio rows for a member with a studio seat", () => {
  it("counts pieces ready to review and publish (do) and pieces being written (watch), never published ones", () => {
    const rows = studioQueues([
      { ready_state: "ready", created_at: "2031-03-02T00:00:00Z" },
      { ready_state: "ready", created_at: "2031-03-01T00:00:00Z" },
      { ready_state: "ready", published_at: "2031-03-03T00:00:00Z" },
      { ready_state: "in_progress" },
      { ready_state: "not_ready" },
    ], "en");
    expect(rows.map((r) => [r.id, r.band, r.count, r.href])).toEqual([
      ["studio:ready", "do", 2, "/portal/content"],
      ["studio:writing", "watch", 1, "/portal/content"],
    ]);
    expect(rows[0]).toMatchObject({ oldestAt: "2031-03-01T00:00:00Z", label: "Content ready to review and publish" });
    expect(rows[0].countsTowardTotal).not.toBe(false);
    expect(studioQueues(null, "en")).toEqual([]);
  });

  it("the studio owner and editors review and publish; a viewer (or an unknown role) only watches, outside the total", () => {
    const pieces = [{ ready_state: "ready" }, { ready_state: "ready" }, { ready_state: "in_progress" }];
    for (const role of ["owner", "editor", null]) {
      const [ready] = studioQueues(pieces, "en", role);
      expect([ready.band, ready.label, ready.countsTowardTotal]).toEqual(["do", "Content ready to review and publish", undefined]);
    }
    for (const role of ["viewer", "someday-role"]) {
      const rows = studioQueues(pieces, "en", role);
      expect(rows.map((r) => [r.id, r.band, r.count, r.countsTowardTotal])).toEqual([
        ["studio:ready", "watch", 2, false],
        ["studio:writing", "watch", 1, false],
      ]);
      expect(rows[0].label).toBe("Content waiting for review");
      expect(rows.some((r) => r.band !== "watch" || /publish/i.test(r.label))).toBe(false);
    }
    expect(studioQueues(pieces, "vi", "viewer")[0].label).toBe("Nội dung chờ duyệt");
  });

  it("reads the pieces of this agency's studio only, and a failure is null", async () => {
    const answers: Record<string, unknown> = {
      "/api/tenant/me": { tenant_id: "agency-a", content_studio_role: "viewer" },
      "/api/tenant/v1/content-writing/reviews": { data: [{ ready_state: "ready" }] },
    };
    const ok = (async (url: string) => new Response(JSON.stringify(answers[url]), { status: 200 })) as unknown as typeof fetch;
    expect(await readStudioPieces("agency-a", ok)).toEqual({ pieces: [{ ready_state: "ready" }], role: "viewer" });
    expect(await readStudioPieces("agency-b", ok)).toEqual({ pieces: [], role: "viewer" });
    const noRole = (async (url: string) => new Response(JSON.stringify(
      url === "/api/tenant/me" ? { tenant_id: "agency-a" } : answers[url],
    ), { status: 200 })) as unknown as typeof fetch;
    expect(await readStudioPieces("agency-a", noRole)).toEqual({ pieces: [{ ready_state: "ready" }], role: null });
    const down = (async () => new Response("{}", { status: 503 })) as unknown as typeof fetch;
    expect(await readStudioPieces("agency-a", down)).toBeNull();
  });
});

describe("What you sell", () => {
  const items = [
    tariffItem({ source_id: "t-1", title: "Invented River Ramble", b2b_price_per_person: { amount: "388.00", currency: "USD" }, rrp_per_person: { amount: "500.00", currency: "USD" } }),
    tariffItem({ source_id: "t-1", title: "Invented River Ramble", b2b_price_per_person: { amount: "352.00", currency: "USD" }, rrp_per_person: { amount: "460.00", currency: "USD" } }),
    tariffItem({ source_id: "t-2", title: "Made-up Hill Walk", availability: "on_request" }),
  ];

  it("groups the tariff by tour with the lowest AA price and RRP per person", () => {
    const tours = sellTours(items);
    expect(tours.map((t) => [t.sourceId, t.from?.amount, t.rrp?.amount, t.onRequest])).toEqual([
      ["t-1", "352.00", "460.00", false],
      ["t-2", items[2].b2b_price_per_person?.amount, items[2].rrp_per_person?.amount, true],
    ]);
    expect(sellTours(items, 1)).toHaveLength(1);
  });

  it("reads the assistant's agency_* prices as the same tours", () => {
    const body = {
      currency: "USD", priced_on: "2031-01-05", tier_code: null, truncated: false,
      items: [{ ...tariffItem({ source_id: "t-9" }), b2b_price_per_person: undefined, agency_price_per_person: { amount: "210.00", currency: "USD" } }],
    };
    const view = toTariffView(JSON.parse(JSON.stringify(body)));
    expect(sellTours(view?.items ?? [])[0].from).toEqual({ amount: "210.00", currency: "USD" });
  });

  it("shows prices, or the tours with the reason (switch off, AA down), or an error", () => {
    const catalog = [{ source_id: "c-1", title: "Invented Lake Loop", country_code: "VN", duration_days: 6 }];
    expect(sellState({ seesPrices: true, tariff: items, catalog: null }).kind).toBe("prices");
    expect(sellState({ seesPrices: false, tariff: null, catalog })).toEqual({ kind: "tours", why: "prices_off", tours: catalogTours(catalog) });
    expect(sellState({ seesPrices: true, tariff: null, catalog })).toMatchObject({ kind: "tours", why: "prices_unavailable" });
    expect(sellState({ seesPrices: true, tariff: null, catalog: null })).toEqual({ kind: "error" });
    expect(catalogTours(catalog)[0]).toMatchObject({ from: null, rrp: null, country: "VN", days: 6 });
  });

  it("the component never asks for the catalogue when the prices were read, and maps agency_* keys", () => {
    const src = read("components/home/WhatYouSell.tsx");
    expect(src).toContain("seesPrices && tariff ? null : await readCatalog");
    expect(src).toContain("toTariffView(res.data)");
  });
});

describe("who reads AA prices on the web", () => {
  it("the assistant sees AA prices by /me (the owner's switch) and never downloads the CSV", () => {
    const assistantOn = { member_role: "assistant" as const, permissions: { aa_tariff_view: true, aa_tariff_download: false } };
    const assistantOff = { member_role: "assistant" as const, permissions: { aa_tariff_view: false, aa_tariff_download: false } };
    expect([seesAaTariff(assistantOn), downloadsAaTariff(assistantOn)]).toEqual([true, false]);
    expect(seesAaTariff(assistantOff)).toBe(false);
    // An older API (no answer): the matrix's owner and agent.
    expect(downloadsAaTariff({ member_role: "agent" })).toBe(true);
    expect(downloadsAaTariff({ member_role: "assistant" })).toBe(false);
  });

  it("the AA prices page hides the CSV button by the download answer and maps the assistant's agency_* prices", () => {
    const page = read("app/(crm)/aa-tariff/page.tsx");
    expect(page).toContain("download={downloadsAaTariff(ctx.me)}");
    expect(page).toContain("toTariffView(read.data)");
  });

  it("the Today and switch reads are server-only; only the owner's save goes through /bff", () => {
    expect(matchBff("GET", "today", SERVER_ONLY_ROUTES)?.card).toBe("AA-1395");
    expect(matchBff("GET", "today", BFF_ROUTES)).toBeNull();
    expect(matchBff("GET", "settings/aa-prices", SERVER_ONLY_ROUTES)?.card).toBe("AA-1395");
    expect(matchBff("PUT", "settings/aa-prices", BFF_ROUTES)?.card).toBe("AA-1395");
    expect(matchBff("GET", "settings/aa-prices", BFF_ROUTES)).toBeNull();
  });
});

const onPage = (children: React.ReactNode) => createElement(SettingsPage, null, children); // its Save is the page's (AA-1238)

describe("the owner's switch (Settings > Team)", () => {
  it("renders on or off with its help, and no Save before it changes", () => {
    const on = renderToStaticMarkup(onPage(createElement(AaPricesSwitch, { on: true, lang: "en" })));
    expect(on).toContain("Show AA prices to every member");
    expect(on).toMatch(/data-testid="aa-prices-setting-on"[^>]*checked=""|checked=""[^>]*data-testid="aa-prices-setting-on"/);
    expect(on).toContain("Your margin and commission are never shown to them.");
    const off = renderToStaticMarkup(onPage(createElement(AaPricesSwitch, { on: false, lang: "vi" })));
    expect(off).toContain("Cho mọi thành viên xem giá AA");
  });

  it("the Team page shows it to the owner only (the page is owner-only)", () => {
    const page = read("app/(crm)/settings/team/page.tsx");
    expect(page.indexOf('ctx.role !== "owner"')).toBeLessThan(page.indexOf("<AaPricesSwitch"));
  });
});

describe("Home is the agency Today", () => {
  it("the strip first, then What you sell (streamed), then the KPIs", () => {
    const page = read("app/(crm)/page.tsx");
    const strip = page.indexOf("<AgencyToday");
    const sell = page.indexOf("<WhatYouSell ");
    const kpis = page.indexOf("<AgendaTiles");
    expect(strip).toBeGreaterThan(-1);
    expect(strip).toBeLessThan(sell);
    expect(sell).toBeLessThan(kpis);
    expect(page).toContain("<Suspense fallback={<WhatYouSellLoading");
    expect(page).toContain('gridTemplateColumns: "minmax(0, 1fr)"'); // one column on a 390 px phone
  });
});
