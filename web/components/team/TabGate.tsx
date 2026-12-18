"use client";
// web/components/team/TabGate.tsx — AA-1433 (owner meeting 17/12/2026): a page of a tab the member does not see (the
// agency owner sets the tabs of each role, Settings > Team) shows "This page is not in your menu" instead of the page,
// however it was reached: a link inside another page, a bookmark or a typed address. A client gate on the current path
// (usePathname), because the shared CRM layout is not rendered again on an in-app navigation. A menu rule, not a
// permission: the API still answers every call by the permission matrix on its own.
import Link from "next/link";
import { usePathname } from "next/navigation";
import { EmptyState, SPACE, TYPE } from "@/app/_kit";
import { t, type Lang } from "@/lib/i18n";
import { CRM_HOME_PATH, hiddenSection, type Role } from "@/lib/nav";

export function TabGate({
  role,
  tabs,
  lang,
  children,
}: {
  role: Role;
  tabs: readonly string[] | null;
  lang: Lang;
  children: React.ReactNode;
}) {
  const pathname = usePathname() ?? "/";
  if (!hiddenSection(pathname, role, tabs)) return <>{children}</>;
  return (
    <div data-testid="crm-tab-not-shown" style={{ display: "grid", gap: SPACE.md, maxWidth: 720 }}>
      <EmptyState
        title={t(lang, "roleTabs.hidden.title")}
        description={t(lang, "roleTabs.hidden.body")}
        action={
          <Link href={CRM_HOME_PATH} style={{ fontSize: TYPE.small }} data-testid="crm-tab-not-shown-home">
            {t(lang, "roleTabs.hidden.home")}
          </Link>
        }
      />
    </div>
  );
}
