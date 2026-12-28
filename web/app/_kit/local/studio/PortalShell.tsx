"use client";
// web/app/_kit/local/studio/PortalShell.tsx
// AA-759 — the single tenant-portal shell, on the UI kit (same shape as the admin AdminShell,
// AA-752): [sidebar | topbar over <main>], a ⌘K / Ctrl K command palette, a phone bottom bar, the
// kit toast. app/portal/layout.tsx renders it once around every portal page.
//
// Responsive behaviour is CSS: below 900 px the sidebar is an off-canvas drawer opened from the topbar ☰ or the bottom
// bar "More" (the kit core ShellFrame: drawer, backdrop, Esc, the palette's ⌘K / Ctrl K, the <main>; AA-1008 S6e);
// below 768 px the bottom bar shows and the search pill becomes an icon (studio.css, the `data-pshell` hooks). No JS
// media query, so the server HTML is already right on a phone. This file is the studio's configuration of the
// ShellFrame: its slots, the shell data and the topbar search text the Marketplace catalog reads (`globalSearch`).
// AA-1450: the sidebar and the top bar are the agency's one sidebar and top bar (../AgencySidebar.tsx,
// ../AgencyTopbar.tsx), the same as on a CRM page: the studio adds its crumb, its search pill, its activity bell, its
// counts and the person's CRM tabs (GET /api/studio/apps crm_role, crm_tabs). The phone bottom bar stays the studio's.

import { useCallback, useMemo, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ShellFrame, ToastProvider, useT, useToast } from "@/app/_kit";
import { PortalShellContext, type PortalShellValue } from "@/app/(studio)/portal/_components/PortalShellContext";
import NotificationsBell from "@/app/(studio)/portal/_components/NotificationsBell";
import { AgencySidebar, useRoleName } from "../AgencySidebar";
import { AgencyTopbar, type AgencyAccount } from "../AgencyTopbar";
import { PortalBottomNav } from "./PortalBottomNav";
import { PortalCommandPalette } from "./PortalCommandPalette";
import { NAV_GROUPS, ROUTES } from "./portalNav";
import { StudioCrumb, StudioSearch } from "./StudioTopbarParts";
import { STUDIO_MESSAGES } from "./studio.messages";
import { useStudioLocale } from "./StudioLang";
import { STUDIO_APPS_KEY, SWITCH_AGENCY_HREF, fetchStudioApps } from "./studioApps";
import { MY_VERSIONS_KEY, useActivityView, useBilling, useCatalog, usePoolTotal, useTenantMe } from "./useShellData";
import { AssistantAsk } from "@/components/assistant/AssistantAsk";
import { agencyMenu } from "@/lib/agencyMenu";
import { planName } from "@/lib/plan";
import { PRODUCT_NAME } from "@/lib/product";
import { PRIVACY_PATH, TERMS_PATH } from "@/lib/studio/legal";

export function PortalShell({ children }: { children: React.ReactNode }) {
  return (
    <ToastProvider>
      <StudioShell>{children}</StudioShell>
    </ToastProvider>
  );
}

function StudioShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const qc = useQueryClient();
  const toast = useToast();

  const [globalSearch, setGlobalSearch] = useState("");

  const { tenantName, planTier, status: tenantStatus } = useTenantMe();
  const poolTotal = usePoolTotal();
  const { versions, count: catTotal, failed: versionsFailed } = useCatalog();
  const { billing, status: billingStatus, retry: retryBilling } = useBilling();
  const activity = useActivityView(billing, versions, versionsFailed);

  const searchTours = useCallback((q: string) => {
    setGlobalSearch(q);
    // AA-671 — the search runs in the Marketplace's catalog view: also leave its "In my catalog" view (?view=mine).
    const onCatalog = pathname === ROUTES.tours && !window.location.search.includes("view=mine");
    if (!onCatalog) router.push(ROUTES.tours);
  }, [pathname, router]);

  const showToast = useCallback((msg: string) => toast.success(msg), [toast]);
  const refreshCatalogCount = useCallback(() => {
    qc.invalidateQueries({ queryKey: MY_VERSIONS_KEY });
  }, [qc]);

  const value: PortalShellValue = useMemo(() => ({
    tenantName, planTier, tenantStatus, poolTotal, catTotal, billing, billingStatus, retryBilling, activity,
    globalSearch, refreshCatalogCount, showToast,
  }), [tenantName, planTier, tenantStatus, poolTotal, catTotal, billing, billingStatus, retryBilling, activity,
    globalSearch, refreshCatalogCount, showToast]);

  // AA-1450: one call for the sidebar's menu (the CRM tabs, the add-ons) and the account menu (Switch agency).
  const { data: apps } = useQuery({ queryKey: STUDIO_APPS_KEY, queryFn: fetchStudioApps, staleTime: 5 * 60_000, retry: false });
  const t = useT(STUDIO_MESSAGES);
  const roleName = useRoleName();
  const locale = useStudioLocale();
  const menu = useMemo(() => agencyMenu({
    here: "studio",
    crm: apps?.crmRole ? { role: apps.crmRole, tabs: apps.crmTabs } : null,
    studio: { groups: NAV_GROUPS, origin: "" },
    apps: apps?.apps ?? [],
  }), [apps]);
  // AA-1437: the one plan name (lib/plan.ts), formatted as on every other page.
  const planLine = planTier ? t("plan", planName(planTier)) : "";
  const switchHref = apps?.switchAgency ? SWITCH_AGENCY_HREF : null;
  const account: AgencyAccount = {
    name: tenantName, detail: planLine, locale, switchHref,
    settings: { href: ROUTES.settings, kind: "page" }, plan: { href: ROUTES.billing, kind: "page" },
    // AA-885/AA-886 — the studio's draft legal pages.
    legal: [{ href: PRIVACY_PATH, label: t("privacy") }, { href: TERMS_PATH, label: t("terms") }],
  };

  return (
    <PortalShellContext.Provider value={value}>
      <ShellFrame
        drawerBelow={900}
        appName={PRODUCT_NAME}
        sidebarId="portal-sidebar"
        mainId="main"
        frameProps={{ "data-pshell": "frame" }}
        mainProps={{ "data-pshell": "main" }}
        sidebar={(c) => (
          <AgencySidebar
            here="studio"
            menu={menu}
            card={tenantName ? {
              name: tenantName, detail: apps?.crmRole ? roleName(apps.crmRole) : planLine,
              switchHref, switchLabel: t("switchAgency"),
            } : null}
            homeHref={ROUTES.dashboard}
            counts={{ pool: poolTotal, catalog: catTotal }}
            drawerOpen={c.drawerOpen}
            onNavigate={() => { c.closeDrawer(); setGlobalSearch(""); }}
            onClose={c.closeDrawer}
          />
        )}
        topbar={(c) => (
          <AgencyTopbar
            lead={<StudioCrumb />}
            search={<StudioSearch onOpen={c.openPalette} />}
            bell={<NotificationsBell activity={activity} />}
            assistant={<AssistantAsk area="studio" owner={apps?.crmRole === "owner"} studioOrigin="" />}
            account={account}
            onOpenMenu={c.openDrawer}
            menuControls={c.sidebarId}
            menuExpanded={c.drawerOpen}
          />
        )}
        bottomNav={(c) => <PortalBottomNav onOpenMore={c.openDrawer} />}
        palette={(c) => <PortalCommandPalette open={c.paletteOpen} onClose={c.closePalette} onSearchTours={searchTours} />}
      >
        {children}
      </ShellFrame>
    </PortalShellContext.Provider>
  );
}
