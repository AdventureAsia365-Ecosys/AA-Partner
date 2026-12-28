"use client";
// web/components/team/RoleTabsMatrix.tsx — AA-1433 (owner meeting 17/12/2026): Settings > Team, the owner's "Tabs by
// role". One group of kit Checkboxes per role (agent, assistant): a ticked tab is in that role's menu. A tab the
// permission matrix keeps from a role is shown disabled ("Not for this role"). "Use the standard tabs" puts a role back
// on its standard list. PUT /crm/v1/settings/role-tabs (owner only, one audit event naming the field); members see
// their new menu on their next page. The owner always sees every tab; Home, Settings and Help are always shown.
import { useRouter } from "next/navigation";
import { Badge, Button, Checkbox, K, RADIUS, SettingsSection, SPACE, TYPE, useHydrated, useKitForm } from "@/app/_kit";
import { bffSend } from "@/lib/bffClient";
import { t, type Lang, type MessageKey } from "@/lib/i18n";
import { SECTIONS } from "@/lib/nav";
import { bodyOf, draftOf, isStandard, ROLE_TABS_PATH, savedView, SET_ROLES, toggle, type RoleTabsDraft, type RoleTabsView, type SetRole } from "@/lib/roleTabs";

function labelOf(lang: Lang, key: string): string {
  const section = SECTIONS.find((s) => s.key === key);
  return section ? t(lang, section.label) : key;
}

/** AA-1238: saved by the page's one Save (kit SettingsPage). */
export function RoleTabsMatrix({ view, lang }: { view: RoleTabsView; lang: Lang }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const form = useKitForm<RoleTabsDraft>({
    initial: draftOf(view),
    onSubmit: async (draft, saved) => {
      const body = bodyOf(savedView(view, saved), draft);
      if (!body) return { ok: true };
      const res = await bffSend("PUT", ROLE_TABS_PATH, body);
      if (!res.ok) return { ok: false, message: res.redirecting ? undefined : t(lang, "roleTabs.error") };
      router.refresh();
      return { ok: true, message: t(lang, "roleTabs.saved") };
    },
  });
  const draft = form.values;

  function roleGroup(role: SetRole) {
    const r = view.roles[role];
    const allowed = new Set(r.allowed);
    const custom = !isStandard(draft, role, view);
    return (
      <fieldset
        key={role}
        data-testid={`role-tabs-${role}`}
        style={{ border: `1px solid ${K.line}`, borderRadius: RADIUS.md, margin: 0, padding: SPACE.md, display: "grid", gap: SPACE.sm, minWidth: 0 }}
        disabled={!hydrated || form.submitting}
      >
        <legend style={{ fontSize: TYPE.small, fontWeight: 600, color: K.ink, padding: `0 ${SPACE.xs}` }}>
          {t(lang, `role.${role}` as MessageKey)}{" "}
          <Badge tone={custom ? "info" : "neutral"}>{t(lang, custom ? "roleTabs.customNote" : "roleTabs.standardNote")}</Badge>
        </legend>
        {view.tabs.map((tab) => {
          const ok = allowed.has(tab);
          return (
            <Checkbox
              key={tab}
              checked={ok && draft[role].includes(tab)}
              disabled={!ok}
              onChange={(e) => form.set(role, toggle(draft, role, tab, e.target.checked, view.tabs)[role])}
              label={ok ? labelOf(lang, tab) : `${labelOf(lang, tab)} · ${t(lang, "roleTabs.notForRole")}`}
              data-testid={`role-tabs-${role}-${tab}`}
            />
          );
        })}
        <div>
          <Button
            size="sm"
            variant="ghost"
            testId={`role-tabs-${role}-reset`}
            onClick={() => form.set(role, [...r.standard])}
          >
            {t(lang, "roleTabs.reset")}
          </Button>
        </div>
      </fieldset>
    );
  }

  return (
    <SettingsSection title={t(lang, "roleTabs.title")} description={t(lang, "roleTabs.help")} form={form} testId="role-tabs-setting">
      <div style={{ display: "grid", gap: SPACE.md, gridTemplateColumns: "repeat(auto-fit, minmax(min(240px, 100%), 1fr))" }}>
        {SET_ROLES.map(roleGroup)}
      </div>
    </SettingsSection>
  );
}
