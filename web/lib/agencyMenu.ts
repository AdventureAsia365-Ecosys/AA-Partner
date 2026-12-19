// web/lib/agencyMenu.ts
// AA-1450 (AA-1437 part 2) — the one menu of an agency, the same on a CRM page and on a Content studio page. Pure: the
// one agency sidebar (app/_kit/local/AgencySidebar.tsx) renders what this returns, in this order:
//
//   CRM Home              (untitled)  when the person holds a CRM role in the agency
//   Studio Overview       (untitled)  when the person may open the agency's Content studio
//   CRM, Money, Grow                  the CRM tabs the role may open (lib/nav.ts visibleSections: /me `tabs`)
//   Tours … Account                   the studio groups (portalNav.tsx NAV_GROUPS)
//   Apps                              the app switcher: the other app to open, and the add-ons the agency does not
//                                     have yet (request, requested, on; lib/apps.ts)
//   Settings, Help        (untitled, at the bottom)  CRM
//
// A group of the other route group links with a plain <a> (`link: "app"`, a full page load: the CRM and the studio
// load different stylesheets); a group of the page's own route group uses next/link (`link: "page"`). The test ids stay
// those the E2E specs read: `crm-nav-group-<group>` for a CRM group, `portal-nav-group-<id>` for a studio group, and
// the Apps group keeps the id of the shell it sits in (`crm-nav-group-studio` on a CRM page, `portal-nav-group-apps` on
// a studio page). The fold state is one scope for both (AGENCY_NAV_SCOPE): a group opened on one side stays open on
// the other.

import type { AppEntry } from "./apps";
import { GROUP_ORDER, visibleSections, type Group, type Role, type Section } from "./nav";

/** The route group the page is in. */
export type AgencyHere = "crm" | "studio";

/** The person's CRM side: their role and their tabs (/me `tabs`; null on an older API = the role's ceiling). */
export interface CrmMenuAccess {
  role: Role;
  tabs: readonly string[] | null;
}

/** A studio nav group (portalNav.tsx NavGroup): only its id and items matter here. */
export interface StudioGroupLike {
  id: string;
  items: readonly unknown[];
}

export interface AgencyMenuInput<G extends StudioGroupLike> {
  here: AgencyHere;
  /** null: no CRM role here (no CRM membership, or the CRM add-on is off): no CRM tabs. */
  crm: CrmMenuAccess | null;
  /** null: the person may not open the agency's studio (or it is not configured): no studio groups. */
  studio: { groups: readonly G[]; origin: string } | null;
  /** The app switcher (lib/apps.ts studioApps / crmApps); the current app is left out. */
  apps: readonly AppEntry[];
  /** Where the CRM pages live ("" = same origin, the agency host). */
  crmOrigin?: string;
}

/** How a group's links open: next/link inside the page's own route group, a plain <a> into the other one. */
export type MenuLinkKind = "page" | "app";

interface GroupBase {
  /** The fold id (kit useNavGroups, scope AGENCY_NAV_SCOPE). */
  id: string;
  testId: string;
  /** Untitled groups (Home, Overview, Settings) have no header and never fold. */
  titled: boolean;
}

export interface CrmMenuGroup extends GroupBase {
  kind: "crm";
  group: Group;
  sections: Section[];
  link: MenuLinkKind;
  origin: string;
  /** Settings and Help sit at the bottom of the sidebar. */
  bottom: boolean;
}

export interface StudioMenuGroup<G> extends GroupBase {
  kind: "studio";
  group: G;
  link: MenuLinkKind;
  origin: string;
}

export interface AppsMenuGroup extends GroupBase {
  kind: "apps";
  entries: AppEntry[];
}

export type AgencyMenuGroup<G> = CrmMenuGroup | StudioMenuGroup<G> | AppsMenuGroup;

/** The kit fold-state scope of the one agency menu (localStorage `aa_nav_groups:agency`). */
export const AGENCY_NAV_SCOPE = "agency";

/** The fold id of a studio group: the kit's navGroupId of its English name ("Tours" -> "tours"). */
export function studioGroupId(id: string): string {
  return id.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "group";
}

function crmGroup(group: Group, sections: Section[], link: MenuLinkKind, origin: string): CrmMenuGroup | null {
  const items = sections.filter((s) => s.group === group);
  if (items.length === 0) return null;
  return {
    kind: "crm", id: group, testId: `crm-nav-group-${group}`, titled: group !== "home" && group !== "settings",
    group, sections: items, link, origin: link === "app" ? origin : "", bottom: group === "settings",
  };
}

function studioGroup<G extends StudioGroupLike>(g: G, index: number, link: MenuLinkKind, origin: string): StudioMenuGroup<G> | null {
  if (g.items.length === 0) return null;
  return {
    kind: "studio", id: studioGroupId(g.id), testId: `portal-nav-group-${g.id.toLowerCase()}`, titled: index > 0,
    group: g, link, origin: link === "app" ? origin : "",
  };
}

function appsGroup(here: AgencyHere, apps: readonly AppEntry[]): AppsMenuGroup | null {
  const entries = apps.filter((a) => a.state !== "current");
  if (entries.length === 0) return null;
  return { kind: "apps", id: "apps", titled: true, entries, testId: here === "crm" ? "crm-nav-group-studio" : "portal-nav-group-apps" };
}

/** The CRM groups between Home and Settings (CRM, Money, Grow). */
const CRM_MIDDLE: readonly Group[] = GROUP_ORDER.filter((g) => g !== "home" && g !== "studio" && g !== "settings");

export function agencyMenu<G extends StudioGroupLike>(input: AgencyMenuInput<G>): AgencyMenuGroup<G>[] {
  const { here, crm, studio } = input;
  const crmLink: MenuLinkKind = here === "crm" ? "page" : "app";
  const studioLink: MenuLinkKind = here === "studio" ? "page" : "app";
  const sections = crm ? visibleSections(crm.role, crm.tabs) : [];
  const crmOrigin = input.crmOrigin ?? "";
  const studioOrigin = studio?.origin ?? "";
  const [overview, ...studioRest] = studio ? studio.groups : [];
  const groups: (AgencyMenuGroup<G> | null)[] = [
    crmGroup("home", sections, crmLink, crmOrigin),
    overview ? studioGroup(overview, 0, studioLink, studioOrigin) : null,
    ...CRM_MIDDLE.map((g) => crmGroup(g, sections, crmLink, crmOrigin)),
    ...studioRest.map((g, i) => studioGroup(g, i + 1, studioLink, studioOrigin)),
    appsGroup(here, input.apps),
    crmGroup("settings", sections, crmLink, crmOrigin),
  ];
  return groups.filter((g): g is AgencyMenuGroup<G> => g !== null);
}

/** The test id of an app switcher entry: the ids the E2E specs read for the app that opens, else by host and app. */
export function appEntryTestId(here: AgencyHere, app: AppEntry): string {
  if (app.state === "open" && app.key === "crm") return "portal-crm-link";
  if (app.state === "open" && app.key === "content") return "crm-studio-link";
  return `${here === "crm" ? "crm" : "portal"}-app-${app.key}`;
}

/** The studio origin from the CRM's studio link (lib/nav.ts contentStudioHref: a same-origin path or an absolute URL
 *  ending in the studio path), or null without a link. */
export function studioOriginOf(studioHref: string | null, studioPath: string): string | null {
  if (!studioHref) return null;
  return studioHref.endsWith(studioPath) ? studioHref.slice(0, studioHref.length - studioPath.length) : "";
}
