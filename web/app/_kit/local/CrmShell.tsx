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
// AA-1450 (AA-1437 part 2): the sidebar and the top bar are the agency's one sidebar and top bar (AgencySidebar.tsx,
// AgencyTopbar.tsx), the same as on a Content studio page: one menu (lib/agencyMenu.ts: the CRM tabs, the studio
// groups when the person may open the agency's studio, the Apps switcher), and one account menu (plan and billing,
// Switch agency, language, legal links, sign out). The CRM adds its crumb, its search box and its bell.
// AA-1450 (S316 live check): the Apps entries come from the layout (lib/apps.ts crmApps): the Trip planner shows its real
// add-on state (GET /crm/v1/add-ons, as the studio shows the CIS one), and a person who cannot open the agency's
// Content studio gets the offer, as the studio offers the CRM.
// AA-704: the "Ask" button of the agency assistant sits in the top bar when it is on for the member.

import { Search } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Breadcrumb, IconButton, K, KitLinkProvider, ListButton, ShellFrame, ToastProvider } from "@/app/_kit";
import type { DateLocale } from "@/lib/dates";
import { CRM_TERMS_PATH } from "@/lib/legal";
import type { MessageKey } from "@/lib/i18n";
import { agencyMenu, studioOriginOf } from "@/lib/agencyMenu";
import { CRM_ADD_ONS_PATH } from "@/lib/addOns";
import type { AppEntry } from "@/lib/apps";
import { CONTENT_STUDIO_PATH, GROUP_LABEL, activeSection, hrefVisible, type Role } from "@/lib/nav";
import { AssistantAsk } from "@/components/assistant/AssistantAsk";
import { BellMenu } from "@/components/BellMenu";
import { SearchPalette } from "@/components/search/SearchPalette";
import { PRODUCT_NAME } from "@/lib/product";
import { AgencySidebar } from "./AgencySidebar";
import { AgencyTopbar, type AgencyAccount } from "./AgencyTopbar";
import { NAV_GROUPS } from "./studio/portalNav";
import type { SearchConfig } from "@/lib/search";

type Dict = Record<MessageKey, string>;

export interface ShellProps {
  dict: Dict;
  role: Role;
  /** AA-1433: the member's tabs from /me (null or absent on an older API: the role's matrix ceiling only). */
  tabs?: readonly string[] | null;
  agencyName: string;
  agencyCount: number;
  contentStudioHref: string | null;
  /** The app switcher (lib/apps.ts crmApps, built by the layout): the Content studio (open, or the offer when the person
   *  cannot open it), and for the owner the Trip planner in its real add-on state through the CRM's own Settings >
   *  Add-ons page (AA-1036, S269: a CRM-only owner has no studio; AA-1450 S316: no hard-coded "request"). */
  apps: readonly AppEntry[];
  /** AA-1450: the one Plan and billing page (lib/plan.ts planPageHref); absent = no entry in the account menu. */
  planHref?: string | null;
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

const SWITCH_AGENCY_HREF = "/select-agency?manual=1";

/** The CRM page's crumb: the tab's group and the tab (nothing outside the tabs). */
function CrmCrumb({ dict, pathname }: { dict: Dict; pathname: string }) {
  const section = activeSection(pathname);
  if (!section) return null;
  const group = GROUP_LABEL[section.group];
  return <Breadcrumb root={group ? dict[group] : ""} title={dict[section.label]} fontSize={12.5} />;
}

export function SearchBox({ dict, onOpen }: { dict: Dict; onOpen: (() => void) | null }) {
  const style = {
    alignItems: "center",
    gap: 8,
    padding: "7px 12px",
    borderRadius: 999, // AA-1450: the one search pill of the agency top bar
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
  const { dict, role, tabs, agencyName, agencyCount, contentStudioHref, apps, planHref, syntheticBadge } = props;
  const studioOrigin = studioOriginOf(contentStudioHref, CONTENT_STUDIO_PATH) ?? "";
  const menu = agencyMenu({
    here: "crm",
    crm: { role, tabs: tabs ?? null },
    studio: contentStudioHref ? { groups: NAV_GROUPS, origin: studioOrigin } : null,
    apps,
  });
  const detail = `${dict[`role.${role}` as MessageKey]}${syntheticBadge ? ` · ${dict["shell.synthetic"]}` : ""}`;
  const switchHref = agencyCount > 1 ? SWITCH_AGENCY_HREF : null;
  const account: AgencyAccount = {
    name: agencyName, detail, locale, switchHref,
    settings: { href: "/settings", kind: "page" },
    // The studio's Plan and billing page is the other route group (a full page load); the CRM's Add-ons page is ours.
    plan: planHref ? { href: planHref, kind: planHref === CRM_ADD_ONS_PATH ? "page" : "app" } : null,
    legal: [{ href: CRM_TERMS_PATH, label: dict["terms.link"] }],
  };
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
        sidebar={(c) => (
          <AgencySidebar
            here="crm"
            menu={menu}
            card={{ name: agencyName, detail, switchHref, switchLabel: dict["shell.switchAgency"] }}
            homeHref="/home"
            drawerOpen={c.drawerOpen}
            onNavigate={c.closeDrawer}
            onClose={c.closeDrawer}
          />
        )}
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
                  visible={(href) => hrefVisible(href, role, tabs)}
                />
              )
            : undefined
        }
        topbar={(c) => (
          <AgencyTopbar
            lead={<CrmCrumb dict={dict} pathname={pathname} />}
            search={<SearchBox dict={dict} onOpen={search ? c.openPalette : null} />}
            bell={<BellMenu dict={dict} />}
            assistant={<AssistantAsk area="crm" owner={role === "owner"} studioOrigin={studioOrigin} />}
            account={account}
            onOpenMenu={c.openDrawer}
            menuControls={c.sidebarId}
            menuExpanded={c.drawerOpen}
            menuButtonProps={{ "data-crm": "menu-button" }}
          />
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
