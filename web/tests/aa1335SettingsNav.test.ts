// @vitest-environment jsdom
// AA-1335: the two-pane settings. One list (lib/settingsNav.ts) draws the sub-nav and the /settings index with the same
// role and plan rules; the sub-nav marks the open page and folds into one button; the four pages Settings > Payments
// became read only what they show, a failed read says so under its own title, another role calls no API; the old address
// still opens a page. Invented agency data only.
import { existsSync } from "node:fs";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MESSAGES } from "@/lib/i18n";
import type { Role } from "@/lib/nav";
import { currentEntry, onboardingHref, PAYMENTS_PAGES, settingsGroups } from "@/lib/settingsNav";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const state = vi.hoisted(() => ({
  role: "owner" as "owner" | "agent" | "assistant" | "viewer",
  pathname: "/settings",
  reads: [] as string[],
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => state.pathname,
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock("@/lib/crmContext", () => ({
  crmContext: async () => ({ apiDown: false, lang: "en", locale: "en-AU", role: state.role, cfg: {}, me: { tenant_id: "t-1", display_name: "Tarn Travel", role: state.role } }),
}));
vi.mock("@/lib/serverContext", () => ({ serverContext: async () => ({ session: { at: "x", tid: "t" } }) }));
vi.mock("@/lib/planServer", () => ({ agencyPlanHref: async () => "/portal/plan" }));
vi.mock("@/lib/crmApi", () => ({
  crmCall: async (_cfg: unknown, _session: unknown, _method: string, p: string) => {
    state.reads.push(p);
    return { ok: false, status: 503, detail: "down" };
  },
}));
const { SettingsNav } = await import("@/components/settings/SettingsNav");
const SettingsLayout = (await import("@/app/(crm)/settings/layout")).default;
const SettingsIndex = (await import("@/app/(crm)/settings/page")).default;

const EN = MESSAGES.en;
const roots: Root[] = [];
beforeEach(() => {
  state.role = "owner";
  state.pathname = "/settings";
  state.reads = [];
});
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
});
async function mount(element: React.ReactNode): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    const root = createRoot(container);
    roots.push(root);
    root.render(element);
  });
  return container;
}
const viewer = (role: Role) => ({ role, aaTariff: role !== "assistant", planHref: role === "owner" ? "/portal/plan" : null });
const hrefs = (role: Role) => settingsGroups(viewer(role)).flatMap((g) => g.open.map((e) => e.href));

describe("the list of settings pages", () => {
  it("has the six groups for the owner, every /settings link a page that exists, no address twice", () => {
    const groups = settingsGroups(viewer("owner"));
    expect(groups.map((g) => g.key)).toEqual(["agency", "channels", "money", "trips", "data", "ai"]);
    expect(groups.flatMap((g) => g.locked)).toEqual([]);
    const all = hrefs("owner");
    expect(new Set(all).size).toBe(all.length);
    for (const href of all.filter((h) => h.startsWith("/settings/"))) {
      expect(existsSync(path.join(process.cwd(), "app/(crm)", href, "page.tsx")), href).toBe(true);
    }
    for (const href of Object.values(PAYMENTS_PAGES)) expect(all).toContain(href);
  });

  it("gives another role no link to an owner's page, only its name", () => {
    for (const role of ["agent", "assistant"] as const) {
      const open = hrefs(role);
      for (const href of ["/settings/team", "/settings/pricing", "/settings/import", "/settings/access-log", ...Object.values(PAYMENTS_PAGES)]) {
        expect(open, `${role} ${href}`).not.toContain(href);
      }
      expect(settingsGroups(viewer(role)).find((g) => g.key === "money")?.locked).toContain("moneySettings.currency.title");
    }
    expect(hrefs("agent")).toContain("/settings/add-ons/trip-planner");
    expect(hrefs("assistant")).not.toContain("/settings/add-ons/trip-planner");
  });

  it("knows the open page: the longest address, null on the index", () => {
    const all = hrefs("owner");
    expect(currentEntry(all, "/settings")).toBeNull();
    expect(currentEntry(all, "/settings/add-ons")).toBe("/settings/add-ons");
    expect(currentEntry(all, "/settings/add-ons/trip-planner")).toBe("/settings/add-ons/trip-planner");
    expect(currentEntry(all, "/settings/payments/prices")).toBe(PAYMENTS_PAGES.prices);
  });

  it("sends the onboarding step on deposits to the payment schedule, the others where the API says", () => {
    expect(onboardingHref({ key: "deposit_rules", href: "/settings/payments" })).toBe(PAYMENTS_PAGES.invoices);
    expect(onboardingHref({ key: "payments", href: "/settings/payments" })).toBe("/settings/payments");
    expect(onboardingHref({ key: "connect_mailbox", href: "/settings/mailbox" })).toBe("/settings/mailbox");
  });
});

describe("the sub-nav", () => {
  const GROUPS = [
    { key: "money", label: "Money", links: [{ key: "currency", label: "Currency", href: PAYMENTS_PAGES.currency }, { key: "methods", label: "How clients pay", href: PAYMENTS_PAGES.methods }] },
  ];
  const nav = () => createElement(SettingsNav, { groups: GROUPS, label: "Settings pages", menuLabel: "All settings", menuOnLabel: "Settings: {page}" });

  it("marks the open page, and only it, with aria-current", async () => {
    state.pathname = PAYMENTS_PAGES.methods;
    const box = await mount(nav());
    const current = box.querySelectorAll('[aria-current="page"]');
    expect([...current].map((a) => a.getAttribute("href"))).toEqual([PAYMENTS_PAGES.methods]);
    expect(box.querySelector('[data-testid="settings-nav-toggle"]')?.textContent).toContain("Settings: How clients pay");
  });

  it("folds into one button that says whether the list is open", async () => {
    const box = await mount(nav());
    const toggle = box.querySelector<HTMLButtonElement>('[data-testid="settings-nav-toggle"]')!;
    expect(toggle.textContent).toContain("All settings");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(box.querySelector("nav")?.hasAttribute("data-open")).toBe(false);
    await act(async () => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(box.querySelector("nav")?.getAttribute("data-open")).toBe("true");
    expect(document.getElementById(toggle.getAttribute("aria-controls")!)).not.toBeNull();
  });
});

describe("the settings layout and index", () => {
  it("show an agent the same links, and the owner's pages by name with the lock note", async () => {
    state.role = "agent";
    const side = renderToString(await SettingsLayout({ children: null }));
    const index = renderToString(await SettingsIndex());
    const links = (html: string) => [...html.matchAll(/href="(\/[^"]+)"/g)].map((m) => m[1]);
    expect(links(index)).toEqual(links(side));
    expect(links(index)).not.toContain(PAYMENTS_PAGES.currency);
    expect(index).toContain('data-testid="settings-money-locked"');
    expect(index).toContain(EN["moneySettings.currency.title"]);
    expect(index).toContain(EN["role.agent"]);
  });
});

describe("the four money pages", () => {
  const PAGES = [
    ["currency", ["settings/payments", "fx/overrides"]],
    ["methods", null],
    ["invoices", ["settings/invoices", "settings/payment-schedule"]],
    ["prices", ["settings/retail-markup", "settings/planner-prices"]],
  ] as const;
  const open = async (name: string) => {
    const mod = (await import(`../app/(crm)/settings/payments/${name}/page.tsx`)) as { default: () => Promise<React.ReactNode> };
    return renderToString(await mod.default());
  };

  it("read only what they show, and a failed read says so under its own title", async () => {
    const seen: string[] = [];
    for (const [name, reads] of PAGES) {
      state.reads = [];
      const html = await open(name);
      if (reads) expect(state.reads, name).toEqual(reads);
      expect(state.reads.length, name).toBeGreaterThan(1);
      seen.push(...state.reads);
      expect(html, name).toContain(`data-testid="crm-settings-${name}"`);
      expect(html, name).toMatch(/-unavailable"/);
      expect(html, name).toContain(EN["payments.unavailable"]);
    }
    expect(new Set(seen).size).toBe(seen.length); // no read is made by two pages
  });

  it("call no API for another role: the lock note only", async () => {
    state.role = "agent";
    for (const [name] of PAGES) {
      const html = await open(name);
      expect(html).toContain(`data-testid="${name}-owner-only"`);
      expect(html).not.toContain("-unavailable");
    }
    expect(state.reads).toEqual([]);
  });

  it("keep the old address working", async () => {
    const old = (await import("@/app/(crm)/settings/payments/page")).default;
    expect(() => old()).toThrow(`redirect ${PAYMENTS_PAGES.methods}`);
  });
});
