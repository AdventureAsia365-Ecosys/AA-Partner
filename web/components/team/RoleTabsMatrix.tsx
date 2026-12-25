"use client";
// web/components/team/RoleTabsMatrix.tsx — AA-1433 (owner meeting 17/12/2026): Settings > Team, the owner's "Tabs by
// role". One group of kit Checkboxes per role (agent, assistant): a ticked tab is in that role's menu. A tab the
// permission matrix keeps from a role is shown disabled ("Not for this role"). "Use the standard tabs" puts a role back
// on its standard list. PUT /crm/v1/settings/role-tabs (owner only, one audit event naming the field); members see
// their new menu on their next page. The owner always sees every tab; Home, Settings and Help are always shown.
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge, Button, Checkbox, K, RADIUS, SPACE, TYPE, useHydrated } from "@/app/_kit";
import { Panel } from "@/components/PageTitle";
import { useUnsavedFlag } from "@/components/settings/UnsavedGuard";
import { bffSend } from "@/lib/bffClient";
import { t, type Lang, type MessageKey } from "@/lib/i18n";
import { SECTIONS } from "@/lib/nav";
import { bodyOf, draftOf, isStandard, ROLE_TABS_PATH, SET_ROLES, toggle, type RoleTabsView, type SetRole } from "@/lib/roleTabs";

function labelOf(lang: Lang, key: string): string {
  const section = SECTIONS.find((s) => s.key === key);
  return section ? t(lang, section.label) : key;
}

export function RoleTabsMatrix({ view, lang }: { view: RoleTabsView; lang: Lang }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [draft, setDraft] = useState(() => draftOf(view));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "danger" | "success"; text: string } | null>(null);
  const body = bodyOf(view, draft);
  useUnsavedFlag(body !== null);

  async function save() {
    if (!body) return;
    setBusy(true);
    setMessage(null);
    const res = await bffSend("PUT", ROLE_TABS_PATH, body);
    setBusy(false);
    if (!res.ok) {
      if (!res.redirecting) setMessage({ tone: "danger", text: t(lang, "roleTabs.error") });
      return;
    }
    setMessage({ tone: "success", text: t(lang, "roleTabs.saved") });
    router.refresh();
  }

  function roleGroup(role: SetRole) {
    const r = view.roles[role];
    const allowed = new Set(r.allowed);
    const custom = !isStandard(draft, role, view);
    return (
      <fieldset
        key={role}
        data-testid={`role-tabs-${role}`}
        style={{ border: `1px solid ${K.line}`, borderRadius: RADIUS.md, margin: 0, padding: SPACE.md, display: "grid", gap: SPACE.sm, minWidth: 0 }}
        disabled={!hydrated || busy}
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
              onChange={(e) => setDraft((d) => toggle(d, role, tab, e.target.checked, view.tabs))}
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
            onClick={() => setDraft((d) => ({ ...d, [role]: [...r.standard] }))}
          >
            {t(lang, "roleTabs.reset")}
          </Button>
        </div>
      </fieldset>
    );
  }

  return (
    <Panel title={t(lang, "roleTabs.title")} testId="role-tabs-setting">
      <form
        data-hydrated={hydrated ? "true" : undefined}
        style={{ display: "grid", gap: SPACE.md }}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <p style={{ margin: 0, fontSize: TYPE.caption, color: K.muted }}>{t(lang, "roleTabs.help")}</p>
        <div style={{ display: "grid", gap: SPACE.md, gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))" }}>
          {SET_ROLES.map(roleGroup)}
        </div>
        {message && (
          <p role="status" style={{ margin: 0, fontSize: TYPE.small, color: message.tone === "danger" ? K.danger : K.success }}>
            {message.text}
          </p>
        )}
        <div>
          <Button type="submit" size="sm" disabled={!hydrated || busy || !body} testId="role-tabs-save">
            {t(lang, "roleTabs.save")}
          </Button>
        </div>
      </form>
    </Panel>
  );
}
