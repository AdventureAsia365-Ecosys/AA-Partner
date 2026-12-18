// AA-1433 (owner meeting 17/12/2026): each agency role sees only its tabs (/me `tabs`), the others' pages are refused
// and kept out of the ⌘K palette; the owner's "Tabs by role" card sends only what changed.
import { describe, expect, it } from "vitest";
import { matchBff, BFF_ROUTES, SERVER_ONLY_ROUTES } from "@/lib/bff";
import { dictionary } from "@/lib/i18n";
import { hiddenSection, hrefVisible, SECTIONS, tabsOf, visibleSections } from "@/lib/nav";
import { bodyOf, draftOf, isStandard, toggle, type RoleTabsView } from "@/lib/roleTabs";
import { paletteGroups, type SearchResult } from "@/lib/search";

const ADVISOR = ["home", "pipeline", "clients", "inbox", "tasks", "calendar", "aa-tariff", "settings", "help"];

describe("the sidebar follows /me tabs", () => {
  it("shows only the member's tabs, in menu order", () => {
    expect(visibleSections("agent", ADVISOR).map((s) => s.key)).toEqual(ADVISOR);
  });

  it("never shows a tab over the role's matrix ceiling, even when listed", () => {
    const keys = visibleSections("assistant", ["home", "commissions", "marketing", "pipeline"]).map((s) => s.key);
    expect(keys).toEqual(["home", "pipeline"]);
  });

  it("reads the tabs of a /me answer, null for an older API", () => {
    expect(tabsOf({ tabs: ["home", 7, "pipeline"] })).toEqual(["home", "pipeline"]);
    expect(tabsOf({})).toBeNull();
  });

  it("keeps the ceiling only for an older API without tabs", () => {
    expect(visibleSections("agent", null)).toEqual(visibleSections("agent"));
    expect(visibleSections("owner", undefined)).toHaveLength(SECTIONS.length);
  });
});

describe("a hidden tab's page is refused", () => {
  it("refuses the list page and every page under it", () => {
    expect(hiddenSection("/reports", "agent", ADVISOR)?.key).toBe("reports");
    expect(hiddenSection("/payments/abc?x=1", "agent", ADVISOR)?.key).toBe("payments");
    expect(hiddenSection("/commissions", "assistant", null)?.key).toBe("commissions");
  });

  it("lets the member's own tabs and pages outside every tab through", () => {
    for (const path of ["/", "/home", "/pipeline/t-1", "/clients", "/settings/team", "/onboarding", "/legal/terms"]) {
      expect(hiddenSection(path, "agent", ADVISOR)).toBeNull();
    }
  });

  it("never refuses the owner", () => {
    for (const s of SECTIONS) expect(hiddenSection(s.path, "owner", SECTIONS.map((x) => x.key))).toBeNull();
  });

  it("names the refusal in both languages", () => {
    for (const lang of ["en", "vi"] as const) {
      const d = dictionary(lang);
      expect(d["roleTabs.hidden.title"]).toBeTruthy();
      expect(d["roleTabs.hidden.body"]).toBeTruthy();
    }
  });
});

describe("the ⌘K palette does not reveal hidden tabs", () => {
  const result = {
    groups: [
      { kind: "trip", items: [{ id: "t-1", label: "Trip one", archived: false, meta: {} }] },
      { kind: "supplier", items: [{ id: "s-1", label: "Supplier one", archived: false, meta: {} }] },
    ],
  } as unknown as SearchResult;

  it("drops the rows that open a hidden tab, and the emptied group", () => {
    const groups = paletteGroups(result, [], "archived", (href) => hrefVisible(href, "agent", ADVISOR));
    expect(groups.map((g) => g.kind)).toEqual(["trip"]);
  });

  it("keeps every row without a filter", () => {
    expect(paletteGroups(result, [], "archived").map((g) => g.kind)).toEqual(["trip", "supplier"]);
  });

  it("treats an external link as visible", () => {
    expect(hrefVisible("https://example.test/portal", "agent", [])).toBe(true);
  });
});

describe("the owner's Tabs by role card", () => {
  const view: RoleTabsView = {
    tabs: ["pipeline", "clients", "inbox", "reports", "commissions"],
    always: ["home", "settings", "help"],
    roles: {
      agent: { tabs: ["pipeline", "clients"], standard: ["pipeline", "clients"], allowed: ["pipeline", "clients", "inbox", "reports", "commissions"], customised: false },
      assistant: { tabs: ["pipeline", "reports"], standard: ["pipeline", "inbox"], allowed: ["pipeline", "clients", "inbox", "reports"], customised: true },
    },
  };

  it("sends nothing until a tab changes", () => {
    expect(bodyOf(view, draftOf(view))).toBeNull();
  });

  it("sends only the changed role, in catalogue order", () => {
    const draft = toggle(draftOf(view), "agent", "reports", true, view.tabs);
    expect(draft.agent).toEqual(["pipeline", "clients", "reports"]);
    expect(bodyOf(view, draft)).toEqual({ role_tabs: { agent: ["pipeline", "clients", "reports"] } });
    expect(isStandard(draft, "agent", view)).toBe(false);
  });

  it("sends null for a role put back on its standard tabs", () => {
    const draft = { ...draftOf(view), assistant: ["pipeline", "inbox"] };
    expect(bodyOf(view, draft)).toEqual({ role_tabs: { assistant: null } });
    expect(isStandard(draft, "assistant", view)).toBe(true);
  });

  it("is on the BFF allow-list: the browser saves, the server page reads", () => {
    expect(matchBff("PUT", "settings/role-tabs", BFF_ROUTES)).toBeTruthy();
    expect(matchBff("GET", "settings/role-tabs", BFF_ROUTES)).toBeFalsy();
    expect(matchBff("GET", "settings/role-tabs", SERVER_ONLY_ROUTES)).toBeTruthy();
  });

  it("has its words in both languages", () => {
    for (const lang of ["en", "vi"] as const) {
      const d = dictionary(lang);
      for (const key of ["roleTabs.title", "roleTabs.help", "roleTabs.save", "roleTabs.reset", "loadError.roleTabs"] as const) {
        expect(d[key]).toBeTruthy();
      }
    }
  });
});
