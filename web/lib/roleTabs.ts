// web/lib/roleTabs.ts
// AA-1433 (owner meeting 17/12/2026) — the owner's "Tabs by role" card (Settings > Team): the answer of
// GET /crm/v1/settings/role-tabs (api app/role_tabs.py) and the body of its PUT. The owner always sees every tab and
// is not in the list; Home, Settings and Help are always shown (`always`). Pure, no React.

export const ROLE_TABS_PATH = "settings/role-tabs";
export const SET_ROLES = ["agent", "assistant"] as const;
export type SetRole = (typeof SET_ROLES)[number];

export interface RoleTabsRole {
  tabs: string[];
  standard: string[];
  allowed: string[];
  customised: boolean;
}

export interface RoleTabsView {
  tabs: string[];
  always: string[];
  roles: Record<SetRole, RoleTabsRole>;
}

export type RoleTabsDraft = Record<SetRole, string[]>;

export function draftOf(view: RoleTabsView): RoleTabsDraft {
  return { agent: [...view.roles.agent.tabs], assistant: [...view.roles.assistant.tabs] };
}

/** Tick or untick one tab for one role; the list keeps the catalogue order (`order`). */
export function toggle(draft: RoleTabsDraft, role: SetRole, tab: string, on: boolean, order: readonly string[]): RoleTabsDraft {
  const set = new Set(draft[role]);
  if (on) set.add(tab);
  else set.delete(tab);
  return { ...draft, [role]: order.filter((t) => set.has(t)) };
}

function same(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((t, i) => t === b[i]);
}

/** The PUT body: only the roles whose tabs changed; a role put back on exactly its standard tabs is sent as null so
 *  it follows the standard again. Null when nothing changed. */
export function bodyOf(view: RoleTabsView, draft: RoleTabsDraft): { role_tabs: Partial<Record<SetRole, string[] | null>> } | null {
  const out: Partial<Record<SetRole, string[] | null>> = {};
  for (const role of SET_ROLES) {
    const r = view.roles[role];
    if (same(draft[role], r.tabs)) continue;
    out[role] = same(draft[role], r.standard) ? null : draft[role];
  }
  return Object.keys(out).length > 0 ? { role_tabs: out } : null;
}

/** The view with the tabs last saved from this page: what a new draft differs from until the page has refreshed. */
export function savedView(view: RoleTabsView, saved: RoleTabsDraft): RoleTabsView {
  return {
    ...view,
    roles: {
      agent: { ...view.roles.agent, tabs: saved.agent },
      assistant: { ...view.roles.assistant, tabs: saved.assistant },
    },
  };
}

/** Whether the draft of `role` is its standard tab list (what the badge says: "Standard tabs" or "Your choice"). */
export function isStandard(draft: RoleTabsDraft, role: SetRole, view: RoleTabsView): boolean {
  return same(draft[role], view.roles[role].standard);
}
