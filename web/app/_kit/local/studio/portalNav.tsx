// web/app/_kit/local/studio/portalNav.tsx
// AA-759 — the single portal navigation model, shared by the shell sidebar, the topbar breadcrumb,
// the ⌘K palette (Pages group) and the phone bottom bar. Routes carry no T-number slug any more;
// the old slugs answer 308 in next.config.ts (OLD_SLUG_REDIRECTS there mirrors ROUTES here).
//
// Groups follow the tenant's workflow: Tours → Brand → Content → Account. AA-1338: Create and Publish are parts of My
// Content (the Create workspace; a state and an action of each piece), so they have no menu entry of their own.
// AA-1036 (R3): labels are keys of the studio messages (studio.messages.ts), shown in the UI language; `id` is the
// group's stable English name (the persisted fold state and the test ids use it).

import {
  LayoutDashboard, BookOpen, Store, Sparkles, Share2, FileText, Eye, CreditCard,
  Activity, Settings, Plug, Users, Quote, LayoutGrid, Tag,
} from "lucide-react";
import type { StudioKey } from "./studio.messages";

/** Every portal page path, in one place (links in components use these, not string literals). */
export const ROUTES = {
  dashboard: "/portal/dashboard",
  tours: "/portal/tours",
  myTours: "/portal/tours/mine",
  // AA-671 — the Marketplace's "In my catalog" view (was the Tour overview page at /portal/tours/marketplace).
  myCatalog: "/portal/tours?view=mine",
  // AA-1189 D1 — the agency's own AA prices (owner, editor), read only (lib/studio/aaPrices.ts STUDIO_AA_PRICES_PATH).
  aaPrices: "/portal/aa-prices",
  brand: "/portal/brand",
  // AA-814 — the agency's own sourced facts (prices, seasons, terms) the writer may cite.
  facts: "/portal/facts",
  content: "/portal/content",
  // AA-1338 — the Create workspace of My Content and its choices; the writer keeps its own address (a deep link).
  create: "/portal/content/create",
  createSocial: "/portal/content/create?type=social",
  createArticle: "/portal/content/create?type=article",
  createWrite: "/portal/create/write",
  // AA-1338 — the state of My Content that was the Publish page (what is ready, with the channels open), and every
  // published piece. The view ids are lib/studio/myContent.ts builtInViews.
  publish: "/portal/content?view=ready-to-publish&channels=open",
  published: "/portal/content?view=published",
  billing: "/portal/account/billing",
  activity: "/portal/account/activity",
  settings: "/portal/account/settings",
  members: "/portal/account/members",
  // AA-1036 (R3) — the agency's add-ons and the owner's request (lib/apps.ts ADD_ONS_PATH).
  addOns: "/portal/account/add-ons",
  integrations: "/portal/account/integrations",
  helpFacebook: "/portal/help/facebook",
} as const;

export interface NavEntry {
  href: string;
  /** The label: a key of STUDIO_MESSAGES. */
  label: StudioKey;
  icon: React.ReactNode;
  /** Extra words the ⌘K palette matches on. */
  keywords?: string;
  /** Other routes that belong to this entry (sub-pages), for the active state. */
  also?: string[];
  /** Which shell count to show next to the label. */
  count?: "pool" | "catalog";
  /** Titled in the topbar but not offered by ⌘K (a page that needs a deep-link parameter). */
  paletteHidden?: boolean;
}

export interface NavGroup {
  /** Stable English name (fold state, test ids). */
  id: string;
  label: StudioKey;
  items: NavEntry[];
}

export const NAV_GROUPS: NavGroup[] = [
  { id: "Overview", label: "groupOverview", items: [
    { href: ROUTES.dashboard, label: "navDashboard", icon: <LayoutDashboard size={16} />, keywords: "home overview usage quota" },
  ] },
  { id: "Tours", label: "groupTours", items: [
    // AA-671 — one Marketplace page: the catalog (Browse Tours until AA-671) and, as a view, the tenant's picked tours
    // with price and status (the "Tour overview" page until AA-671). My Tours stays the work page.
    { href: ROUTES.tours, label: "navMarketplace", icon: <Store size={16} />, keywords: "browse tours pool rewrite published search catalog overview portfolio price", count: "pool" },
    { href: ROUTES.myTours, label: "navMyTours", icon: <BookOpen size={16} />, keywords: "catalog versions rewritten export", count: "catalog" },
    // AA-1189 D1 — the agency's own AA prices per tour, season and number of travellers (the studio owner and editors).
    { href: ROUTES.aaPrices, label: "navAaPrices", icon: <Tag size={16} />, keywords: "aa prices tariff wholesale net rates agency price csv print" },
  ] },
  { id: "Brand", label: "groupBrand", items: [
    { href: ROUTES.brand, label: "navBrand", icon: <Sparkles size={16} />, keywords: "brand voice tone cta rules" },
    { href: ROUTES.facts, label: "navFacts", icon: <Quote size={16} />, keywords: "facts price season visa transfer booking terms source writer cite" },
  ] },
  { id: "Content", label: "groupContent", items: [
    { href: ROUTES.content, label: "navMyContent", icon: <Eye size={16} />, keywords: "written posts review publish wordpress", also: [ROUTES.createWrite] },
  ] },
  { id: "Account", label: "groupAccount", items: [
    { href: ROUTES.billing, label: "navBilling", icon: <CreditCard size={16} />, keywords: "plan invoice upgrade quota" },
    { href: ROUTES.activity, label: "navActivity", icon: <Activity size={16} />, keywords: "history log" },
    { href: ROUTES.settings, label: "navSettings", icon: <Settings size={16} />, keywords: "account team sign out profile" },
    // AA-978 follow-up — the workspace's members from the CIS directory (read only).
    { href: ROUTES.members, label: "navMembers", icon: <Users size={16} />, keywords: "team members users roles owner editor viewer invite" },
    // AA-1036 (R3) — the CRM and Trip planner add-ons: state, and the owner's request to Adventure Asia.
    { href: ROUTES.addOns, label: "navAddOns", icon: <LayoutGrid size={16} />, keywords: "add-ons apps crm trip planner request upgrade" },
    { href: ROUTES.integrations, label: "navIntegrations", icon: <Plug size={16} />, keywords: "wordpress facebook calendar google outlook connect channel connection" },
  ] },
];

/** Pages reachable by link only (not in the sidebar) — still titled and searchable. */
const EXTRA_PAGES: NavEntry[] = [
  { href: ROUTES.create, label: "navCreate", icon: <Sparkles size={16} />, paletteHidden: true },
  { href: ROUTES.createSocial, label: "navSocial", icon: <Share2 size={16} />, keywords: "create social slate linkedin facebook instagram tiktok email ads write" },
  { href: ROUTES.createArticle, label: "navArticles", icon: <FileText size={16} />, keywords: "create blog article write seo" },
  { href: ROUTES.publish, label: "navPublish", icon: <Eye size={16} />, keywords: "publish wordpress facebook unpublish" },
  { href: ROUTES.createWrite, label: "navWrite", icon: <Share2 size={16} />, paletteHidden: true },
  { href: ROUTES.helpFacebook, label: "navHelpFacebook", icon: <Plug size={16} />, keywords: "help facebook guide token" },
];

export function allEntries(): NavEntry[] {
  return [...NAV_GROUPS.flatMap((g) => g.items), ...EXTRA_PAGES];
}

/** Active when the path is the entry, one of its `also` routes, or below one of them. */
export function navActive(entry: Pick<NavEntry, "href" | "also">, pathname: string): boolean {
  const targets = [entry.href, ...(entry.also ?? [])];
  return targets.some((t) => pathname === t || (t !== ROUTES.tours && pathname.startsWith(t + "/")));
}

/** Topbar title for a path (a message key, null outside the nav): the most specific entry wins (Create over My
 *  Content). */
export function pageTitle(pathname: string): StudioKey | null {
  const exact = allEntries().find((e) => e.href === pathname);
  if (exact) return exact.label;
  const owner = NAV_GROUPS.flatMap((g) => g.items).find((e) => navActive(e, pathname));
  return owner?.label ?? null;
}

/** Topbar crumb root: the nav group of the page ("Help" for the help pages, "Workspace" otherwise
 *  outside the nav). */
export function pageGroup(pathname: string): StudioKey {
  const g = NAV_GROUPS.find((grp) => grp.items.some((e) => navActive(e, pathname)));
  if (g && g.id !== "Overview") return g.label;
  return pathname.startsWith("/portal/help/") ? "groupHelp" : "groupWorkspace";
}

/** Phone bottom bar: the 3 daily destinations (Create is the first action of My Content); "More" opens the drawer with everything. */
export const BOTTOM_ITEMS: NavEntry[] = [
  NAV_GROUPS[0].items[0],
  { ...NAV_GROUPS[1].items[0], label: "navBottomTours", also: [ROUTES.myTours] },
  { ...NAV_GROUPS[3].items[0], label: "navBottomContent" },
];
