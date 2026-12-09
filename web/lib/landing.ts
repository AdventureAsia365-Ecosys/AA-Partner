// web/lib/landing.ts
// AA-1261 (S309 decision D1, option A "one entry for agencies") — where a signed-in agency person lands, and the one
// agency list the CRM and the Content studio share. Pure functions only: the fetches and cookies are in
// lib/openAgency.ts, app/start/route.ts and app/auth/agency/route.ts.
//
// An agency is one tenant id: the CRM agency id is the CIS tenant id of its Content studio (lib/studioAccess.ts). A
// person may hold a CRM role in it (GET /crm/v1/memberships), a Content studio role in it (CIS GET
// /auth/tenant-memberships), or both. Each agency appears once in the list, with what the person holds there.
//
// The landing rule (decideLanding), first match wins:
//   1. a remembered place (the agency and area this person last worked in, lib/lastPlace.ts) that is still open to them,
//      unless the page asked for is a studio page of one agency (isStudioDeepLink): that asks which agency once
//   2. exactly one agency the person can open
//   3. (no page asked for) exactly one agency where the person holds an active CRM role: their own CRM; any studio of
//      another agency is one click away in the shared agency switcher
//   4. no agency at all: the "no agency" state (or, when CIS could not answer, the studio's "unavailable" page)
//   5. otherwise the chooser, once
// Inside an agency the area is the remembered one when the agency still has it, else the person's work page by role
// (WORK_PAGE): every CRM role works in the CRM (Home), a studio-only person in the Content studio (Dashboard). A person
// without studio rights is never sent to a studio page, so never sees the studio's refusal page.

import { CRM_HOME_PATH } from "./nav";

export type Area = "crm" | "studio";

/** The one entry (app/start/route.ts): the bare host "/" answers 307 here. */
export const START_PATH = "/start";

/** The CRM roles and the Content studio roles, and the work page of each. One table: change a landing here. */
export const WORK_PAGE: Record<Area, Record<string, string>> = {
  crm: { owner: CRM_HOME_PATH, agent: CRM_HOME_PATH, assistant: CRM_HOME_PATH },
  studio: { owner: "/portal/dashboard", editor: "/portal/dashboard", viewer: "/portal/dashboard" },
};

/** The default page of an area when a role is not in WORK_PAGE (a new role never strands a person). */
export const AREA_HOME: Record<Area, string> = { crm: CRM_HOME_PATH, studio: "/portal/dashboard" };

/** A CRM membership as GET /crm/v1/memberships lists it (the fields this module reads). */
export interface CrmMembershipLike {
  tenant_id: string;
  display_name: string;
  member_role: string;
  tenant_status: string;
}

/** A Content studio membership as CIS GET /auth/tenant-memberships lists it (the fields this module reads). */
export interface StudioMembershipLike {
  tenant_id: string;
  tenant_name: string;
  content_studio_role: string;
}

/** One agency of the person, once, with what they hold there. */
export interface AgencyEntry {
  tenantId: string;
  name: string;
  /** The CRM role, or null when the person has no CRM membership in this agency. */
  crmRole: string | null;
  /** The CRM agency's status (active / locked / ...), or null without a CRM membership. */
  crmStatus: string | null;
  /** The Content studio role, or null when CIS does not list this agency among the person's studios. */
  studioRole: string | null;
}

/** The areas the person can open in this agency (a locked CRM agency is not open). */
export function areasOf(entry: AgencyEntry): Area[] {
  const out: Area[] = [];
  if (entry.crmRole && entry.crmStatus === "active") out.push("crm");
  if (entry.studioRole) out.push("studio");
  return out;
}

export function openable(entry: AgencyEntry): boolean {
  return areasOf(entry).length > 0;
}

/**
 * The one agency list: CRM memberships (every status, so a locked agency still shows as locked) and Content studios,
 * merged by tenant id, sorted by name. `studios` null = CIS did not answer (only the CRM list is known).
 */
export function mergeAgencies(crm: readonly CrmMembershipLike[], studios: readonly StudioMembershipLike[] | null): AgencyEntry[] {
  const byId = new Map<string, AgencyEntry>();
  for (const m of crm) {
    byId.set(m.tenant_id, { tenantId: m.tenant_id, name: m.display_name, crmRole: m.member_role, crmStatus: m.tenant_status, studioRole: null });
  }
  for (const s of studios ?? []) {
    const known = byId.get(s.tenant_id);
    if (known) known.studioRole = s.content_studio_role;
    else byId.set(s.tenant_id, { tenantId: s.tenant_id, name: s.tenant_name, crmRole: null, crmStatus: null, studioRole: s.content_studio_role });
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name) || a.tenantId.localeCompare(b.tenantId));
}

/** The area a path belongs to: a studio page, a CRM page, or neither (sign-in, chooser, join, staff, client pages). */
export function areaOfPath(pathname: string): Area | null {
  if (pathname === "/portal" || pathname.startsWith("/portal/")) return "studio";
  const first = pathname.split("/")[1] ?? "";
  return CRM_SEGMENTS.has(first) ? "crm" : null;
}

/** The first path segments of the CRM work pages (the app/(crm) route group but /legal, which the studio's legal pages
 *  share, and the dynamic [section]; tests/landing.test.ts keeps them in step). */
export const CRM_SEGMENTS: ReadonlySet<string> = new Set([
  "aa-bookings", "aa-tariff", "automations", "bookings", "calendar", "clients", "commissions", "departures", "help",
  "home", "inbox", "library", "marketing", "onboarding", "partners", "payments", "pipeline", "reports",
  "services", "settings", "suppliers", "tasks", "travelling",
]);

/** The studio pages that belong to no particular agency: the studio's entry and its dashboard (the CRM's "Open
 *  Content studio" and the landing go there). Every other studio page may be a page of one agency (a review link). */
export const STUDIO_ENTRY_PATHS: ReadonlySet<string> = new Set(["/portal", "/portal/", AREA_HOME.studio]);

/** A studio page of one agency (see STUDIO_ENTRY_PATHS): with several studios and no studio picked in this sign-in, it
 *  asks which agency once instead of opening the remembered one (lib/landing.ts rule 1, proxy.ts studioGate). */
export function isStudioDeepLink(path: string | null): boolean {
  if (!path) return false;
  const pathname = path.split("?")[0];
  return areaOfPath(pathname) === "studio" && !STUDIO_ENTRY_PATHS.has(pathname);
}

/** The work page of a person in one area of an agency (WORK_PAGE by role, else the area's home). */
export function workPage(entry: AgencyEntry, area: Area): string {
  const role = area === "crm" ? entry.crmRole : entry.studioRole;
  return (role && Object.hasOwn(WORK_PAGE[area], role) ? WORK_PAGE[area][role] : null) ?? AREA_HOME[area];
}

/** The area to open in an agency: the wanted one when the agency has it, else CRM before studio. null: none open. */
export function areaFor(entry: AgencyEntry, wanted: Area | null): Area | null {
  const areas = areasOf(entry);
  if (wanted && areas.includes(wanted)) return wanted;
  return areas[0] ?? null;
}

/** Where a person goes inside an agency: a deep link in an area they hold, else their work page there. */
export function targetIn(entry: AgencyEntry, next: string | null, remembered: Area | null): { area: Area; path: string } | null {
  const deep = next && next !== "/" ? next : null;
  const deepArea = deep ? areaOfPath(deep.split("?")[0]) : null;
  const area = areaFor(entry, deepArea ?? remembered);
  if (!area) return null;
  if (deep && (deepArea === null || deepArea === area)) return { area, path: deep };
  return { area, path: workPage(entry, area) };
}

export interface LastPlace {
  tenantId: string;
  area: Area;
}

export type Landing =
  | { kind: "open"; entry: AgencyEntry; area: Area; path: string }
  | { kind: "choose" }
  | { kind: "none"; studioUnknown: boolean };

/**
 * The landing rule (see the header). `next`: a page the person asked for (a deep link) or null; the chooser and the
 * deep link narrow the list to the agencies that have that page's area.
 */
export function decideLanding(input: {
  agencies: readonly AgencyEntry[];
  last: LastPlace | null;
  next?: string | null;
  studioUnknown?: boolean;
}): Landing {
  const next = input.next && input.next !== "/" ? input.next : null;
  const candidates = choices(input.agencies, next);
  const open = (entry: AgencyEntry, remembered: Area | null): Landing => {
    const t = targetIn(entry, next, remembered);
    return t ? { kind: "open", entry, area: t.area, path: t.path } : { kind: "choose" };
  };
  const last = rememberedIn(candidates, input.last, next);
  if (last) return open(last.entry, last.area);
  if (candidates.length === 1) return open(candidates[0], null);
  // Rule 3 only for the plain entry: a deep link (a studio page of some agency) asks which agency once instead.
  const crm = candidates.filter((a) => areasOf(a).includes("crm"));
  if (!next && crm.length === 1) return open(crm[0], null);
  return candidates.length === 0 ? nothingFor(input, next) : { kind: "choose" };
}

/** Rule 1: the remembered place when it is among the candidates, never for a studio page of one agency. */
function rememberedIn(candidates: readonly AgencyEntry[], last: LastPlace | null, next: string | null): { entry: AgencyEntry; area: Area } | null {
  if (!last || isStudioDeepLink(next)) return null;
  const entry = candidates.find((a) => a.tenantId === last.tenantId);
  return entry ? { entry, area: last.area } : null;
}

/** No agency has the asked page's area: a deep link falls back to the plain entry; else there is no agency. */
function nothingFor(input: Parameters<typeof decideLanding>[0], next: string | null): Landing {
  if (next && input.agencies.some(openable)) return decideLanding({ ...input, next: null });
  return { kind: "none", studioUnknown: Boolean(input.studioUnknown) };
}

/** The agencies the chooser offers for a page: every openable one, or, for a page of one area, those that have it. */
export function choices(agencies: readonly AgencyEntry[], next: string | null): AgencyEntry[] {
  const area = next ? areaOfPath(next.split("?")[0]) : null;
  return agencies.filter((a) => (area ? areasOf(a).includes(area) : openable(a)));
}

/** The shared chooser's rows for a page asked for: the agencies it can open there, and a locked CRM agency (shown as
 *  locked) unless the page is a studio page. `area`: the asked page's area, if any. `widened`: no agency has that
 *  page's area but some agency can be opened (a studio-only person following a CRM link): the rows are those of the
 *  plain chooser, with no page asked for (as decideLanding falls back from such a deep link, nothingFor). */
export function chooserRows(agencies: readonly AgencyEntry[], next: string | null): {
  area: Area | null;
  open: AgencyEntry[];
  rows: AgencyEntry[];
  widened: boolean;
} {
  const area = next ? areaOfPath(next.split("?")[0]) : null;
  const open = choices(agencies, next);
  if (area && open.length === 0 && agencies.some(openable)) return { ...chooserRows(agencies, null), widened: true };
  const rows = agencies.filter((a) => open.includes(a) || (area !== "studio" && a.crmRole !== null && a.crmStatus !== "active"));
  return { area, open, rows, widened: false };
}

/** Whether the shared agency switcher shows: the person can open more than one agency. */
export function canSwitch(agencies: readonly AgencyEntry[]): boolean {
  return agencies.filter(openable).length > 1;
}
