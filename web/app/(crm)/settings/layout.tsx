// web/app/(crm)/settings/layout.tsx — AA-1335: the settings in two panes: the sticky sub-nav (every page the member can
// open, grouped, from lib/settingsNav.ts) and the page. It also holds the unsaved-changes guard of every settings form
// (components/settings/UnsavedGuard.tsx).
import { SettingsNav } from "@/components/settings/SettingsNav";
import { UnsavedGuard } from "@/components/settings/UnsavedGuard";
import { crmContext } from "@/lib/crmContext";
import { t } from "@/lib/i18n";
import { memberSettings } from "@/lib/settingsServer";

export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  const ctx = await crmContext();
  if (ctx.apiDown) return children;
  const { lang } = ctx;
  const groups = (await memberSettings(ctx))
    .filter((g) => g.open.length > 0)
    .map((g) => ({ key: g.key, label: t(lang, g.label), links: g.open.map((e) => ({ key: e.key, label: t(lang, e.label), href: e.href })) }));
  return (
    <UnsavedGuard
      words={{
        title: t(lang, "settings.unsaved.title"),
        body: t(lang, "settings.unsaved.body"),
        leave: t(lang, "settings.unsaved.leave"),
        stay: t(lang, "settings.unsaved.stay"),
      }}
    >
      <div data-settings="panes" data-testid="settings-panes">
        <SettingsNav groups={groups} label={t(lang, "settingsNav.label")} menuLabel={t(lang, "settingsNav.menu")} menuOnLabel={t(lang, "settingsNav.menuOn")} />
        <div data-settings="page">{children}</div>
      </div>
    </UnsavedGuard>
  );
}
