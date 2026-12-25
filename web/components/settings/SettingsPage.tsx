// web/components/settings/SettingsPage.tsx — AA-1335: the frame of one settings page: its title and its sections, at one
// width for every page (the pages had 820, 900 and 980 px, so the edge moved from page to page). The sub-nav beside it
// is the layout's (app/(crm)/settings/layout.tsx), so a page has no "back to Settings" link of its own. Server-safe and
// free of CRM code, as is SettingsSection.tsx: both can move into the kit as its SettingsPage (AA-1238).
import { PageTitle } from "@/components/PageTitle";
import { SPACE } from "@/app/_kit";

const WIDTH = 920;

export function SettingsPage({ testId, title, subtitle, children }: { testId: string; title: string; subtitle?: string; children?: React.ReactNode }) {
  return (
    <div data-testid={testId} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: SPACE.md, maxWidth: WIDTH }}>
      <PageTitle title={title} subtitle={subtitle} />
      {children}
    </div>
  );
}
