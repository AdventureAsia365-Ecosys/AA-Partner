// web/lib/studio/tripPlanner.ts
// AA-1139 (fix pass) — the Content studio's Trip planner page (Account > Trip planner, STUDIO_TRIP_PLANNER_PATH), for
// an agency WITHOUT the CRM add-on: it has no CRM agency (CIS creates one only for a live crm subscription), yet its
// leads go by e-mail or webhook, so its owner needs the lead route, the signing key and the delivery status here.
// The studio's route handler (app/api/studio/trip-planner/[[...path]]) answers the same shapes as the CRM's BFF
// routes, so the page reuses the CRM's view (components/settings/TripPlannerModuleView.tsx):
//   GET  ""             {module, usage, webhook_key}: CIS GET /v1/account/tripplanner (the studio token) + the CRM
//                       API GET /crm/v1/studio/trip-planner (the person's partner token; the API asks CIS which studio
//                       membership it holds) when the planner is active
//   GET  "leads"        the CRM API GET /crm/v1/studio/trip-planner/leads
//   PUT  "lead-route" / "appearance" / "intro" / "logo", DELETE "logo"
//                       CIS /v1/account/tripplanner/<x>, same method -> {module}
//   POST "webhook-key"  the CRM API POST /crm/v1/studio/trip-planner/webhook-key (the key, once)
// Who: the owner and editors read, only the owner changes (CIS and the CRM API check again: the studio role from CIS).
// Pure helpers here (tests/studioTripPlanner.test.ts).

export const STUDIO_TRIP_PLANNER_PATH = "/portal/account/trip-planner";
export const STUDIO_TRIP_PLANNER_API = "/api/studio/trip-planner";

/** A change of the site settings at CIS; "logo-remove" is DELETE "logo" (AA-1486). */
export type PlannerSiteWrite = "lead-route" | "appearance" | "intro" | "logo" | "logo-remove";
export type PlannerAction = "page" | "leads" | PlannerSiteWrite | "webhook-key";

const ACTIONS: Readonly<Record<string, PlannerAction>> = {
  "GET ": "page",
  "GET leads": "leads",
  "PUT lead-route": "lead-route",
  "PUT appearance": "appearance",
  "PUT intro": "intro",
  "PUT logo": "logo",
  "DELETE logo": "logo-remove",
  "POST webhook-key": "webhook-key",
};

/** The action of (method, path segments after /api/studio/trip-planner), or null (404). */
export function plannerAction(method: string, segments: readonly string[]): PlannerAction | null {
  return ACTIONS[`${method.toUpperCase()} ${segments.join("/")}`] ?? null;
}

/** May a Content studio role (the verified studio token's csr) take this action? Reads: owner, editor; changes: owner. */
export function studioMay(role: string | null | undefined, action: PlannerAction): boolean {
  if (action === "page" || action === "leads") return role === "owner" || role === "editor";
  return role === "owner";
}

/** The code a CIS body carries: its detail (a string, or {detail} of a structured refusal), else "". */
function bodyCode(body: unknown): string {
  const detail = body && typeof body === "object" ? (body as { detail?: unknown }).detail : undefined;
  if (typeof detail === "string") return detail;
  const inner = detail && typeof detail === "object" ? (detail as { detail?: unknown }).detail : undefined;
  return typeof inner === "string" ? inner : "";
}

/** The refusal code of a CIS answer: X-Error-Code first, then the body's detail; the tenant role middleware's
 * studio_role_forbidden is the module's role_forbidden. */
export function cisDetail(headerCode: string | null, body: unknown): string {
  const code = headerCode || bodyCode(body);
  if (code === "studio_role_forbidden") return "role_forbidden";
  return /^[a-z][a-z0-9_]{0,63}$/.test(code) ? code : "error";
}

/** The code the page gets when CIS answers 5xx: the logo store's own code (nothing changed), else "unavailable". */
export function cisDownDetail(headerCode: string | null, body: unknown): string {
  return cisDetail(headerCode, body) === "logo_store_unavailable" ? "logo_store_unavailable" : "tripplanner_unavailable";
}

/** The CRM view's relative path ("trip-planner/<x>") as the studio's route handler URL. */
export function studioPlannerUrl(path: string): string {
  const rest = path.replace(/^trip-planner\/?/, "");
  return rest ? `${STUDIO_TRIP_PLANNER_API}/${rest}` : STUDIO_TRIP_PLANNER_API;
}
