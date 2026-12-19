// @vitest-environment jsdom
// AA-1450 (S316 live check of Partner #575): axe reported a critical aria-required-children on the open account menu:
// role="menu" held the agency line, the language select and the legal links next to its menu items. The menu now holds
// its actions only (each a menuitem); the rest sits beside it in a plain panel. This test opens the menu on a CRM page
// (the studio renders the same AgencyTopbar) and checks the rule axe applies: every owned element of a menu is a
// menuitem, and no other control or text block sits inside it. The signed visual run (e2e/visual/visual.spec.ts) runs
// axe itself with the menu open after Deploy Web Dev.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/home",
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}));
vi.mock("@/components/BellMenu", () => ({ BellMenu: () => null }));
vi.mock("@/components/LocaleSwitch", () => ({
  LocaleSwitch: () => createElement("select", { "aria-label": "Language", "data-testid": "locale-select" }),
}));

import { CrmShell, type ShellProps } from "@/app/_kit/local/CrmShell";
import { crmApps } from "@/lib/apps";
import { dictionary } from "@/lib/i18n";

const Shell = CrmShell as unknown as React.FC<Omit<ShellProps, "children"> & { children?: React.ReactNode }>;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

window.matchMedia ??= ((query: string) => ({
  matches: false, media: query, onchange: null,
  addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const roots: Root[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
});

async function openMenu(agencyCount = 2) {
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
          role: "owner",
          agencyName: "Lantern Bay Travel",
          agencyCount,
          contentStudioHref: "/portal/dashboard",
          apps: crmApps("/portal/dashboard", "owner"),
          planHref: "/portal/account/billing",
          locale: "en-AU",
          syntheticBadge: true,
        },
        createElement("p", null, "page"),
      ),
    );
  });
  const trigger = container.querySelector<HTMLElement>("[data-testid=agency-account-menu]");
  expect(trigger).not.toBeNull();
  await act(async () => trigger!.click());
  return container;
}

/** The roles a menu may own (WAI-ARIA 1.2; axe aria-required-children with its allowed group / separator / none). */
const MENU_CHILD_ROLES = new Set(["menuitem", "menuitemcheckbox", "menuitemradio", "group", "separator", "none", "presentation"]);

describe("the agency account menu (axe aria-required-children)", () => {
  it("holds only menu items inside role=menu", async () => {
    const container = await openMenu();
    const menus = container.querySelectorAll<HTMLElement>("[role=menu]");
    expect(menus).toHaveLength(1);
    const menu = menus[0];
    expect(menu.getAttribute("aria-label")).toBeTruthy();
    const owned = Array.from(menu.children);
    expect(owned.length).toBeGreaterThanOrEqual(4); // Settings, Plan and billing, Switch agency, Sign out
    for (const el of owned) expect(MENU_CHILD_ROLES.has(el.getAttribute("role") ?? ""), el.outerHTML.slice(0, 120)).toBe(true);
    // No form control, text block or plain link of the panel inside the menu.
    expect(menu.querySelectorAll("select, input, textarea, [data-testid=agency-account-detail]")).toHaveLength(0);
    expect(menu.querySelectorAll("a:not([role=menuitem]), button:not([role=menuitem])")).toHaveLength(0);
  });

  it("keeps the agency line, the language switch and the legal links in the panel, beside the menu", async () => {
    const container = await openMenu();
    const menu = container.querySelector<HTMLElement>("[role=menu]")!;
    for (const id of ["agency-account-detail", "portal-locale", "portal-legal-links", "locale-select"]) {
      const el = container.querySelector<HTMLElement>(`[data-testid=${id}]`);
      expect(el, id).not.toBeNull();
      expect(menu.contains(el), id).toBe(false);
    }
    for (const id of ["agency-plan-link", "portal-switch-agency", "agency-sign-out"]) {
      expect(menu.querySelector(`[data-testid=${id}]`)?.getAttribute("role"), id).toBe("menuitem");
    }
    // The panel itself carries no role or label of its own (aria-label on a plain div is prohibited).
    const panel = container.querySelector<HTMLElement>("[data-agency=account-panel]")!;
    expect(panel.getAttribute("role")).toBeNull();
    expect(panel.getAttribute("aria-label")).toBeNull();
  });

  it("names the trigger's popup as a menu and reports it open", async () => {
    const container = await openMenu(1);
    const trigger = container.querySelector<HTMLElement>("[data-testid=agency-account-menu]")!;
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector("[data-testid=portal-switch-agency]")).toBeNull(); // one agency: no switch
  });
});
