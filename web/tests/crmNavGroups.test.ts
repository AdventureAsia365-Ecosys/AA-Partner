// @vitest-environment jsdom
// S264 — the CRM sidebar groups fold (kit core NavGroup + useNavGroups; AA-1450: the one agency scope "agency"). On /payments the Money group
// (current page) is open and CRM / Grow are folded; Home and Settings have no header and stay open; unfolding a group
// stores the choice in localStorage `aa_nav_groups:agency`; folding the active group hides its links on this page.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/payments",
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}));
vi.mock("@/components/BellMenu", () => ({ BellMenu: () => null }));
vi.mock("@/components/LocaleSwitch", () => ({ LocaleSwitch: () => null }));

import { CrmShell, type ShellProps } from "@/app/_kit/local/CrmShell";
import { dictionary } from "@/lib/i18n";
import { crmApps, type AddOnState } from "@/lib/apps";
import { CRM_ADD_ONS_PATH } from "@/lib/addOns";

// The shell with `children` passed as the third createElement argument (react/no-children-prop).
const Shell = CrmShell as unknown as React.FC<Omit<ShellProps, "children"> & { children?: React.ReactNode }>;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has no matchMedia (the theme button reads prefers-color-scheme).
window.matchMedia ??= ((query: string) => ({
  matches: false, media: query, onchange: null,
  addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const roots: Root[] = [];
beforeEach(() => window.localStorage.clear());
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
});

async function mount(
  contentStudioHref: string | null = "/studio",
  role: "owner" | "agent" = "owner",
  opts: { planner?: AddOnState; studioOffer?: boolean } = {},
) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    const root = createRoot(container);
    roots.push(root);
    root.render(
      createElement(
        Shell,
        {
          dict: dictionary("en"),
          role,
          agencyName: "Lantern Bay Travel",
          agencyCount: 1,
          contentStudioHref,
          apps: crmApps(contentStudioHref, role, opts),
          locale: "en-AU",
          syntheticBadge: false,
        },
        createElement("p", null, "page"),
      ),
    );
  });
  const q = (sel: string) => container.querySelector<HTMLElement>(sel);
  return { container, q };
}

const toggle = (q: (s: string) => HTMLElement | null, group: string) => q(`[data-testid=crm-nav-group-${group}-toggle]`);
const region = (q: (s: string) => HTMLElement | null, group: string) =>
  q(`[data-testid=crm-nav-group-${group}] [role=group]`);

describe("CRM sidebar groups", () => {
  it("opens the current page group and folds the others", async () => {
    const { q } = await mount();
    expect(toggle(q, "money")?.getAttribute("aria-expanded")).toBe("true");
    expect(region(q, "money")?.hidden).toBe(false);
    for (const g of ["crm", "grow", "studio"]) {
      expect(toggle(q, g)?.getAttribute("aria-expanded")).toBe("false");
      expect(region(q, g)?.hidden).toBe(true);
    }
    // Home and Settings: no header, always open.
    expect(toggle(q, "home")).toBeNull();
    expect(toggle(q, "settings")).toBeNull();
    expect(region(q, "settings")?.hidden).toBe(false);
    // aria-controls points at the items element.
    const id = toggle(q, "crm")?.getAttribute("aria-controls");
    expect(id && document.getElementById(id)).toBe(region(q, "crm"));
  });

  it("unfolds a group on click and stores the choice", async () => {
    const { q } = await mount();
    await act(async () => toggle(q, "grow")!.click());
    expect(toggle(q, "grow")?.getAttribute("aria-expanded")).toBe("true");
    expect(region(q, "grow")?.hidden).toBe(false);
    expect(window.localStorage.getItem("aa_nav_groups:agency")).toBe("grow=open");
  });

  it("restores a stored open group and lets the user fold the active one", async () => {
    window.localStorage.setItem("aa_nav_groups:agency", "crm=open");
    const { q } = await mount();
    expect(toggle(q, "crm")?.getAttribute("aria-expanded")).toBe("true");
    await act(async () => toggle(q, "money")!.click());
    expect(toggle(q, "money")?.getAttribute("aria-expanded")).toBe("false");
    expect(region(q, "money")?.hidden).toBe(true);
    expect(toggle(q, "money")?.getAttribute("data-active")).toBe("true");
    expect(window.localStorage.getItem("aa_nav_groups:agency")).toBe("crm=open,money=closed");
  });
});

// AA-1036 (root ADR 0019 d7): the Content studio group is the app switcher.
describe("CRM app switcher", () => {
  it("lists the Content studio and the Trip planner as an add-on to request", async () => {
    const { q } = await mount();
    expect(q("[data-testid=crm-studio-link]")?.getAttribute("href")).toBe("/studio");
    const planner = q("[data-testid=crm-app-planner]");
    expect(planner?.getAttribute("href")).toBe(CRM_ADD_ONS_PATH); // the CRM's own Add-ons page (S269)
    expect(planner?.getAttribute("data-app-state")).toBe("request");
    expect(planner?.textContent).toContain("Trip planner: request add-on");
    expect(q("[data-testid=crm-nav-group-studio-toggle]")?.textContent).toContain("Apps");
  });

  it("keeps the Trip planner for a CRM-only owner: the CRM's own Add-ons page (S269 live gap)", async () => {
    const { q } = await mount(null);
    expect(q("[data-testid=crm-studio-link]")).toBeNull();
    expect(q("[data-testid=crm-app-planner]")?.getAttribute("href")).toBe(CRM_ADD_ONS_PATH); // never the studio
    expect(q("[data-testid=crm-nav-group-studio-toggle]")?.textContent).toContain("Apps");
  });

  it("hides the group for a member who is not the owner and has no Content studio", async () => {
    const { q } = await mount(null, "agent");
    expect(q("[data-testid=crm-studio-link]")).toBeNull();
    expect(q("[data-testid=crm-app-planner]")).toBeNull();
    expect(q("[data-testid=crm-nav-group-studio-toggle]")).toBeNull();
  });

  // AA-1450 (S316 live check): the Trip planner showed "request" although the studio said "on" for the same agency.
  it("shows the Trip planner's real add-on state, as the studio does", async () => {
    const on = await mount("/studio", "owner", { planner: "active" });
    expect(on.q("[data-testid=crm-app-planner]")?.getAttribute("data-app-state")).toBe("active");
    expect(on.q("[data-testid=crm-app-planner]")?.textContent).toContain("Trip planner: on");
    document.body.innerHTML = "";
    const asked = await mount("/studio", "owner", { planner: "requested" });
    expect(asked.q("[data-testid=crm-app-planner]")?.getAttribute("data-app-state")).toBe("requested");
    expect(asked.q("[data-testid=crm-app-planner]")?.getAttribute("href")).toBe(CRM_ADD_ONS_PATH);
  });

  // AA-1450 (S316 live check): the CRM offers the Content studio as the studio offers the CRM.
  it("offers the Content studio to a member CIS says cannot open it", async () => {
    const { q } = await mount(null, "agent", { studioOffer: true });
    expect(q("[data-testid=crm-studio-link]")).toBeNull();
    const offer = q("[data-testid=crm-app-content]");
    expect(offer?.getAttribute("href")).toBe(CRM_ADD_ONS_PATH);
    expect(offer?.getAttribute("data-app-state")).toBe("request");
    expect(offer?.textContent).toContain("Content studio: request add-on");
    expect(q("[data-testid=crm-nav-group-studio-toggle]")?.textContent).toContain("Apps");
  });

  it("an agent with the studio sees the studio link only", async () => {
    const { q } = await mount("/studio", "agent");
    expect(q("[data-testid=crm-studio-link]")?.getAttribute("href")).toBe("/studio");
    expect(q("[data-testid=crm-app-planner]")).toBeNull();
  });
});

// AA-1450: one menu for the agency: a CRM page also lists the studio groups when the person may open the studio.
describe("one agency menu on a CRM page", () => {
  it("lists the studio groups as plain links for a person with the studio", async () => {
    const { q } = await mount("/portal/dashboard", "agent");
    expect(q("[data-testid=portal-nav-group-tours]")).not.toBeNull();
    const overview = q("[data-testid=portal-nav-group-overview] a[href='/portal/dashboard']");
    expect(overview).not.toBeNull();
    expect(q("[data-testid=crm-sidebar]")?.getAttribute("data-crm")).toBe("sidebar");
  });

  it("lists no studio group for a CRM-only member", async () => {
    const { q } = await mount(null, "agent");
    expect(q("[data-testid=portal-nav-group-overview]")).toBeNull();
    expect(q("[data-testid=portal-nav-group-tours]")).toBeNull();
    expect(q("[data-testid=crm-nav-group-crm]")).not.toBeNull();
    expect(q("[data-testid=crm-agency]")?.textContent).toContain("Lantern Bay Travel");
  });
});
