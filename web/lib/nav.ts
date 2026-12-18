// web/lib/nav.ts
// AA-935 — the agency information architecture (design v3 §2.2): HOME, CRM, MONEY, GROW, CONTENT STUDIO, Settings,
// Help. Every section exists now as a page with its empty state; the card that fills it is noted in a comment on
// its line (never rendered: no issue ID reaches a page).
//
// Role visibility follows design v3 §2.2 / §4.6: Commissions is hidden for the assistant, Marketing is owner / agent
// only. Hiding is a convenience; the API enforces the matrix (AA-939). Edge-safe.
//
// AA-1433 (owner meeting 17/12/2026): a role sees only the tabs its work needs, nothing else (no "More"). /me `tabs`
// (api app/role_tabs.py) lists the member's tabs: every tab for the owner, else the agency owner's choice for the role
// (Settings > Team > Tabs by role) or the role's standard tabs. `roles` below stays the matrix ceiling: a tab is shown
// only when both allow it. A hidden tab's pages are refused by app/(crm)/layout.tsx and its records stay out of the ⌘K
// palette (`hrefVisible`). An older API without `tabs` keeps the ceiling only. The keys are the API's tab keys
// (api/tests/unit/test_aa1433_role_tabs.py reads this file).

import type { MessageKey } from "./i18n";

export type Role = "owner" | "agent" | "assistant";
export type Group = "home" | "crm" | "money" | "grow" | "studio" | "settings";
export type IconName =
  | "home"
  | "kanban"
  | "users"
  | "inbox"
  | "check"
  | "plane"
  | "calendar"
  | "wallet"
  | "ticket"
  | "percent"
  | "chart"
  | "megaphone"
  | "truck"
  | "book"
  | "zap"
  | "studio"
  | "settings"
  | "help";

export interface Section {
  key: string;
  path: string;
  group: Group;
  label: MessageKey;
  icon: IconName;
  roles: readonly Role[];
  empty?: { title: MessageKey; body: MessageKey };
}

const ALL: readonly Role[] = ["owner", "agent", "assistant"];
const NO_ASSISTANT: readonly Role[] = ["owner", "agent"];

export const SECTIONS: readonly Section[] = [
  { key: "home", path: "/home", group: "home", label: "nav.home", icon: "home", roles: ALL }, // AA-935; AA-1036 "/home"
  { key: "pipeline", path: "/pipeline", group: "crm", label: "nav.pipeline", icon: "kanban", roles: ALL, empty: { title: "section.pipeline.title", body: "section.pipeline.body" } }, // AA-936
  { key: "clients", path: "/clients", group: "crm", label: "nav.clients", icon: "users", roles: ALL, empty: { title: "section.clients.title", body: "section.clients.body" } }, // AA-937
  { key: "inbox", path: "/inbox", group: "crm", label: "nav.inbox", icon: "inbox", roles: ALL, empty: { title: "section.inbox.title", body: "section.inbox.body" } }, // AA-945
  { key: "tasks", path: "/tasks", group: "crm", label: "nav.tasks", icon: "check", roles: ALL }, // AA-959
  { key: "travelling", path: "/travelling", group: "crm", label: "nav.travelling", icon: "plane", roles: ALL }, // AA-961
  { key: "calendar", path: "/calendar", group: "crm", label: "nav.calendar", icon: "calendar", roles: ALL }, // AA-961
  { key: "departures", path: "/departures", group: "crm", label: "nav.departures", icon: "plane", roles: ALL }, // AA-1070
  { key: "payments", path: "/payments", group: "money", label: "nav.payments", icon: "wallet", roles: ALL, empty: { title: "section.payments.title", body: "section.payments.body" } }, // AA-952
  { key: "bookings", path: "/bookings", group: "money", label: "nav.bookings", icon: "ticket", roles: ALL, empty: { title: "section.bookings.title", body: "section.bookings.body" } }, // AA-944
  { key: "aa-bookings", path: "/aa-bookings", group: "money", label: "nav.aaBookings", icon: "ticket", roles: NO_ASSISTANT }, // AA-1068
  { key: "aa-tariff", path: "/aa-tariff", group: "money", label: "nav.aaTariff", icon: "book", roles: NO_ASSISTANT }, // AA-1030; sidebar AA-1188 (D10)
  { key: "commissions", path: "/commissions", group: "money", label: "nav.commissions", icon: "percent", roles: NO_ASSISTANT, empty: { title: "section.commissions.title", body: "section.commissions.body" } }, // AA-957
  { key: "partners", path: "/partners", group: "money", label: "nav.partners", icon: "users", roles: ALL }, // AA-1071
  { key: "reports", path: "/reports", group: "grow", label: "nav.reports", icon: "chart", roles: ALL }, // AA-966
  { key: "marketing", path: "/marketing", group: "grow", label: "nav.marketing", icon: "megaphone", roles: NO_ASSISTANT, empty: { title: "section.marketing.title", body: "section.marketing.body" } }, // AA-968
  { key: "suppliers", path: "/suppliers", group: "grow", label: "nav.suppliers", icon: "truck", roles: ALL, empty: { title: "section.suppliers.title", body: "section.suppliers.body" } }, // AA-944
  { key: "services", path: "/services", group: "grow", label: "nav.services", icon: "plane", roles: ALL }, // AA-1069
  { key: "library", path: "/library", group: "grow", label: "nav.library", icon: "book", roles: ALL }, // AA-963: app/(crm)/library
  { key: "automations", path: "/automations", group: "grow", label: "nav.automations", icon: "zap", roles: ALL }, // AA-959
  { key: "settings", path: "/settings", group: "settings", label: "nav.settings", icon: "settings", roles: ALL }, // AA-935
  { key: "help", path: "/help", group: "settings", label: "nav.help", icon: "help", roles: ALL, empty: { title: "section.help.title", body: "section.help.body" } }, // AA-970
];

export const GROUP_LABEL: Partial<Record<Group, MessageKey>> = {
  crm: "nav.group.crm",
  money: "nav.group.money",
  grow: "nav.group.grow",
  studio: "nav.group.studio",
};

export const GROUP_ORDER: readonly Group[] = ["home", "crm", "money", "grow", "studio", "settings"];

export function isRole(value: unknown): value is Role {
  return value === "owner" || value === "agent" || value === "assistant";
}

/** The sections the member sees: the role's matrix ceiling, narrowed to /me `tabs` when the API sent them. */
export function visibleSections(role: Role, tabs?: readonly string[] | null): Section[] {
  const shown = Array.isArray(tabs) ? new Set(tabs) : null;
  return SECTIONS.filter((s) => s.roles.includes(role) && (shown === null || shown.has(s.key)));
}

/** AA-1433: the member's tabs from a /me answer, or null for an older API without them. */
export function tabsOf(me: { tabs?: unknown }): string[] | null {
  return Array.isArray(me.tabs) ? me.tabs.filter((t): t is string => typeof t === "string") : null;
}

/** AA-1433: the section of a path the member may not open (a hidden tab), or null when the path is theirs or belongs
 *  to no tab (/onboarding, /legal…). Query and hash are ignored. */
export function hiddenSection(pathname: string, role: Role, tabs?: readonly string[] | null): Section | null {
  const path = pathname.split(/[?#]/)[0] || "/";
  const section = activeSection(path);
  if (!section) return null;
  return visibleSections(role, tabs).some((s) => s.key === section.key) ? null : section;
}

/** AA-1433: whether an in-app link opens a page the member may see (the ⌘K palette drops the others). */
export function hrefVisible(href: string, role: Role, tabs?: readonly string[] | null): boolean {
  if (!href.startsWith("/")) return true;
  return hiddenSection(href, role, tabs) === null;
}

/** The section of a top-level path segment ("pipeline"), or null for an unknown one. */
export function sectionByKey(key: string): Section | null {
  return SECTIONS.find((s) => s.key === key && s.key !== "home") ?? null;
}

/**
 * AA-1036 (R3 slice 1, root ADR 0019 d7: a tenant always lands on Content) — the CRM home's own path. "/" serves the
 * same page until WEB_CONTENT_HOME sends the bare host to the Content studio (lib/config.ts, proxy.ts).
 */
export const CRM_HOME_PATH = "/home";

export function activeSection(pathname: string): Section | null {
  if (pathname === "/" || pathname === CRM_HOME_PATH) return SECTIONS[0];
  const first = pathname.split("/")[1] ?? "";
  return sectionByKey(first);
}

export const CONTENT_STUDIO_PATH = "/portal/dashboard";

/**
 * The Content studio link (cross-link, design v3 Fix C10): the portal host's dashboard, or null when not set.
 * AA-979 P2b: on the agency host itself (`publicOrigin` = CONTENT_STUDIO_URL's origin) it is the same-origin path, one
 * host and one sign-in; from partner-dev. it stays the absolute portal. URL.
 */
export function contentStudioHref(contentStudioUrl: string, publicOrigin = "", path: string = CONTENT_STUDIO_PATH): string | null {
  if (!contentStudioUrl) return null;
  // AA-1437: `path` opens another studio page (the one Plan and billing page, lib/plan.ts); the dashboard by default.
  if (publicOrigin && new URL(contentStudioUrl).origin === publicOrigin) return path;
  return `${contentStudioUrl}${path}`;
}
