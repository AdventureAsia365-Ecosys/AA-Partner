// web/app/(crm)/settings/page.tsx — Settings (A-18), the index. AA-1335: drawn from the one list of settings pages
// (lib/settingsNav.ts, the sub-nav beside it is the layout's): one card per group, each page with a line on what it is
// for. A page only the owner opens is named to the other roles with the one kit lock note (AA-1240), never as a link;
// AA prices and the Trip planner are not named at all to a member who may not see them. Below: the agency and role, and
// the language with a live date reading (AA-935, R32).
import Link from "next/link";
import { DateInput } from "@/components/DateInput";
import { LocaleSwitch } from "@/components/LocaleSwitch";
import { Panel } from "@/components/PageTitle";
import { SettingsPage } from "@/components/settings/SettingsPage";
import { K, RoleLockNote, SPACE, TYPE } from "@/app/_kit";
import { crmContext } from "@/lib/crmContext";
import { fmt, type Lang, t, type MessageKey } from "@/lib/i18n";
import type { SettingsGroup } from "@/lib/settingsNav";
import { memberSettings } from "@/lib/settingsServer";

const muted = { margin: 0, fontSize: TYPE.small, color: K.muted } as const;

function GroupCard({ group, lang }: { group: SettingsGroup; lang: Lang }) {
  return (
    <Panel title={t(lang, group.label)} testId={`settings-group-${group.key}`}>
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: SPACE.md }}>
        {group.open.map((e) => (
          <li key={e.key}>
            <Link href={e.href} style={{ fontSize: TYPE.small, fontWeight: 600, color: K.ink }} data-testid={`settings-${e.key}-link`}>
              {t(lang, e.label)}
            </Link>
            <p style={muted}>{t(lang, e.hint)}</p>
          </li>
        ))}
      </ul>
      {group.locked.length > 0 && (
        <div style={{ display: "grid", gap: SPACE.xs, marginTop: group.open.length > 0 ? SPACE.md : 0 }}>
          <p style={muted}>{fmt(t(lang, "settingsNav.locked"), { names: group.locked.map((key) => t(lang, key)).join(", ") })}</p>
          <RoleLockNote need="see" role={t(lang, "roleGate.agencyOwner")} testId={`settings-${group.key}-locked`} />
        </div>
      )}
    </Panel>
  );
}

export default async function SettingsIndexPage() {
  const ctx = await crmContext();
  if (ctx.apiDown) return null;
  const { lang, locale } = ctx;
  const groups = await memberSettings(ctx);
  return (
    <SettingsPage testId="crm-settings" title={t(lang, "settings.title")} subtitle={t(lang, "settings.more")}>
      <Panel title={t(lang, "settings.agency")}>
        <dl style={{ display: "grid", gridTemplateColumns: "max-content 1fr", gap: `${SPACE.xs} ${SPACE.lg}`, margin: 0, fontSize: TYPE.small }}>
          <dt style={{ color: K.muted }}>{t(lang, "settings.agency")}</dt>
          <dd style={{ margin: 0, color: K.ink, overflowWrap: "anywhere" }} data-testid="settings-agency-name">
            {ctx.me.display_name}
          </dd>
          <dt style={{ color: K.muted }}>{t(lang, "settings.role")}</dt>
          <dd style={{ margin: 0, color: K.ink }}>{t(lang, `role.${ctx.role}` as MessageKey)}</dd>
        </dl>
      </Panel>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(280px, 100%), 1fr))", gap: SPACE.md }}>
        {groups.map((g) => (
          <GroupCard key={g.key} group={g} lang={lang} />
        ))}
      </div>
      <Panel title={t(lang, "settings.language")} testId="settings-language">
        <p style={{ ...muted, marginBottom: SPACE.md }}>{t(lang, "settings.languageHelp")}</p>
        <LocaleSwitch locale={locale} label={t(lang, "settings.language")} example={t(lang, "shell.dateExample")} next="/settings" saveLabel={t(lang, "settings.save")} />
        <div style={{ marginTop: SPACE.lg }}>
          <DateInput
            locale={locale}
            name="sample_date"
            label={t(lang, "settings.tryDate")}
            help={t(lang, "settings.tryDateHelp")}
            readAs={t(lang, "settings.readAs")}
            invalid={t(lang, "settings.invalidDate")}
          />
        </div>
      </Panel>
    </SettingsPage>
  );
}
