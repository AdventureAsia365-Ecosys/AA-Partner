// S310 kit leftovers (live check after the S310 kit wave): AA-1240 (the last plain "only the owner" lines of the CRM,
// on SMS and WhatsApp, Connections and privacy, Duplicates and Getting started, now the kit lock note) and AA-1230 (the
// CRM topbar search on a phone: the phone hide rule reaches the box, not only the icon). Invented agency data only.
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MESSAGES } from "@/lib/i18n";
import type { DuplicatesView as DupView, OnboardingView } from "@/lib/onboarding";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }) }));
const { ConnectionsView } = await import("@/components/onboarding/ConnectionsView");
const { DuplicatesView } = await import("@/components/onboarding/DuplicatesView");
const { OnboardingChecklist } = await import("@/components/onboarding/OnboardingChecklist");
const { SearchBox } = await import("@/app/_kit/local/CrmShell");
const { StudioLang: AppLang } = await import("@/app/_kit/local/studio/StudioLang");

const EN = MESSAGES.en;
const VI = MESSAGES.vi;
const LOCK_EN = "Only the agency owner can change this.";
const LOCK_VI = "Chỉ chủ đại lý mới thay đổi được mục này.";

const ONBOARDING: OnboardingView = {
  steps: [
    { key: "connect_mailbox", required: true, done: false, marked_done: false, later: false, can_mark_done: true, href: "/settings/mailbox", help: "/help" },
    { key: "templates", required: false, done: false, marked_done: false, later: false, can_mark_done: true, href: "/settings/templates", help: "/help" },
  ],
  required_total: 1,
  required_done: 0,
  optional_open: 1,
  complete: false,
  acknowledgement: { version: "1", accepted: false, accepted_version: null, accepted_at: null },
  controller: { privacy_notice_url: "https://example.test/privacy", data_request_contact: "privacy@example.test", consent_text: null },
  connections: [{ key: "mailbox", required: true, status: "not_set_up", href: "/settings/mailbox", help: "/help" }],
  duplicate_count: 1,
};

const DUPLICATES: DupView = {
  pairs: [
    {
      clients: [
        { traveler_id: "0a0b0c0d-0000-4000-8000-000000000001", display_name: "Mira Holloway", lead_source: null, trips: 1, created_at: "2025-03-02T08:00:00Z" },
        { traveler_id: "0a0b0c0d-0000-4000-8000-000000000002", display_name: "Mira Holloway", lead_source: "form", trips: 0, created_at: "2025-03-04T08:00:00Z" },
      ],
      matched_on: ["name"],
    },
  ],
  total: 1,
  has_more: false,
};

const LOCALE = "en-AU" as const;

/** Like the CRM layout: every page sits inside the kit language provider (kit core text follows the person). */
function inLayout(lang: "en" | "vi", el: ReturnType<typeof createElement>) {
  return renderToString(createElement(
      AppLang,
      // the children go in as the third argument (react/no-children-prop); the props type still lists them
      { lang, locale: lang === "vi" ? "vi-VN" : LOCALE } as Parameters<typeof AppLang>[0],
      el,
    ));
}

/** The CRM pages that showed a plain muted "only the owner" line, each with the test id of its kit lock note now. */
const PAGES = [
  {
    name: "Connections and privacy",
    id: "onb-ctl-owner-only",
    render: (owner: boolean, lang: "en" | "vi") => createElement(ConnectionsView, { view: ONBOARDING, owner, lang }),
  },
  {
    name: "Duplicates",
    id: "onb-dup-owner-only",
    render: (owner: boolean, lang: "en" | "vi") => createElement(DuplicatesView, { view: DUPLICATES, owner, lang, locale: LOCALE }),
  },
  {
    name: "Getting started",
    id: "onb-owner-only",
    render: (owner: boolean, lang: "en" | "vi") => createElement(OnboardingChecklist, { view: ONBOARDING, owner, lang, locale: LOCALE }),
  },
] as const;

describe("AA-1240: the CRM's last owner-only lines are the kit lock note", () => {
  for (const page of PAGES) {
    it(`${page.name}: an agent reads it under one kit lock note, in English and Vietnamese`, () => {
      const en = inLayout("en", page.render(false, "en"));
      expect(en).toContain(`data-testid="${page.id}"`);
      expect(en).toContain(LOCK_EN);
      expect(en.split('role="note"').length - 1).toBeGreaterThanOrEqual(1);
      expect(inLayout("vi", page.render(false, "vi"))).toContain(LOCK_VI);
    });

    it(`${page.name}: the owner gets no lock note`, () => {
      const html = inLayout("en", page.render(true, "en"));
      expect(html).not.toContain(`data-testid="${page.id}"`);
      expect(html).not.toContain(LOCK_EN);
    });
  }

  it("Connections and privacy: an agent reads the privacy form with its fields disabled and no Save", () => {
    const html = renderToString(createElement(ConnectionsView, { view: ONBOARDING, owner: false, lang: "en" }));
    expect(html).toContain('value="https://example.test/privacy"');
    expect(html).toContain("disabled");
    expect(html).not.toContain(`>${EN["onb.ctl.save"]}<`);
  });

  it("the old owner-only messages are gone in both languages", () => {
    for (const key of ["msg.ownerOnly", "onb.ctl.ownerOnly", "onb.dup.ownerOnly", "onb.ownerOnly"]) {
      expect(key in EN, key).toBe(false);
      expect(key in VI, key).toBe(false);
    }
    // The acknowledgement's own state line stays: it says the step is still open, not who may change the page.
    expect(EN["onb.ack.ownerOnly"]).toBeTruthy();
  });
});

describe("AA-1230: the CRM topbar search on a phone", () => {
  const dict = MESSAGES.en;

  it("the phone hide rule sits on a wrapper, not on the kit button whose inline display would beat it", () => {
    const html = renderToString(createElement(SearchBox, { dict, onOpen: () => {} }));
    const box = /<span data-crm="search"[^>]*>/.exec(html)?.[0] ?? "";
    expect(box).not.toBe("");
    expect(box).not.toContain("style=");
    const button = /<button[^>]*data-testid="crm-search-open"[^>]*>/.exec(html)?.[0] ?? "";
    expect(button).not.toBe("");
    expect(button).not.toContain("data-crm=");
    // the phone's search entry is the icon alone, named "Search"
    expect(html).toContain('data-crm="search-icon"');
    expect(html).toContain(`aria-label="${dict["search.open"]}"`);
  });

  it("the box's accessible name is its visible text, starting with the words", () => {
    const html = renderToString(createElement(SearchBox, { dict, onOpen: () => {} }));
    const button = /<button[^>]*data-testid="crm-search-open"[^>]*>/.exec(html)?.[0] ?? "";
    expect(button).not.toContain("aria-label=");
    expect(html.indexOf(dict["shell.search"])).toBeLessThan(html.indexOf("Ctrl K"));
  });

  it("globals.css hides the box and shows the icon below 600 px", () => {
    const css = readFileSync(path.resolve(__dirname, "../app/globals.css"), "utf8");
    const phone = css.slice(css.indexOf("@media (max-width: 599px)"));
    expect(phone).toMatch(/\[data-crm="search"\]\s*\{\s*display:\s*none;/);
    expect(phone).toMatch(/\[data-crm="search-icon"\]\s*\{\s*display:\s*inline-flex;/);
  });
});

describe("AA-1230: the studio account menu's name starts with its visible text", () => {
  const src = readFileSync(path.resolve(__dirname, "../app/_kit/local/studio/PortalTopbar.tsx"), "utf8");
  const css = readFileSync(path.resolve(__dirname, "../app/(studio)/studio.css"), "utf8");

  it("draws the avatar initials as generated content, never as a text node inside the trigger", () => {
    // axe counts an aria-hidden text node as visible text: "AH Atlas & Hearth" did not match "Atlas & Hearth, account menu"
    const avatar = /<span aria-hidden data-pshell="avatar" data-initials=\{initials\}[\s\S]*?\/>/.exec(src)?.[0] ?? "";
    expect(avatar).not.toBe("");
    expect(src).not.toMatch(/>\{initials\}</);
    expect(css).toMatch(/\[data-pshell="avatar"\]::before\s*\{\s*content:\s*attr\(data-initials\);/);
  });

  it("keeps the name the agency first, in both languages", () => {
    expect(src).toContain('aria-label={tenantName ? t("accountMenuFor", tenantName) : t("accountMenu")}');
  });
});
