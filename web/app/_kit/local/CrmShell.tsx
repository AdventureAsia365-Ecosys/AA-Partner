"use client";
// web/app/_kit/local/CrmShell.tsx
// AA-935 — the agency shell (design v3 §2.2 / §2.3, mockup A-00): [sidebar | topbar over main]. The sidebar mirrors
// the portal's (ink ground, gold active rule): agency card on top, HOME, CRM, MONEY, GROW, the CONTENT STUDIO
// cross-link to the portal (Fix C10), Settings and Help. Below 900 px it is an off-canvas drawer (CSS in
// app/globals.css, data-crm hooks). The shell owns only the drawer state; everything else comes from the server.
// S264: the titled groups (CRM, Money, Grow, Content studio) fold through the kit NavGroup + useNavGroups (core,
// scope "crm-web"): folded unless the user opened them, the group of the current page open on arrival. Home and
// Settings have no title and stay open. The CRM sidebar has no icon rail (only the phone drawer), so `rail` is unset.
// AA-1036 (R3 slice 1, root ADR 0019 d7): the Content studio group is the app switcher ("Apps"): the Content studio
// when the person may open it, and the add-ons the CRM cannot open yet with "Request add-on" (lib/apps.ts). Links
// between apps stay plain <a> (a full page load).
// AA-1008 (S6e, root ADR 0016 decision 1): the frame is the kit core ShellFrame (layout, the drawer below 900 px with
// its backdrop and Esc, the <main>, the footer slot; scroll "document": the page scrolls and the sidebar stays in
// view); this file is the CRM configuration of it: the sidebar, the topbar and the footer. Buttons are kit
// IconButtons and colours are K tokens (aa-kit lint, no suppressions).
// AA-963 (CRM-32, R35): with search on for the agency (`search`, GET /crm/v1/search/config) the search box opens the
// global search palette (components/search/SearchPalette.tsx; ⌘K / Ctrl K through the ShellFrame palette slot), and
// a search icon replaces the box on a phone. Off: the box stays a hint ("not switched on yet").
// AA-1433: the sidebar shows only the member's tabs (/me `tabs`, lib/nav.ts visibleSections) and the palette drops
// results that open a hidden tab's page.

import {
  BookOpen,
  CalendarDays,
  ChartColumn,
  CircleCheck,
  CircleHelp,
  ExternalLink,
  House,
  Inbox,
  Kanban,
  LogOut,
  Map as MapIcon,
  Megaphone,
  Menu,
  Moon,
  Palette,
  Percent,
  Plane,
  Plus,
  Search,
  Settings,
  Sun,
  SunMoon,
  Ticket,
  Truck,
  Users,
  Wallet,
  X,
  Zap,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  IconButton, K, KitLinkProvider, ListButton, space, NavGroup, ShellFrame, ToastProvider, useNavGroups, useThemeChoice, type ThemeChoice,
} from "@/app/_kit";
import type { DateLocale } from "@/lib/dates";
import { CRM_TERMS_PATH } from "@/lib/legal";
import type { MessageKey } from "@/lib/i18n";
import { GROUP_LABEL, GROUP_ORDER, hrefVisible, visibleSections, type IconName, type Role, type Section } from "@/lib/nav";
import { BellMenu } from "@/components/BellMenu";
import { LocaleSwitch } from "@/components/LocaleSwitch";
import { SearchPalette } from "@/components/search/SearchPalette";
import { PRODUCT_NAME } from "@/lib/product";
import { ProductBrand } from "./ProductBrand";
import type { SearchConfig } from "@/lib/search";

type Dict = Record<MessageKey, string>;

const ICONS: Record<IconName, React.ComponentType<{ size?: number; "aria-hidden"?: boolean }>> = {
  home: House,
  kanban: Kanban,
  users: Users,
  inbox: Inbox,
  check: CircleCheck,
  plane: Plane,
  calendar: CalendarDays,
  wallet: Wallet,
  ticket: Ticket,
  percent: Percent,
  chart: ChartColumn,
  megaphone: Megaphone,
  truck: Truck,
  book: BookOpen,
  zap: Zap,
  studio: Palette,
  settings: Settings,
  help: CircleHelp,
};

export interface ShellProps {
  dict: Dict;
  role: Role;
  /** AA-1433: the member's tabs from /me (null or absent on an older API: the role's matrix ceiling only). */
  tabs?: readonly string[] | null;
  agencyName: string;
  agencyCount: number;
  contentStudioHref: string | null;
  /** AA-1036: the Trip planner entry, the CRM's own Settings > Add-ons page (lib/apps.ts plannerHref, S269: a CRM-only
   *  owner has no studio); null = no entry (not the owner, who alone may ask). */
  plannerHref: string | null;
  locale: DateLocale;
  /** Dev / test: every agency is synthetic (ADR 0010 decision 3), so the agency card says so. */
  syntheticBadge: boolean;
  /** AA-963: the global search when it is on for the agency (else null: the box is a hint only). */
  search?: ShellSearch | null;
  children: React.ReactNode;
}

export interface ShellSearch {
  config: SearchConfig;
  /** CIS lists this agency among the person's studios: the palette also searches their Content pieces. */
  contentEnabled: boolean;
  tenantId: string;
  lang: "en" | "vi";
}

function isActive(section: Section, pathname: string): boolean {
  // AA-1036: the CRM home is /home ("/" is the one entry /start since AA-1261, which lands CRM roles on /home).
  if (section.key === "home") return pathname === "/" || pathname === section.path;
  return pathname === section.path || pathname.startsWith(`${section.path}/`);
}

function NavLink({ section, dict, pathname, onNavigate }: { section: Section; dict: Dict; pathname: string; onNavigate: () => void }) {
  const Icon = ICONS[section.icon];
  return (
    <Link
      href={section.path}
      data-crm="nav-item"
      aria-current={isActive(section, pathname) ? "page" : undefined}
      onClick={onNavigate}
    >
      <Icon size={16} aria-hidden />
      <span>{dict[section.label]}</span>
    </Link>
  );
}

// The kit NavGroupHeader look, aligned with the CRM nav items (20 px inset, 14 px above the title).
// AA-1199 (S300 audit Q4): the kit's 12 px group title (side-text2), only the CRM's padding here.
const groupHeaderStyle: React.CSSProperties = { padding: "14px 20px 4px" };

const THEME_NEXT: Record<ThemeChoice, ThemeChoice> = { system: "light", light: "dark", dark: "system" };

function ThemeButton({ label }: { label: string }) {
  const [choice, setChoice] = useThemeChoice();
  const Icon = choice === "light" ? Sun : choice === "dark" ? Moon : SunMoon;
  return (
    <IconButton label={`${label}: ${choice}`} onClick={() => setChoice(THEME_NEXT[choice])}>
      <Icon size={16} />
    </IconButton>
  );
}

function CrmSidebar({
  dict,
  role,
  tabs,
  agencyName,
  agencyCount,
  contentStudioHref,
  plannerHref,
  syntheticBadge,
  pathname,
  onClose,
}: Omit<ShellProps, "children" | "locale"> & { pathname: string; onClose: () => void }) {
  const sections = visibleSections(role, tabs);
  const activeGroup = sections.find((s) => isActive(s, pathname))?.group ?? null;
  const navGroups = useNavGroups("crm-web", activeGroup, pathname);
  return (
    <nav data-crm="sidebar" aria-label={dict["app.name"]}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "16px 18px 6px" }}>
        {/* AA-1437: the one brand block of both agency sidebars (lib/product.ts), as in the Content studio. */}
        <span style={{ display: "flex", alignItems: "center", gap: space(3) }}>
          <ProductBrand />
        </span>
        <span data-crm="menu-button">
          <IconButton label={dict["shell.closeMenu"]} variant="plain" onClick={onClose} style={{ color: K.sideText }}>
            <X size={18} />
          </IconButton>
        </span>
      </div>
      <div
        data-testid="crm-agency"
        style={{
          margin: "8px 12px 6px",
          padding: "9px 12px",
          borderRadius: 8,
          background: K.sidePanel,
          color: K.sideTitle,
          display: "grid",
          gap: 2,
        }}
      >
        <span style={{ fontWeight: 600, fontSize: 13, overflowWrap: "anywhere" }}>{agencyName}</span>
        <span style={{ fontSize: 11, color: K.sideText2 }}>
          {dict[`role.${role}` as MessageKey]}
          {syntheticBadge ? ` · ${dict["shell.synthetic"]}` : ""}
        </span>
        {agencyCount > 1 && (
          <Link href="/select-agency?manual=1" style={{ fontSize: 11, color: K.accent, textDecoration: "none" }}>
            {dict["shell.switchAgency"]}
          </Link>
        )}
      </div>

      {GROUP_ORDER.map((group) => {
        if (group === "studio") {
          if (!contentStudioHref && !plannerHref) return null; // AA-1036 (R3): no studio access and not the owner
          return (
            <NavGroup
              key={group}
              id={group}
              label={dict["nav.group.studio"]}
              open={navGroups.isOpen(group)}
              onToggle={() => navGroups.toggle(group)}
              testId={`crm-nav-group-${group}`}
              style={{ borderTop: `1px solid ${K.sidePanel}`, marginTop: 8 }}
              headerStyle={groupHeaderStyle}
              itemsStyle={{ gap: 0 }}
            >
              {contentStudioHref && (
                <a href={contentStudioHref} data-crm="nav-item" data-testid="crm-studio-link">
                  <Palette size={16} aria-hidden />
                  <span>{dict["nav.studio"]}</span>
                  <ExternalLink size={12} aria-hidden style={{ marginLeft: "auto", opacity: 0.7 }} />
                </a>
              )}
              {plannerHref && (
                <a href={plannerHref} data-crm="nav-item" data-testid="crm-app-planner" data-app-state="request">
                  <MapIcon size={16} aria-hidden />
                  <span>{dict["nav.planner.request"]}</span>
                  <Plus size={12} aria-hidden style={{ marginLeft: "auto", opacity: 0.7 }} />
                </a>
              )}
            </NavGroup>
          );
        }
        const items = sections.filter((s) => s.group === group);
        if (items.length === 0) return null;
        const title = GROUP_LABEL[group];
        return (
          <NavGroup
            key={group}
            id={group}
            label={title ? dict[title] : null}
            open={navGroups.isOpen(group)}
            onToggle={() => navGroups.toggle(group)}
            active={group === activeGroup}
            testId={`crm-nav-group-${group}`}
            style={group === "settings" ? { marginTop: "auto", paddingBottom: 12 } : undefined}
            headerStyle={groupHeaderStyle}
            itemsStyle={{ gap: 0 }}
          >
            {items.map((s) => (
              <NavLink key={s.key} section={s} dict={dict} pathname={pathname} onNavigate={onClose} />
            ))}
          </NavGroup>
        );
      })}
    </nav>
  );
}

export function SearchBox({ dict, onOpen }: { dict: Dict; onOpen: (() => void) | null }) {
  const style = {
    alignItems: "center",
    gap: 8,
    padding: "7px 12px",
    borderRadius: 8,
    border: `1px solid ${K.line}`,
    background: K.bg,
    color: K.muted2,
    fontSize: 13,
  } as const;
  if (!onOpen) {
    return (
      <div data-crm="search" title={dict["shell.searchSoon"]} style={style}>
        <Search size={15} aria-hidden />
        <span>{dict["shell.search"]}</span>
      </div>
    );
  }
  return (
    <>
      {/* AA-1230 (WCAG 2.5.3 label in name): no aria-label, so the name is the visible text ("Search clients, trips,
          bookings Ctrl K"); a separate label hid it from speech control. The data-crm="search" hook sits on a wrapper,
          not on the kit ListButton: the button's inline display:flex beat the globals.css phone rule, so a phone
          showed an empty dark box with only "Ctrl K" next to the search icon (S310 live check). */}
      <span data-crm="search" data-testid="crm-search-box">
        <ListButton testId="crm-search-open" onClick={onOpen} style={{ ...style, minWidth: 0, fontWeight: 400 }}>
          <Search size={15} aria-hidden />
          <span style={{ flex: 1, textAlign: "left" }}>{dict["shell.search"]}</span>
          <kbd style={{ fontSize: 11, color: K.muted, border: `1px solid ${K.line}`, borderRadius: 6, padding: "1px 6px" }}>Ctrl K</kbd>
        </ListButton>
      </span>
      <span data-crm="search-icon">
        <IconButton label={dict["search.open"]} onClick={onOpen}>
          <Search size={18} />
        </IconButton>
      </span>
    </>
  );
}

export function CrmShell({ children, locale, search, ...props }: ShellProps) {
  const pathname = usePathname() ?? "/";
  const { dict } = props;
  return (
    <ToastProvider>
      <ShellFrame
        drawerBelow={900}
        scroll="document"
        appName={PRODUCT_NAME}
        sidebarId="crm-sidebar"
        mainId="main"
        frameProps={{ "data-crm": "frame" }}
        mainProps={{ "data-crm": "main" }}
        sidebar={(c) => <CrmSidebar {...props} pathname={pathname} onClose={c.closeDrawer} />}
        palette={
          search
            ? (c) => (
                <SearchPalette
                  open={c.paletteOpen}
                  onClose={c.closePalette}
                  dict={dict}
                  config={search.config}
                  contentEnabled={search.contentEnabled}
                  tenantId={search.tenantId}
                  lang={search.lang}
                  visible={(href) => hrefVisible(href, props.role, props.tabs)}
                />
              )
            : undefined
        }
        topbar={(c) => (
          <header data-crm="topbar">
            <span data-crm="menu-button">
              <IconButton
                label={dict["shell.menu"]}
                onClick={c.openDrawer}
                aria-controls={c.sidebarId}
                aria-expanded={c.drawerOpen}
              >
                <Menu size={18} />
              </IconButton>
            </span>
            <SearchBox dict={dict} onOpen={search ? c.openPalette : null} />
            <span style={{ flex: 1 }} />
            <div data-crm="hide-phone">
              <LocaleSwitch locale={locale} label={dict["shell.language"]} next={pathname} compact />
            </div>
            <BellMenu dict={dict} />
            <ThemeButton label={dict["shell.theme"]} />
            <form action="/auth/sign-out" method="post">
              <IconButton type="submit" label={dict["shell.signOut"]} title={dict["shell.signOut"]}>
                <LogOut size={16} />
              </IconButton>
            </form>
          </header>
        )}
        footer={
          // AA-1033: the terms of use (its AI section) from every agency page; /legal/terms, never /terms (lib/legal.ts).
          <footer data-crm="footer">
            <Link href={CRM_TERMS_PATH} data-testid="crm-footer-terms">
              {dict["terms.link"]}
            </Link>
          </footer>
        }
      >
        {/* AA-1237: every kit link inside (Tabs variant="links", KpiTile href…) navigates with next/link. */}
        <KitLinkProvider component={Link}>{children}</KitLinkProvider>
      </ShellFrame>
    </ToastProvider>
  );
}
