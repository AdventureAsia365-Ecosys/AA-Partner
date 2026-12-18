// AA-1433 (owner meeting 17/12/2026): each agency role sees only its tabs (/me `tabs`), the others' list pages are
// refused (on the server and by the client gate) and their records kept out of the ⌘K palette; a record reached by a
// link still opens; AA prices follows the owner's switch (AA-1395); the owner's "Tabs by role" card sends only what
// changed.
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { matchBff, BFF_ROUTES, SERVER_ONLY_ROUTES } from "@/lib/bff";
import { dictionary } from "@/lib/i18n";
import { hiddenSection, hrefVisible, linkOpens, SECTIONS, tabRefused, tabsOf, visibleSections } from "@/lib/nav";
import { bodyOf, draftOf, isStandard, toggle, type RoleTabsView } from "@/lib/roleTabs";
import { paletteGroups, type SearchResult } from "@/lib/search";

const ADVISOR = ["home", "pipeline", "clients", "inbox", "tasks", "calendar", "aa-tariff", "settings", "help"];
const ASSISTANT = ["home", "pipeline", "clients", "inbox", "tasks", "travelling", "calendar", "aa-tariff", "settings", "help"];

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

  it("shows the assistant AA prices when the API lists it (the owner's AA prices switch is on)", () => {
    expect(visibleSections("assistant", ASSISTANT).map((s) => s.key)).toContain("aa-tariff");
    expect(visibleSections("assistant", ASSISTANT.filter((k) => k !== "aa-tariff")).map((s) => s.key)).not.toContain("aa-tariff");
  });
});

describe("a hidden tab's list page is refused", () => {
  it("refuses the list page, with a query or a trailing slash", () => {
    expect(hiddenSection("/reports", "agent", ADVISOR)?.key).toBe("reports");
    expect(hiddenSection("/payments?status=due", "agent", ADVISOR)?.key).toBe("payments");
    expect(hiddenSection("/bookings/", "agent", ADVISOR)?.key).toBe("bookings");
  });

  it("opens a record under a hidden tab reached by a link (a trip's booking, payment or supplier)", () => {
    for (const path of ["/bookings/b-1", "/payments/p-1?x=1", "/suppliers/s-1"]) {
      expect(hiddenSection(path, "agent", ADVISOR)).toBeNull();
      expect(linkOpens(path, "agent", ADVISOR)).toBe(true);
    }
    expect(linkOpens("/reports", "agent", ADVISOR)).toBe(false);
  });

  it("refuses nothing for an older API without tabs", () => {
    expect(hiddenSection("/commissions", "assistant", null)).toBeNull();
    expect(hiddenSection("/aa-tariff", "assistant", undefined)).toBeNull();
  });

  it("opens AA prices for the assistant while the owner's switch is on (AA-1395), refuses it when off", () => {
    expect(hiddenSection("/aa-tariff", "assistant", ASSISTANT)).toBeNull();
    expect(hiddenSection("/aa-tariff", "assistant", ASSISTANT.filter((k) => k !== "aa-tariff"))?.key).toBe("aa-tariff");
  });

  it("refuses on the server too: the list page returns before any read", () => {
    const agent = { role: "agent" as const, me: { tabs: ADVISOR } };
    expect(tabRefused(agent, "reports")).toBe(true);
    expect(tabRefused(agent, "pipeline")).toBe(false);
    expect(tabRefused({ role: "assistant", me: { tabs: ASSISTANT } }, "aa-tariff")).toBe(false);
    expect(tabRefused({ role: "assistant", me: {} }, "commissions")).toBe(false);
  });

  it("every configurable tab's list page reads its context through tabContext with its own key", () => {
    const root = join(__dirname, "..", "app", "(crm)");
    const fixed = new Set(["home", "settings", "help"]);
    const pages = SECTIONS.filter((s) => !fixed.has(s.key)).map((s) => [s.key, join(root, s.path.slice(1), "page.tsx")] as const);
    expect(pages.length).toBeGreaterThan(15);
    for (const [key, file] of pages) {
      expect(existsSync(file), file).toBe(true);
      const text = readFileSync(file, "utf8");
      expect(text, file).toContain(`const ctx = await tabContext("${key}");`);
      expect(text, file).not.toMatch(/await crmContext\(\)/);
    }
    expect(readdirSync(root).length).toBeGreaterThan(pages.length);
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
