// web/lib/settingsNav.ts — AA-1335: the one list of the agency's settings pages. The sticky settings sub-nav (every
// /settings page, app/(crm)/settings/layout.tsx) and the /settings index are both drawn from it, so a page is added,
// named or restricted in one place. Pure (no React), so the role rules are unit tested (tests/aa1335SettingsNav.test.ts).
import { AA_TARIFF_PATH } from "./aaTariff";
import { CRM_ADD_ONS_PATH } from "./addOns";
import { CRM_CALENDAR_RETURN } from "./calendarSync";
import type { MessageKey } from "./i18n";
import { INCLUSIONS_SETTINGS_PATH } from "./inclusions";
import type { Role } from "./nav";
import { TRIP_PLANNER_PATH } from "./tripPlannerModule";

export type SettingsGroupKey = "agency" | "channels" | "money" | "trips" | "data" | "ai";

/** Who the list is drawn for: the member's role, and the two entries another rule decides (lib/aaTariff.ts
 *  seesAaTariff, lib/plan.ts planPageHref; null = the plan page has no address here). */
export interface SettingsViewer {
  role: Role;
  aaTariff: boolean;
  planHref: string | null;
}

interface SettingsEntry {
  key: string;
  label: MessageKey;
  /** One line on the index: what the page is for. */
  hint: MessageKey;
  href: string | ((viewer: SettingsViewer) => string | null);
  /** Absent: every role opens it. "owner": the owner only; the index names it to the others with the one lock note. */
  only?: "owner";
  /** Not listed at all (no lock note either) when false. */
  shown?: (viewer: SettingsViewer) => boolean;
}

/** Settings > Payments of before AA-1335 (old bookmarks, the onboarding steps of the API): sends to PAYMENTS_PAGES. */
export const PAYMENTS_ROOT = "/settings/payments";

/** The four Money pages the one Payments page became. */
export const PAYMENTS_PAGES = {
  currency: `${PAYMENTS_ROOT}/currency`,
  methods: `${PAYMENTS_ROOT}/methods`,
  invoices: `${PAYMENTS_ROOT}/invoices`,
  prices: `${PAYMENTS_ROOT}/prices`,
} as const;

/** Where an onboarding step or connection of the API opens: its "deposit rules" step names the old Payments page, and the
 *  deposit is set in the payment schedule. Every other address is used as the API gives it. */
export function onboardingHref(step: { key: string; href: string }): string {
  return step.key === "deposit_rules" && step.href === PAYMENTS_ROOT ? PAYMENTS_PAGES.invoices : step.href;
}

const GROUPS: readonly { key: SettingsGroupKey; label: MessageKey; entries: readonly SettingsEntry[] }[] = [
  {
    key: "agency",
    label: "settingsNav.group.agency",
    entries: [
      { key: "onboarding", label: "onb.settings.checklist", hint: "settingsNav.hint.onboarding", href: "/onboarding" },
      { key: "team", label: "team.title", hint: "settings.team", href: "/settings/team", only: "owner" },
      { key: "plan", label: "plan.page", hint: "plan.pageHint", href: (v) => v.planHref, only: "owner" },
      { key: "password", label: "password.title", hint: "password.link", href: "/settings/password" },
      { key: "calendar", label: "calSync.title", hint: "calSync.link", href: CRM_CALENDAR_RETURN },
    ],
  },
  {
    key: "channels",
    label: "settingsNav.group.channels",
    entries: [
      { key: "connections", label: "onb.settings.connections", hint: "settingsNav.hint.connections", href: "/settings/connections" },
      { key: "mailbox", label: "mail.title", hint: "mail.link", href: "/settings/mailbox" },
      { key: "channels", label: "msg.title", hint: "msg.link", href: "/settings/channels" },
      { key: "forms", label: "forms.title", hint: "settings.forms", href: "/settings/forms" },
      { key: "replies", label: "replies.title", hint: "settingsNav.hint.replies", href: "/settings/saved-replies" },
      { key: "templates", label: "templates.title", hint: "settingsNav.hint.templates", href: "/settings/templates" },
    ],
  },
  {
    key: "money",
    label: "settingsNav.group.money",
    entries: [
      { key: "currency", label: "moneySettings.currency.title", hint: "moneySettings.currency.subtitle", href: PAYMENTS_PAGES.currency, only: "owner" },
      { key: "methods", label: "moneySettings.methods.title", hint: "moneySettings.methods.subtitle", href: PAYMENTS_PAGES.methods, only: "owner" },
      { key: "invoices", label: "moneySettings.invoices.title", hint: "moneySettings.invoices.subtitle", href: PAYMENTS_PAGES.invoices, only: "owner" },
      { key: "prices", label: "moneySettings.prices.title", hint: "moneySettings.prices.subtitle", href: PAYMENTS_PAGES.prices, only: "owner" },
      { key: "pricing", label: "pricingSettings.title", hint: "pricingSettings.subtitle", href: "/settings/pricing", only: "owner" },
      { key: "aa-tariff", label: "tariff.title", hint: "tariff.settings.help", href: AA_TARIFF_PATH, shown: (v) => v.aaTariff },
    ],
  },
  {
    key: "trips",
    label: "settingsNav.group.trips",
    entries: [
      { key: "agreements", label: "agreements.title", hint: "agreements.link", href: "/settings/agreements" },
      { key: "cancellation", label: "policy.title", hint: "settingsNav.hint.cancellation", href: "/settings/cancellation" },
      { key: "inclusions", label: "incl.title", hint: "settingsNav.hint.inclusions", href: INCLUSIONS_SETTINGS_PATH },
      { key: "travel", label: "travel.settings.title", hint: "travel.settings.help", href: "/settings/travel" },
      { key: "tags", label: "tag.settings.title", hint: "settingsNav.hint.tags", href: "/settings/tags" },
    ],
  },
  {
    key: "data",
    label: "settingsNav.group.data",
    entries: [
      { key: "data", label: "data.title", hint: "data.link", href: "/settings/data" },
      { key: "import", label: "onb.imp.title", hint: "settingsNav.hint.import", href: "/settings/import", only: "owner" },
      { key: "access-log", label: "settings.accessLog", hint: "settings.accessLogHelp", href: "/settings/access-log", only: "owner" },
    ],
  },
  {
    key: "ai",
    label: "settingsNav.group.ai",
    entries: [
      { key: "ai", label: "ai.title", hint: "settingsNav.hint.ai", href: "/settings/ai" },
      { key: "add-ons", label: "addons.title", hint: "addons.link", href: CRM_ADD_ONS_PATH, only: "owner" },
      { key: "trip-planner", label: "tp.title", hint: "tp.manage", href: TRIP_PLANNER_PATH, shown: (v) => v.role === "owner" || v.role === "agent" },
    ],
  },
];

export interface OpenEntry {
  key: string;
  label: MessageKey;
  hint: MessageKey;
  href: string;
}

export interface SettingsGroup {
  key: SettingsGroupKey;
  label: MessageKey;
  /** The entries the member opens. */
  open: OpenEntry[];
  /** The owner's entries, by name, for a member who is not the owner (never a link). */
  locked: MessageKey[];
}

/** The settings of one member: what opens, and what is the owner's. A group with neither is left out. */
export function settingsGroups(viewer: SettingsViewer): SettingsGroup[] {
  return GROUPS.map((g) => {
    const open: OpenEntry[] = [];
    const locked: MessageKey[] = [];
    for (const e of g.entries) {
      if (e.shown && !e.shown(viewer)) continue;
      if (e.only === "owner" && viewer.role !== "owner") {
        locked.push(e.label);
        continue;
      }
      const href = typeof e.href === "function" ? e.href(viewer) : e.href;
      if (href) open.push({ key: e.key, label: e.label, hint: e.hint, href });
    }
    return { key: g.key, label: g.label, open, locked };
  }).filter((g) => g.open.length + g.locked.length > 0);
}

/** The href of the entry the page belongs to: the longest one the address starts with (Add-ons > Trip planner is the
 *  Trip planner), null on the index. */
export function currentEntry(hrefs: readonly string[], pathname: string): string | null {
  const matches = hrefs.filter((h) => pathname === h || pathname.startsWith(`${h}/`));
  return matches.sort((a, b) => b.length - a.length)[0] ?? null;
}
