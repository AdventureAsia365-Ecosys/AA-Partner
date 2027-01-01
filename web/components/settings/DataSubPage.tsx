// web/components/settings/DataSubPage.tsx — AA-1336: the frame of a page under Settings > Data and privacy: its title, the
// link back to the hub, and for a page only the owner reads the kit lock note in place of its content.
import { RoleLockNote } from "@/app/_kit";
import { SettingsPage } from "@/components/settings/SettingsPage";
import { DATA_PAGES } from "@/lib/dataHub";
import { t, type Lang } from "@/lib/i18n";

export function DataSubPage({ page, locked = false, lang, children }: {
  page: "requests" | "trash" | "exports" | "rules";
  /** The role may not read this page (the page made no call). */
  locked?: boolean;
  lang: Lang;
  children?: React.ReactNode;
}) {
  return (
    <SettingsPage
      testId={`crm-data-${page}`}
      title={t(lang, `dataHub.${page}.title`)}
      subtitle={t(lang, `dataHub.${page}.subtitle`)}
      back={{ href: DATA_PAGES.hub, label: t(lang, "dataHub.back") }}
    >
      {locked ? <RoleLockNote need="see" role={t(lang, "roleGate.agencyOwner")} testId={`data-${page}-owner-only`} /> : children}
    </SettingsPage>
  );
}
