// AA-1450 — the one agency menu (lib/agencyMenu.ts): the same groups on a CRM page and on a studio page, only the
// entries the person may open, the add-on offer, plain links into the other route group, and the E2E test ids.
import { describe, expect, it } from "vitest";
import { AGENCY_NAV_SCOPE, agencyMenu, appEntryTestId, studioGroupId, studioOriginOf, type AgencyHere } from "@/lib/agencyMenu";
import { navGroupId } from "@/app/_kit/core/sidebarStore";
import type { AppEntry } from "@/lib/apps";
import { NAV_MESSAGES, navEn, navVi } from "@/lib/i18nNav";
import { MESSAGES } from "@/lib/i18n";
import { SECTIONS } from "@/lib/nav";

const STUDIO = [
  { id: "Overview", items: [{ href: "/portal/dashboard" }] },
  { id: "Tours", items: [{ href: "/portal/tours" }] },
  { id: "Account", items: [{ href: "/portal/account/billing" }] },
];
const CRM_OPEN: AppEntry = { key: "crm", label: "CRM", state: "open", href: "/home" };
const STUDIO_OPEN: AppEntry = { key: "content", label: "Content studio", state: "open", href: "/portal/dashboard" };
const STUDIO_CURRENT: AppEntry = { ...STUDIO_OPEN, state: "current" };
const PLANNER_REQUEST: AppEntry = { key: "planner", label: "Trip planner", state: "request", href: "/portal/account/add-ons" };

function ids(here: AgencyHere, crm: boolean, studio: boolean, apps: AppEntry[] = []) {
  return agencyMenu({
    here,
    crm: crm ? { role: "owner", tabs: null } : null,
    studio: studio ? { groups: STUDIO, origin: "" } : null,
    apps,
  }).map((g) => g.testId);
}

describe("agency menu", () => {
  it("lists the same groups in the same order on both sides for a person with both apps", () => {
    const crmSide = agencyMenu({ here: "crm", crm: { role: "owner", tabs: null }, studio: { groups: STUDIO, origin: "" }, apps: [] });
    const studioSide = agencyMenu({ here: "studio", crm: { role: "owner", tabs: null }, studio: { groups: STUDIO, origin: "" }, apps: [] });
    expect(crmSide.map((g) => g.id)).toEqual(studioSide.map((g) => g.id));
    expect(crmSide.map((g) => g.id)).toEqual(["home", "overview", "crm", "money", "grow", "tours", "account", "settings"]);
  });

  it("links inside the page's route group with next/link and into the other with a plain link", () => {
    const menu = agencyMenu({ here: "studio", crm: { role: "agent", tabs: null }, studio: { groups: STUDIO, origin: "" }, apps: [], crmOrigin: "" });
    for (const g of menu) {
      if (g.kind === "crm") expect(g.link, g.id).toBe("app");
      if (g.kind === "studio") expect(g.link, g.id).toBe("page");
    }
    const crm = agencyMenu({ here: "crm", crm: { role: "agent", tabs: null }, studio: { groups: STUDIO, origin: "https://studio.example.test" }, apps: [] });
    const tours = crm.find((g) => g.id === "tours");
    expect(tours?.kind === "studio" && tours.link).toBe("app");
    expect(tours?.kind === "studio" && tours.origin).toBe("https://studio.example.test");
    const money = crm.find((g) => g.id === "money");
    expect(money?.kind === "crm" && money.link).toBe("page");
  });

  it("a CRM member without studio access sees the CRM tabs and the add-on offer, no studio group", () => {
    expect(ids("crm", true, false, [PLANNER_REQUEST])).toEqual([
      "crm-nav-group-home", "crm-nav-group-crm", "crm-nav-group-money", "crm-nav-group-grow", "crm-nav-group-studio",
      "crm-nav-group-settings",
    ]);
  });

  it("a studio member without the CRM add-on sees the studio groups and the CRM offer, no CRM tab", () => {
    const crmOffer: AppEntry = { key: "crm", label: "CRM", state: "request", href: "/portal/account/add-ons" };
    const menu = agencyMenu({ here: "studio", crm: null, studio: { groups: STUDIO, origin: "" }, apps: [STUDIO_CURRENT, crmOffer, PLANNER_REQUEST] });
    expect(menu.map((g) => g.testId)).toEqual([
      "portal-nav-group-overview", "portal-nav-group-tours", "portal-nav-group-account", "portal-nav-group-apps",
    ]);
    const apps = menu.find((g) => g.kind === "apps");
    expect(apps?.kind === "apps" && apps.entries.map((a) => a.state)).toEqual(["request", "request"]);
  });

  it("follows the member's tabs (/me tabs) for the CRM part", () => {
    const menu = agencyMenu({ here: "studio", crm: { role: "assistant", tabs: ["home", "clients", "settings", "help"] }, studio: null, apps: [] });
    const keys = menu.flatMap((g) => (g.kind === "crm" ? g.sections.map((s) => s.key) : []));
    expect(keys).toEqual(["home", "clients", "settings", "help"]);
    expect(menu.map((g) => g.id)).toEqual(["home", "crm", "settings"]);
  });

  it("leaves out the current app and keeps the switcher's E2E test ids", () => {
    expect(ids("studio", false, true, [STUDIO_CURRENT])).not.toContain("portal-nav-group-apps");
    expect(appEntryTestId("studio", CRM_OPEN)).toBe("portal-crm-link");
    expect(appEntryTestId("crm", STUDIO_OPEN)).toBe("crm-studio-link");
    expect(appEntryTestId("crm", PLANNER_REQUEST)).toBe("crm-app-planner");
    expect(appEntryTestId("studio", { ...CRM_OPEN, state: "request" })).toBe("portal-app-crm");
  });

  it("titles every group but Home, Overview and Settings, and keeps Settings at the bottom", () => {
    const menu = agencyMenu({ here: "crm", crm: { role: "owner", tabs: null }, studio: { groups: STUDIO, origin: "" }, apps: [STUDIO_OPEN] });
    expect(menu.filter((g) => !g.titled).map((g) => g.id)).toEqual(["home", "overview", "settings"]);
    const last = menu[menu.length - 1];
    expect(last.kind === "crm" && last.bottom).toBe(true);
  });

  it("uses the kit's fold ids and one fold scope for both sides", () => {
    for (const g of ["Overview", "Tours", "Brand", "Create", "Content", "Account"]) expect(studioGroupId(g)).toBe(navGroupId(g));
    expect(AGENCY_NAV_SCOPE).toBe("agency");
  });

  it("finds the studio origin from the CRM's studio link", () => {
    expect(studioOriginOf("/portal/dashboard", "/portal/dashboard")).toBe("");
    expect(studioOriginOf("https://studio.example.test/portal/dashboard", "/portal/dashboard")).toBe("https://studio.example.test");
    expect(studioOriginOf(null, "/portal/dashboard")).toBeNull();
  });
});

describe("agency menu words (lib/i18nNav.ts)", () => {
  it("has every CRM tab name and group title in both languages, also in the CRM dictionary", () => {
    for (const s of SECTIONS) {
      expect(navEn[s.label], s.key).toBeTruthy();
      expect(navVi[s.label], s.key).toBeTruthy();
      expect(MESSAGES.vi[s.label]).toBe(navVi[s.label]);
    }
    expect(Object.keys(NAV_MESSAGES.vi).sort()).toEqual(Object.keys(NAV_MESSAGES.en).sort());
  });
});
