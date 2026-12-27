// web/components/settings/SettingsPage.tsx — AA-1335: the frame of one settings page: its title and its sections, at one
// width for every page. The sub-nav beside it is the layout's (app/(crm)/settings/layout.tsx), so a page has no "back to
// Settings" link of its own. AA-1238: the frame is the kit's SettingsPage (the width, the sticky footer with the page's one
// Save); this file only gives it the CRM's heading. The footer shows for the sections drawn with the kit SettingsSection
// and a `form` (Team, Mailbox); the other pages keep the Save of each section (SettingsSection.tsx here).
import { PageTitle } from "@/components/PageTitle";
import { SettingsPage as KitSettingsPage } from "@/app/_kit";

export function SettingsPage({ testId, title, subtitle, children }: { testId: string; title: string; subtitle?: string; children?: React.ReactNode }) {
  return (
    <KitSettingsPage testId={testId} header={<PageTitle title={title} subtitle={subtitle} />}>
      {children}
    </KitSettingsPage>
  );
}
