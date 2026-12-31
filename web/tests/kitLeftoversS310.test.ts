// S310 kit leftovers (live check after the S310 kit wave): AA-1240 (the CRM's plain "only the owner" lines, on SMS and
// WhatsApp, Connections and privacy, Duplicates, Getting started, Data and privacy (with AA support access), Inquiry
// forms (with the pipeline settings), Message templates, AI and Automations, now the kit lock note) and AA-1230 (the
// CRM topbar search on a phone: the phone hide rule reaches the box, not only the icon). Invented agency data only.
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/app/_kit";
import { MESSAGES } from "@/lib/i18n";
import type { LifecycleView } from "@/lib/lifecycle";
import type { DuplicatesView as DupView, OnboardingView } from "@/lib/onboarding";
import type { TemplateLibrary } from "@/lib/textProposal";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }) }));
// The Data and privacy page is a server page: its context and reads are replaced (every read answers 503, so only the
// page's own frame and its lock note render); the page, the components and the kit are real.
const page = vi.hoisted(() => ({ role: "agent" as "owner" | "agent" | "assistant" }));
vi.mock("@/lib/crmContext", () => ({
  crmContext: async () => ({ apiDown: false, lang: "en", locale: "en-AU", role: page.role, cfg: {}, me: { tenant_id: "t-1" } }),
}));
vi.mock("@/lib/serverContext", () => ({ serverContext: async () => ({ session: { at: "x", tid: "t" } }) }));
vi.mock("@/lib/crmApi", () => ({ crmCall: async () => ({ ok: false, status: 503, detail: "down" }) }));
const { ConnectionsView } = await import("@/components/onboarding/ConnectionsView");
const { DuplicatesView } = await import("@/components/onboarding/DuplicatesView");
const { OnboardingChecklist } = await import("@/components/onboarding/OnboardingChecklist");
const { DataLifecycleView } = await import("@/components/settings/DataLifecycleView");
const { FormsAdmin, PipelineSettingsPanel } = await import("@/components/pipeline/FormsAdmin");
const { MessageTemplates } = await import("@/components/settings/MessageTemplates");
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

const LIFECYCLE = (role: LifecycleView["role"]): LifecycleView => ({
  rules: [],
  settings: { trash_days: 9, auto_archive_months: 40 },
  lost_reasons: [],
  archive_reasons: [],
  hold_reasons: ["other"],
  deletion_dry_run: false,
  backup_purge_days: 30,
  role,
  ...(role === "owner" ? { holds: [], runs: [], archived_inactive: [], offboarding: null } : {}),
});

const LIBRARY: TemplateLibrary = {
  templates: [
    {
      message_template_id: "0a0b0c0d-0000-4000-8000-0000000000f1",
      locale: "en",
      title: "Welcome to the Tarn valley",
      body: "Hello {{traveller_first_name}}",
      source: "agency",
      aa_group_key: null,
      aa_version: null,
      updated_at: null,
    },
  ],
  aa_starters: [{ group_key: "packing", locale: "en", title: "Packing for the Quillmoor hills", version: 1 }],
};

const LOCALE = "en-AU" as const;

/** Like the CRM layout: every page sits inside the kit language provider (kit core text follows the person). */
function inLayout(lang: "en" | "vi", el: ReturnType<typeof createElement>) {
  return renderToString(createElement(
      AppLang,
      // the children go in as the third argument (react/no-children-prop); the props type still lists them
      { lang, locale: lang === "vi" ? "vi-VN" : LOCALE } as Parameters<typeof AppLang>[0],
      createElement(ToastProvider, null, el),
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
  {
    name: "Inquiry forms",
    id: "forms-owner-only",
    render: (owner: boolean, lang: "en" | "vi") =>
      createElement(FormsAdmin, { forms: [], clientHosts: ["clients.example.test"], isOwner: owner, lang, quota: { submissions_per_hour: 0 } }),
  },
  {
    name: "Message templates",
    id: "templates-owner-only",
    render: (owner: boolean, lang: "en" | "vi") => createElement(MessageTemplates, { library: LIBRARY, role: owner ? "owner" : "agent", lang }),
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

  it("Data and privacy: one lock note at the top of the page for the others, none for the owner", async () => {
    const { default: DataSettingsPage } = await import("@/app/(crm)/settings/data/page");
    page.role = "agent";
    const agent = renderToString(createElement(ToastProvider, null, await DataSettingsPage({ searchParams: Promise.resolve({}) })));
    expect(agent.split('data-testid="data-owner-only"').length - 1).toBe(1);
    expect(agent).toContain(LOCK_EN);
    page.role = "owner";
    const owner = renderToString(createElement(ToastProvider, null, await DataSettingsPage({ searchParams: Promise.resolve({}) })));
    expect(owner).not.toContain('data-testid="data-owner-only"');
    expect(owner).not.toContain(LOCK_EN);
  });

  it("Data and privacy: an agent reads the trash window and archive setting (fields disabled, no Save)", () => {
    const view = (role: LifecycleView["role"]) =>
      inLayout("en", createElement(DataLifecycleView, { view: LIFECYCLE(role), trash: { items: [] }, tenantId: "t-1", now: "2026-12-01T00:00:00Z", lang: "en", locale: LOCALE }));
    const agent = view("agent");
    const trash = /<input[^>]*data-testid="data-trash-days"[^>]*>/.exec(agent)?.[0] ?? "";
    expect(trash).toContain('value="9"');
    expect(trash).toContain("disabled");
    expect(/<input[^>]*data-testid="data-archive-months"[^>]*>/.exec(agent)?.[0]).toContain("disabled");
    expect(agent).not.toContain(`>${EN["data.save"]}<`);
    const owner = view("owner");
    expect(/<input[^>]*data-testid="data-trash-days"[^>]*>/.exec(owner)?.[0]).not.toContain("disabled");
    expect(owner).toContain(`>${EN["data.save"]}<`);
  });

  it("Inquiry forms: the pipeline settings the others cannot read are the kit 'see' lock panel", () => {
    const agent = inLayout("en", createElement(PipelineSettingsPanel, { settings: null, isOwner: false, lang: "en" }));
    expect(agent).toContain('data-testid="pset-owner-only"');
    expect(agent).toContain('data-role-gate="hidden"');
    expect(agent).toContain("Only the agency owner can see this.");
    expect(inLayout("vi", createElement(PipelineSettingsPanel, { settings: null, isOwner: false, lang: "vi" }))).toContain(
      "Chỉ chủ đại lý mới xem được mục này.",
    );
  });

  it("Message templates: an agent reads the AA starters without the Add button", () => {
    const agent = inLayout("en", createElement(MessageTemplates, { library: LIBRARY, role: "agent", lang: "en" }));
    expect(agent).toContain("Packing for the Quillmoor hills");
    expect(agent).not.toContain('data-testid="templates-import"');
  });

  it("the old owner-only messages are gone in both languages", () => {
    for (const key of [
      "msg.ownerOnly",
      "onb.ctl.ownerOnly",
      "onb.dup.ownerOnly",
      "onb.ownerOnly",
      "data.ownerOnly",
      "support.ownerOnly",
      "forms.ownerOnly",
      "pset.ownerOnly",
      "templates.ownerOnly",
      "ai.ownerOnly",
      "wf.ownerOnly",
    ]) {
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

describe("AA-1230: the agency account menu's name starts with its visible text", () => {
  // AA-1450: the one agency top bar (AgencyTopbar.tsx) on CRM and studio pages; its rules are in globals.css.
  const src = readFileSync(path.resolve(__dirname, "../app/_kit/local/AgencyTopbar.tsx"), "utf8");
  const css = readFileSync(path.resolve(__dirname, "../app/globals.css"), "utf8");

  it("draws the avatar initials as generated content, never as a text node inside the trigger", () => {
    // axe counts an aria-hidden text node as visible text: "AH Atlas & Hearth" did not match "Atlas & Hearth, account menu"
    const avatar = /<span aria-hidden data-agency="avatar" data-initials=\{initials\}[\s\S]*?\/>/.exec(src)?.[0] ?? "";
    expect(avatar).not.toBe("");
    expect(src).not.toMatch(/>\{initials\}</);
    expect(css).toMatch(/\[data-agency="avatar"\]::before\s*\{\s*content:\s*attr\(data-initials\);/);
  });

  it("keeps the name the agency first, in both languages", () => {
    expect(src).toContain('aria-label={name ? t("accountMenuFor", name) : t("accountMenu")}');
  });
});
