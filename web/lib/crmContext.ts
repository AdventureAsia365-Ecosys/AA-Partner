// web/lib/crmContext.ts
// AA-935 — the signed-in agency context of one request, shared by the (crm) layout and its pages through React
// cache() (one /me and one /memberships call per request, whatever reads it). The UI language is the person's own
// choice or English (AA-936, owner rule S249): the agency's default_locale from /me does not change it. Redirects
// when the request cannot be served: no configuration -> /signed-out, no valid access token -> /auth/refresh, no agency picked or no longer a
// member -> the chooser (a locked agency -> the chooser with "This agency is locked by AA", AA-941). An unreachable API is returned as `apiDown` so the layout can show an error state; so is an
// API that still answers 401 right after a refresh (`reason: "refused"`, one-shot marker in lib/hosts.ts), which
// would otherwise loop page -> /auth/refresh -> page. AA-1189 D6: an agency whose CRM plan ended past its grace period
// -> /plan-ended (lib/planLapse.ts).

import { redirect } from "next/navigation";
import { cache } from "react";
import { fetchMe, fetchMemberships, type Me, type Membership } from "./crmApi";
import type { DateLocale } from "./dates";
import { hasRefreshMarker, withRefreshMarker } from "./hosts";
import { refreshPath, SESSION_REVOKED } from "./reauth";
import type { Lang } from "./i18n";
import { isRole, tabRefused, type Role } from "./nav";
import { PLAN_ENDED_PATH, planEnded } from "./planLapse";
import { serverContext } from "./serverContext";
import { accessValid } from "./session";
import type { WebConfig } from "./config";

export type CrmContext =
  | { apiDown: true; reason: "down" | "refused" | "hidden"; lang: Lang; locale: DateLocale; cfg: WebConfig }
  | {
      apiDown: false;
      cfg: WebConfig;
      lang: Lang;
      locale: DateLocale;
      me: Me;
      role: Role;
      memberships: Membership[];
      path: string;
    };

/** Where a /me answer sends the page instead: the chooser for an unknown role; AA-1189 D6: the "plan ended" page once
 *  the CRM plan ended past its grace period. null = serve the page. */
export function elsewhere(me: Me, back: string): string | null {
  if (!isRole(me.member_role)) return `/select-agency?next=${back}&manual=1`;
  return planEnded(me) ? PLAN_ENDED_PATH : null;
}

/** The API refused the token: renew once through /auth/refresh (AA-1399: with `revoked=1` when the person's sessions
 *  were ended, so the refresh ends this one too). Returns only when this page is already the one back from a renewal. */
function refreshOnce(path: string, detail: string): void {
  if (detail === SESSION_REVOKED) redirect(refreshPath(path, SESSION_REVOKED));
  if (!hasRefreshMarker(path)) redirect(`/auth/refresh?next=${encodeURIComponent(withRefreshMarker(path))}`);
}

export const crmContext = cache(async (): Promise<CrmContext> => {
  const base = await serverContext();
  const { cfg, session, path } = base;
  const back = encodeURIComponent(path);
  if (!cfg.authConfigured) redirect("/signed-out?reason=unavailable");
  if (!accessValid(session)) redirect(`/auth/refresh?next=${back}`);
  if (!session.tid) redirect(`/auth/agency?next=${back}`);
  const me = await fetchMe(cfg, session);
  if (!me.ok) {
    if (me.status === 401) {
      refreshOnce(path, me.detail);
      return { apiDown: true, reason: "refused", cfg, lang: base.lang, locale: base.locale };
    }
    // AA-941: AA locked the agency (L1 console) -> the chooser says so instead of a bare list.
    if (me.status === 403 && me.detail === "tenant_locked") redirect(`/select-agency?next=${back}&manual=1&locked=1`);
    if (me.status === 403 || me.status === 409 || me.status === 400) redirect(`/select-agency?next=${back}&manual=1`);
    return { apiDown: true, reason: "down", cfg, lang: base.lang, locale: base.locale };
  }
  const away = elsewhere(me.data, back);
  if (away) redirect(away);
  const memberships = await fetchMemberships(cfg, session);
  return {
    apiDown: false,
    cfg,
    lang: base.lang,
    locale: base.locale,
    me: me.data,
    role: me.data.member_role,
    memberships: memberships.ok ? memberships.data : [],
    path,
  };
});

/**
 * AA-1433: crmContext() for the list page of tab `key`. A tab hidden from this member (lib/nav.ts tabRefused: the agency
 * owner's tabs by role) reads as `apiDown` with `reason: "hidden"`, so the page returns before any API read and sends
 * nothing, on a full load and on an in-app navigation (the shared layout is not rendered again then);
 * components/team/TabGate.tsx shows "This page is not in your menu" in its place.
 */
export async function tabContext(key: string): Promise<CrmContext> {
  const ctx = await crmContext();
  if (ctx.apiDown || !tabRefused(ctx, key)) return ctx;
  return { apiDown: true, reason: "hidden", cfg: ctx.cfg, lang: ctx.lang, locale: ctx.locale };
}
