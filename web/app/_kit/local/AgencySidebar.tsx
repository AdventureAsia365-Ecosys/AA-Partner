"use client";
// web/app/_kit/local/AgencySidebar.tsx
// AA-1450 (AA-1437 part 2) — the one sidebar of an agency, rendered by both the CRM shell (CrmShell.tsx) and the
// Content studio shell (studio/PortalShell.tsx): the brand, the agency card (name, the person's role or plan, Switch
// agency), the one menu (lib/agencyMenu.ts: the CRM tabs the person's role may open, the studio groups when the
// person may open the agency's studio, the Apps switcher with the add-ons the agency does not have yet) and the pinned
// Collapse row (a 68 px icon rail at >= 900 px, the `[` key; the kit sidebarStore, restored before paint by the root
// layout script).
//
// Look: ink panel in both themes (--aa-side-* tokens), the gold active rule; the width, the rail and the phone drawer
// sizes are app/globals.css rules on the `data-agency` hooks (globals.css loads on both route groups; studio.css only on
// the studio's). The phone drawer itself is the kit core ShellFrame's. Links into the other route group are plain <a>
// (a full page load: the CRM and the studio load different stylesheets); links inside the page's group use next/link.
// The titled groups fold through the kit NavGroup + useNavGroups, one scope for both sides (AGENCY_NAV_SCOPE).

import { useEffect } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BookOpen, CalendarDays, ChartColumn, Check, ChevronsLeft, ChevronsRight, CircleCheck, CircleHelp, Clock, ExternalLink,
  House, Inbox, Kanban, Map as MapIcon, Megaphone, Palette, Percent, Plane, Plus, Settings, Ticket, Truck, Users,
  Wallet, X, Zap,
} from "lucide-react";
import {
  IconButton, K, NavGroup, Pressable, TYPE, alpha, sans, space, useHydrated, useMediaQuery, useNavGroups, useSidebarCollapsed, useT,
  type Translator,
} from "@/app/_kit";
import {
  AGENCY_NAV_SCOPE, appEntryTestId, type AgencyHere, type AgencyMenuGroup, type MenuLinkKind,
} from "@/lib/agencyMenu";
import type { AppEntry } from "@/lib/apps";
import { NAV_MESSAGES } from "@/lib/i18nNav";
import { CRM_HOME_PATH, GROUP_LABEL, type IconName, type Section } from "@/lib/nav";
import { ProductBrand } from "./ProductBrand";
import { navActive, type NavEntry, type NavGroup as StudioGroup } from "./studio/portalNav";
import { STUDIO_MESSAGES } from "./studio/studio.messages";

type StudioT = Translator<typeof STUDIO_MESSAGES.en>;
type NavT = Translator<typeof NAV_MESSAGES.en>;

const ICONS: Record<IconName, React.ComponentType<{ size?: number }>> = {
  home: House, kanban: Kanban, users: Users, inbox: Inbox, check: CircleCheck, plane: Plane, calendar: CalendarDays,
  wallet: Wallet, ticket: Ticket, percent: Percent, chart: ChartColumn, megaphone: Megaphone, truck: Truck,
  book: BookOpen, zap: Zap, studio: Palette, settings: Settings, help: CircleHelp,
};

/** The agency card at the top: the agency, the person's role (CRM) or the plan line, and the shared chooser. */
export interface AgencyCard {
  name: string;
  detail: string;
  /** The shared agency chooser (/select-agency) when the person can open more than one agency; null hides it. */
  switchHref: string | null;
  switchLabel: string;
}

export interface AgencySidebarProps {
  here: AgencyHere;
  menu: AgencyMenuGroup<StudioGroup>[];
  card: AgencyCard | null;
  /** Where the brand leads: the home of the page's own side. */
  homeHref: string;
  /** The studio's counts next to Marketplace and My tours (studio pages only). */
  counts?: { pool: number | null; catalog: number };
  drawerOpen: boolean;
  /** A link was followed (closes the phone drawer). */
  onNavigate: () => void;
  /** The drawer's close button (below 900 px). */
  onClose: () => void;
}

/** The current page's group (its fold id), for the kit useNavGroups. */
function activeGroupId(menu: AgencyMenuGroup<StudioGroup>[], pathname: string): string | null {
  for (const g of menu) {
    if (g.kind === "crm" && g.link === "page" && g.sections.some((s) => crmActive(s, pathname))) return g.id;
    if (g.kind === "studio" && g.link === "page" && g.group.items.some((e) => navActive(e, pathname))) return g.id;
  }
  return null;
}

function crmActive(section: Section, pathname: string): boolean {
  // AA-1036: the CRM home is /home ("/" is the one entry /start since AA-1261, which lands CRM roles on /home).
  if (section.key === "home") return pathname === "/" || pathname === CRM_HOME_PATH;
  return pathname === section.path || pathname.startsWith(`${section.path}/`);
}

/** `[` toggles the rail, ignored with a modifier or while typing (input / textarea / select / contenteditable). */
function isRailKey(e: KeyboardEvent): boolean {
  if (e.key !== "[" || e.metaKey || e.ctrlKey || e.altKey) return false;
  const el = e.target as HTMLElement | null;
  return !(el && (TYPING_TAGS.has(el.tagName) || el.isContentEditable));
}
const TYPING_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

/** The hooks of the sidebar's root: the side's test id, and the CRM's data-crm="sidebar" (the phone flows read it). */
function rootHooks(here: AgencyHere): Record<string, string> {
  return here === "crm" ? { "data-crm": "sidebar", "data-testid": "crm-sidebar" } : { "data-testid": "portal-sidebar" };
}

export function AgencySidebar({ here, menu, card, homeHref, counts, drawerOpen, onNavigate, onClose }: AgencySidebarProps) {
  const t = useT(STUDIO_MESSAGES);
  const pathname = usePathname() ?? "/";
  const [collapsed, setCollapsed] = useSidebarCollapsed();
  const hydrated = useHydrated();
  // The 68 px rail is a desktop state only (globals.css: >= 900 px); below that the sidebar is the full drawer.
  const desktop = useMediaQuery("(min-width: 900px)");
  const rail = collapsed && desktop;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isRailKey(e)) return;
      e.preventDefault();
      setCollapsed(!collapsed);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [collapsed, setCollapsed]);

  return (
    <aside
      data-agency="sidebar"
      {...rootHooks(here)}
      data-open={drawerOpen ? "true" : "false"}
      data-hydrated={hydrated ? "true" : undefined}
      aria-label={t("sidebarAria")}
      style={{
        flexShrink: 0, background: K.sideBg, color: K.sideText,
        display: "flex", flexDirection: "column", gap: space(3), overflow: "hidden", fontFamily: sans,
      }}
    >
      <BrandRow t={t} homeHref={homeHref} onNavigate={onNavigate} onClose={onClose} />
      {card && <AgencyCardBlock card={card} />}
      <MenuNav here={here} menu={menu} pathname={pathname} rail={rail} counts={counts} onNavigate={onNavigate} t={t} />

      {/* Collapse (pinned: outside the scrolling nav) */}
      <div style={{ display: "flex", flexDirection: "column", gap: space(2), flex: "none" }}>
        {/* A sidebar row (the kit Pressable: no look of its own, the kit focus ring); globals.css hides it below 900 px. */}
        <Pressable
          data-agency="collapse-btn"
          data-agency-row="true"
          onClick={() => setCollapsed(!collapsed)}
          testId="agency-sidebar-collapse"
          title={collapsed ? t("expandSidebarKey") : t("collapseSidebarKey")}
          aria-label={collapsed ? t("expandSidebar") : t("collapseSidebar")}
          style={{
            display: "flex", alignItems: "center", gap: 10,
            padding: "8px 10px", borderRadius: 7, color: K.sideText2, fontSize: TYPE.caption, fontFamily: sans,
          }}
        >
          {collapsed ? <ChevronsRight size={16} /> : <ChevronsLeft size={16} />}
          <span data-agency-label="true">{t("collapse")}</span>
        </Pressable>
      </div>
    </aside>
  );
}

/** Brand → the home of this side, and the drawer's close button (below 900 px). */
function BrandRow({ t, homeHref, onNavigate, onClose }: { t: StudioT; homeHref: string; onNavigate: () => void; onClose: () => void }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: space(2), paddingBottom: space(3), borderBottom: `1px solid ${alpha(K.sideText, 10)}` }}>
      <LinkTo
        kind="page"
        href={homeHref}
        onClick={onNavigate}
        data-agency-row="true"
        aria-label={t("brandHomeAria")}
        title={t("brandHomeTitle")}
        style={{ display: "flex", alignItems: "center", gap: 10, textDecoration: "none", flex: 1, minWidth: 0 }}
      >
        {/* AA-1437: the one brand block of the agency app (lib/product.ts). */}
        <ProductBrand labelProps={{ "data-agency-label": "true" }} />
      </LinkTo>
      <span data-agency="drawer-close">
        <IconButton label={t("closeMenu")} variant="plain" onClick={onClose} style={{ color: K.sideText }}>
          <X size={18} />
        </IconButton>
      </span>
    </div>
  );
}

/** The agency card: the agency, the role or plan line, and the shared chooser (a plain <a>: outside both shells). */
function AgencyCardBlock({ card }: { card: AgencyCard }) {
  return (
    <div
      data-testid="crm-agency"
      data-agency-label="true"
      style={{ padding: "9px 12px", borderRadius: 8, background: K.sidePanel, color: K.sideTitle, display: "grid", gap: space(0.5), flex: "none" }}
    >
      <span style={{ fontWeight: 600, fontSize: TYPE.small, overflowWrap: "anywhere" }}>{card.name}</span>
      {card.detail && <span style={{ fontSize: 11, color: K.sideText2 }}>{card.detail}</span>}
      {card.switchHref && (
        <a href={card.switchHref} data-testid="agency-switch" style={{ fontSize: 11, color: K.accent, textDecoration: "none" }}>
          {card.switchLabel}
        </a>
      )}
    </div>
  );
}

/** A group's title in the UI language, or null for an untitled group (Home, Overview, Settings). */
function groupLabel(g: AgencyMenuGroup<StudioGroup>, t: StudioT, nt: NavT): string | null {
  if (!g.titled) return null;
  if (g.kind === "crm") return nt(GROUP_LABEL[g.group] ?? "nav.group.crm");
  return g.kind === "studio" ? t(g.group.label) : t("groupApps");
}

const BOTTOM_GROUP_STYLE: React.CSSProperties = {
  marginTop: "auto", paddingTop: space(2), borderTop: `1px solid ${alpha(K.sideText, 10)}`,
};

/** The scrolling menu: every group of the one agency menu, folding through the kit NavGroup (one scope). */
function MenuNav({ here, menu, pathname, rail, counts, onNavigate, t }: {
  here: AgencyHere; menu: AgencyMenuGroup<StudioGroup>[]; pathname: string; rail: boolean;
  counts?: AgencySidebarProps["counts"]; onNavigate: () => void; t: StudioT;
}) {
  const nt = useT(NAV_MESSAGES);
  const activeId = activeGroupId(menu, pathname);
  const navGroups = useNavGroups(AGENCY_NAV_SCOPE, activeId, pathname);
  return (
    <nav
      aria-label={t("navPrimary")}
      data-testid="agency-sidebar-nav"
      style={{
        flex: "1 1 auto", minHeight: 0, overflowY: "auto", overflowX: "hidden",
        // A thin, dark-surface scrollbar (the page's light track would be a white strip on the ink panel).
        scrollbarWidth: "thin", scrollbarColor: `${alpha(K.sideText, 18)} transparent`,
        display: "flex", flexDirection: "column", gap: 12,
      }}
    >
      {menu.map((g) => (
        <NavGroup
          key={g.id}
          id={g.id}
          label={groupLabel(g, t, nt)}
          open={navGroups.isOpen(g.id)}
          onToggle={() => navGroups.toggle(g.id)}
          rail={rail}
          active={g.kind === "apps" ? undefined : g.id === activeId}
          testId={g.testId}
          style={g.kind === "crm" && g.bottom ? BOTTOM_GROUP_STYLE : undefined}
          headerStyle={GROUP_TITLE_STYLE}
          headerProps={LABEL_HOOK}
        >
          <GroupItems here={here} g={g} pathname={pathname} counts={counts} onNavigate={onNavigate} t={t} nt={nt} />
        </NavGroup>
      ))}
    </nav>
  );
}

function GroupItems({ here, g, pathname, counts, onNavigate, t, nt }: {
  here: AgencyHere; g: AgencyMenuGroup<StudioGroup>; pathname: string; counts?: AgencySidebarProps["counts"];
  onNavigate: () => void; t: StudioT; nt: NavT;
}) {
  if (g.kind === "apps") return <>{g.entries.map((app) => <AppItem key={app.key} here={here} app={app} t={t} />)}</>;
  if (g.kind === "studio") {
    return <>{g.group.items.map((e) => (
      <StudioItem key={e.href} entry={e} kind={g.link} origin={g.origin} pathname={pathname} counts={counts} onClick={onNavigate} t={t} />
    ))}</>;
  }
  return <>{g.sections.map((s) => {
    const Icon = ICONS[s.icon];
    return (
      <MenuItem key={s.key} kind={g.link} href={`${g.origin}${s.path}`} label={nt(s.label)} icon={<Icon size={16} />}
        active={g.link === "page" && crmActive(s, pathname)} onClick={onNavigate} />
    );
  })}</>;
}

// The kit NavGroupHeader look with the sidebar's tighter 6 px under the title. The header carries data-agency-label so
// the collapsed-rail CSS hides it before hydration too.
const GROUP_TITLE_STYLE: React.CSSProperties = { padding: "0 10px 6px" };
const LABEL_HOOK = { "data-agency-label": "true" };

/** next/link inside the page's route group, a plain <a> into the other one (a full page load). */
function LinkTo({ kind, href, children, ...rest }: {
  kind: MenuLinkKind; href: string; children: React.ReactNode;
} & Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & Record<`data-${string}`, string | undefined>) {
  if (kind === "page") return <Link href={href} {...rest}>{children}</Link>;
  return <a href={href} {...rest}>{children}</a>;
}

/** A count as the sidebar shows it ("1,234", "999+"), or "" for none. */
function countText(count: number | undefined): string {
  if (count == null || count <= 0) return "";
  return count > 999 ? "999+" : count.toLocaleString();
}

const ITEM_STYLE: React.CSSProperties = {
  display: "flex", alignItems: "center", gap: 10, width: "100%", boxSizing: "border-box",
  padding: "7px 10px", borderRadius: 7, textDecoration: "none",
  fontSize: TYPE.small, fontWeight: 500, fontFamily: sans, position: "relative",
};

function MenuItem({ kind, href, label, icon, active, count, countLabel, onClick }: {
  kind: MenuLinkKind; href: string; label: string; icon: React.ReactNode; active: boolean;
  count?: number; countLabel?: string; onClick: () => void;
}) {
  const shown = countText(count);
  return (
    <LinkTo
      kind={kind}
      href={href}
      onClick={onClick}
      data-agency="nav-item"
      data-agency-row="true"
      aria-current={active ? "page" : undefined}
      title={label}
      style={{ ...ITEM_STYLE, ...(active ? ACTIVE_ITEM : IDLE_ITEM) }}
    >
      {active && <span aria-hidden style={ACTIVE_RULE} />}
      <span aria-hidden style={{ flexShrink: 0, opacity: active ? 1 : 0.75, position: "relative", display: "flex" }}>
        {icon}
        {shown && <span data-agency-dot="true" style={COUNT_DOT} />}
      </span>
      <span data-agency-label="true" style={LABEL_STYLE}>{label}</span>
      {kind === "app" && (
        <span data-agency-label="true" aria-hidden style={{ display: "flex", opacity: 0.5 }}><ExternalLink size={11} /></span>
      )}
      {shown && (
        <span data-agency-label="true" aria-label={countLabel}
          style={{ fontSize: 11, color: active ? K.accent : K.sideText2, fontVariantNumeric: "tabular-nums", flexShrink: 0 }}>
          {shown}
        </span>
      )}
    </LinkTo>
  );
}

const ACTIVE_ITEM: React.CSSProperties = { background: alpha(K.accent, 12), color: K.onSolid };
const IDLE_ITEM: React.CSSProperties = { color: K.sideText };
const ACTIVE_RULE: React.CSSProperties = {
  position: "absolute", left: 0, top: 8, bottom: 8, width: 2, background: K.accent, borderRadius: "0 2px 2px 0",
};
const COUNT_DOT: React.CSSProperties = {
  position: "absolute", top: -4, right: -6, width: 7, height: 7, borderRadius: 999, background: K.accent,
};
const LABEL_STYLE: React.CSSProperties = { flex: 1, minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" };

function StudioItem({ entry, kind, origin, pathname, counts, onClick, t }: {
  entry: NavEntry; kind: MenuLinkKind; origin: string; pathname: string;
  counts?: { pool: number | null; catalog: number }; onClick: () => void; t: StudioT;
}) {
  const count = entry.count && counts ? counts[entry.count] ?? undefined : undefined;
  return (
    <MenuItem
      kind={kind}
      href={`${origin}${entry.href}`}
      label={t(entry.label)}
      icon={entry.icon}
      active={kind === "page" && navActive(entry, pathname)}
      count={count}
      countLabel={count == null ? undefined : entry.count === "pool" ? t("toursAvailable", count) : t("toursCount", count)}
      onClick={onClick}
    />
  );
}

const APP_ICON: Record<AppEntry["key"], React.ReactNode> = {
  content: <Palette size={16} />,
  crm: <Users size={16} />,
  planner: <MapIcon size={16} />,
};

/** The app's name in the UI language (lib/apps.ts labels are English). */
function appName(t: StudioT, app: AppEntry): string {
  return app.key === "crm" ? t("appCrm") : app.key === "planner" ? t("appPlanner") : t("appContent");
}

/** One app switcher entry: the other app to open, or an add-on by its state (request, requested, on). Always a plain
 *  <a>: another app, or the Add-ons page. */
function AppItem({ here, app, t }: { here: AgencyHere; app: AppEntry; t: StudioT }) {
  const opens = app.state === "open";
  const name = appName(t, app);
  const label = opens ? t("appOpen", name) : app.state === "requested" ? t("appRequested", name)
    : app.state === "active" ? t("appActive", name) : t("appRequest", name);
  return (
    <a
      href={app.href}
      data-agency="nav-item"
      data-agency-row="true"
      data-testid={appEntryTestId(here, app)}
      data-app-state={app.state}
      title={app.state === "request" ? t("appRequestTitle", name) : label}
      style={ITEM_STYLE}
    >
      <span aria-hidden style={{ flexShrink: 0, opacity: 0.75, display: "flex" }}>{APP_ICON[app.key]}</span>
      <span data-agency-label="true" style={LABEL_STYLE}>{label}</span>
      <span data-agency-label="true" aria-hidden style={{ display: "flex", opacity: 0.6 }}>
        {opens ? <ExternalLink size={12} /> : app.state === "request" ? <Plus size={12} />
          : app.state === "requested" ? <Clock size={12} /> : <Check size={12} />}
      </span>
    </a>
  );
}

/** The CRM role names for the agency card (lib/i18nNav.ts). */
export function useRoleName(): (role: string) => string {
  const nt: NavT = useT(NAV_MESSAGES);
  return (role) => (role === "owner" || role === "agent" || role === "assistant" ? nt(`role.${role}`) : "");
}
