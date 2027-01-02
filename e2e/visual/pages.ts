// e2e/visual/pages.ts
// AA-1008 (S1d/S2c, root ADR 0016 decision 9, guard G16) — the pages of the agency app's visual run (AA-Partner web:
// the CRM and, since AA-1036, the Content studio). Pure data (no Playwright import), so web/tests/visualPages.test.ts can
// check that every web/app/**/page.tsx route is listed here or excluded with a reason, and changed-pages.mjs can map a
// diff to the pages it touches.
//
// auth "public": no session. Captured by the per-PR run (`next build` + the standalone server in the runner, no
//   backend, ENVIRONMENT=test) and after the Dev deploy on the agency host.
// auth "signed": after the Dev deploy only, signed in as the e2e studio user (the studio smoke's partner sign-in,
//   e2e/smoke-portal/auth.setup.ts). A page that user's session does not open (it is sent elsewhere, e.g. a CRM page
//   without a CRM membership) is skipped and named in the report, never passed.
// gallery: the gated kit gallery route (web/app/kit-gallery), served only by a KIT_GALLERY=1 server (the per-PR run);
//   selftest: its planted-overflow pages, run only by the self-test step, which must FAIL.

export interface VisualPage {
  /** File-name-safe id, used in the screenshot names: `<slug>__<1440|390>__<light|dark>.png`. */
  slug: string;
  /** The app route (a page.tsx folder under web/app/, without route groups); dynamic segments in brackets. */
  route: string;
  /** The path to open. */
  path: string;
  auth: "public" | "signed";
  /** The page renders a kit frame (`[data-kit-frame]` PageFrame, or the ShellFrame `<main>`); default true. */
  frame?: boolean;
  /** The document's expected HTTP status (default 200). */
  status?: number;
  gallery?: boolean;
  /** "document" or "frame": the planted overflow the self-test expects the run to catch. */
  selftest?: "document" | "frame";
}

const crm = (slug: string, route: string): VisualPage => ({ slug, route, path: route, auth: "signed" });
/** `path` may carry a query (a state of the page); the route is the page itself. */
const studio = (slug: string, path: string): VisualPage => ({ slug, route: path.split("?")[0], path, auth: "signed" });

/** AA-704: the assistant's panel in one state (web/app/kit-gallery/assistantStates.ts). */
const assistant = (state: string): VisualPage =>
  ({ slug: `assistant-${state}`, route: "/kit-gallery", path: `/kit-gallery?assistant=${state}`, auth: "public", gallery: true });
export const ASSISTANT_STATES = ["button", "ask", "answered", "refused", "busy", "unavailable", "too-long"];

export const PAGES: VisualPage[] = [
  // Public (no session).
  { slug: "signed-out", route: "/signed-out", path: "/signed-out", auth: "public", frame: false },
  { slug: "health", route: "/health", path: "/health", auth: "public", frame: false },
  // AA-1276 slice 2: the own "Forgot password" page (its first stage; nothing is sent by looking).
  { slug: "password-reset", route: "/auth/forgot", path: "/auth/forgot", auth: "public", frame: false },
  { slug: "legal-partner-terms", route: "/legal/partner-terms", path: "/legal/partner-terms", auth: "public" },
  { slug: "legal-privacy", route: "/legal/privacy", path: "/legal/privacy", auth: "public" },
  // AA-970: the public data and sub-processor pages, rendered from the root DPA Annex 3.
  { slug: "legal-data", route: "/legal/data", path: "/legal/data", auth: "public" },
  { slug: "legal-subprocessors", route: "/legal/subprocessors", path: "/legal/subprocessors", auth: "public" },
  { slug: "staff-signed-out", route: "/staff/signed-out", path: "/staff/signed-out", auth: "public", frame: false },
  { slug: "kit-gallery", route: "/kit-gallery", path: "/kit-gallery", auth: "public", gallery: true },
  ...ASSISTANT_STATES.map(assistant),
  { slug: "staff-assistant", route: "/kit-gallery", path: "/kit-gallery?staff=assistant", auth: "public", gallery: true },
  { slug: "staff-today", route: "/kit-gallery", path: "/kit-gallery?staff=today", auth: "public", gallery: true },
  // AA-1390: the staff console frame with its Apps menu open (demo counts of CIS and Booking).
  { slug: "staff-apps", route: "/kit-gallery", path: "/kit-gallery?staff=apps", auth: "public", gallery: true },
  { slug: "selftest-document", route: "/kit-gallery", path: "/kit-gallery?plant=overflow", auth: "public", gallery: true, selftest: "document" },
  { slug: "selftest-frame", route: "/kit-gallery", path: "/kit-gallery?plant=frame", auth: "public", gallery: true, selftest: "frame" },
  // app/not-found.tsx (no page.tsx of its own): a signed-out visit to an unknown path goes to the sign-in instead.
  { slug: "not-found", route: "(not-found)", path: "/this-page-does-not-exist", auth: "signed", frame: false, status: 404 },
  // The CRM (signed in; skipped when the e2e user's session has no CRM membership).
  crm("home", "/home"),
  crm("pipeline", "/pipeline"),
  crm("inbox", "/inbox"),
  crm("tasks", "/tasks"),
  crm("calendar", "/calendar"),
  crm("clients", "/clients"),
  crm("clients-duplicates", "/clients/duplicates"),
  crm("bookings", "/bookings"),
  crm("aa-tariff", "/aa-tariff"),
  crm("aa-bookings", "/aa-bookings"), // AA-1068: Bookings with AA (reads AA live; the copy when AA is down)
  crm("plan-ended", "/plan-ended"), // AA-1189 D6: the "CRM plan ended" card (a live plan: "the CRM is open")
  crm("payments", "/payments"),
  crm("commissions", "/commissions"),
  crm("partners", "/partners"), // AA-1071
  crm("suppliers", "/suppliers"),
  crm("services", "/services"), // AA-1069: the agency service catalogue
  crm("travelling", "/travelling"),
  crm("departures", "/departures"), // AA-1070: the departure roster
  crm("marketing", "/marketing"), // AA-960: Ready to travel again
  crm("reports", "/reports"),
  crm("automations", "/automations"),
  crm("library", "/library"), // AA-963: the library picker (R9)
  crm("onboarding", "/onboarding"),
  crm("help", "/help"),
  crm("legal-terms", "/legal/terms"),
  crm("settings", "/settings"),
  crm("settings-access-log", "/settings/access-log"),
  crm("settings-add-ons", "/settings/add-ons"),
  crm("settings-trip-planner", "/settings/add-ons/trip-planner"), // AA-1139
  crm("settings-agreements", "/settings/agreements"),
  crm("settings-ai", "/settings/ai"),
  crm("settings-travel", "/settings/travel"), // AA-1070
  crm("settings-inclusions", "/settings/inclusions"), // AA-1070 crm-35
  crm("settings-tags", "/settings/tags"), // AA-960: the agency's tags
  crm("settings-channels", "/settings/channels"),
  crm("settings-connections", "/settings/connections"),
  crm("settings-data", "/settings/data"),
  // AA-1336: the pages under Data and privacy.
  crm("settings-data-requests", "/settings/data/requests"),
  crm("settings-data-trash", "/settings/data/trash"),
  crm("settings-data-exports", "/settings/data/exports"),
  crm("settings-data-rules", "/settings/data/rules"),
  crm("settings-forms", "/settings/forms"),
  crm("settings-import", "/settings/import"),
  crm("settings-mailbox", "/settings/mailbox"),
  crm("settings-password", "/settings/password"), // AA-1276: change your own password (step-up)
  crm("settings-calendar", "/settings/calendar"), // AA-1011: connect your own Google / Microsoft 365 calendar
  // AA-1335: Settings > Payments became four pages.
  crm("settings-payments-currency", "/settings/payments/currency"),
  crm("settings-payments-methods", "/settings/payments/methods"),
  crm("settings-payments-invoices", "/settings/payments/invoices"),
  crm("settings-payments-prices", "/settings/payments/prices"),
  crm("settings-pricing", "/settings/pricing"), // AA-1066: age bands, discount limit, price rules (owner)
  crm("settings-cancellation", "/settings/cancellation"), // AA-1067: the traveller cancellation policy
  crm("settings-saved-replies", "/settings/saved-replies"),
  crm("settings-team", "/settings/team"),
  crm("settings-templates", "/settings/templates"),
  // The Content studio (signed in as the e2e studio user).
  studio("portal-dashboard", "/portal/dashboard"),
  studio("portal-tours", "/portal/tours"),
  studio("portal-tours-mine", "/portal/tours/mine"),
  studio("portal-aa-prices", "/portal/aa-prices"), // AA-1189 D1 (agency AA prices, Content plan)
  studio("portal-content", "/portal/content"),
  studio("portal-content-publish", "/portal/content?view=ready-to-publish&channels=open"),
  studio("portal-create-article", "/portal/content/create?type=article"),
  studio("portal-create-social", "/portal/content/create?type=social"),
  studio("portal-create-write", "/portal/create/write"),
  studio("portal-brand", "/portal/brand"),
  studio("portal-facts", "/portal/facts"),
  studio("portal-help-facebook", "/portal/help/facebook"),
  studio("portal-account-activity", "/portal/account/activity"),
  studio("portal-account-add-ons", "/portal/account/add-ons"),
  studio("portal-account-billing", "/portal/account/billing"),
  studio("portal-account-integrations", "/portal/account/integrations"),
  studio("portal-account-members", "/portal/account/members"),
  studio("portal-account-settings", "/portal/account/settings"),
  studio("portal-account-trip-planner", "/portal/account/trip-planner"), // AA-1139 (agency without the CRM)
];

/** The pages one run captures (visual.spec.ts; pure, so the unit guard tests it too). */
export function selectPages(pages: VisualPage[], opts: { auth: "public" | "signed"; slugs: string; gallery: boolean; selftest: boolean }): VisualPage[] {
  if (opts.selftest) return pages.filter((p) => p.selftest);
  const wanted = opts.slugs === "all" ? null : new Set(opts.slugs.split(",").map((s) => s.trim()).filter(Boolean));
  return pages.filter((p) => {
    if (p.selftest) return false;
    if (p.gallery) return opts.gallery && opts.auth === "public"; // the gallery is always captured where it exists
    if (p.auth !== opts.auth) return false;
    return wanted === null || wanted.has(p.slug);
  });
}

/** Routes with a page.tsx that the run does not open, each with its reason. */
export const EXCLUDED: Record<string, string> = {
  "/": "redirects: the one entry /start (AA-1261), which sends each person to their work page (/home or /portal/dashboard, listed)",
  "/[section]": "the CRM's placeholder route for a section not built yet (an unknown section answers 404)",
  "/settings/payments": "AA-1335: redirects to /settings/payments/methods (the four pages are listed)",
  "/portal": "redirects to /portal/dashboard (listed)",
  "/portal/account": "redirects to the first account tab (the tabs are listed)",
  "/portal-access/none": "a sign-in step shown only to a person with no studio membership (the e2e user has one)",
  "/portal-access/select": "redirects to the shared agency chooser /select-agency (AA-1261)",
  "/select-agency": "the shared agency chooser (CRM and studio): shown only to a person with several agencies and none remembered (e2e/tests/one-entry.spec.ts)",
  "/join/accept": "an invitation step: needs a signed-in person holding a live invitation",
  "/join/invite": "an invitation landing: needs a real invitation token in the link",
  "/clients/[travelerId]": "one traveller of the agency: opened from the client list (agency data, no stable id)",
  "/pipeline/[tripId]": "one trip: opened from the board (agency data, no stable id)",
  "/departures/[ref]": "one group departure (AA-1068): opened from a trip's Money card or Home (agency data, no stable ref)",
  "/pipeline/[tripId]/proposal/[proposalId]": "one proposal of a trip: opened from the trip (agency data, no stable id)",
  "/pipeline/[tripId]/proposal/[proposalId]/text": "the plain-text view of one proposal (agency data, no stable id)",
  "/c/f/[publicKey]": "the client host's inquiry form (a form's public key), not served on the agency host",
  "/c/p": "the client host's proposal view (needs a signed client link), not served on the agency host",
  "/c/s/[token]": "the client host's signing page (needs a live signing token), not served on the agency host",
  "/c/t": "the client host's trip view (needs a signed client link), not served on the agency host",
  "/c/a": "AA-1071: a sales partner's own page on the client host (needs a signed partner link and an e-mail code)",
  "/c/r/[token]": "AA-1071: a sales partner's inquiry link on the client host (needs a signed partner link)",
  "/c/u/[token]": "AA-968: a client's campaign unsubscribe page on the client host (needs a live campaign mail token)",
  "/trip/[tourId]": "the client host's public tour page (redirects to the tour of a published catalog)",
  "/staff": "the AA staff console: a staff Cognito sign-in, no staff E2E user in CI (its block: staff-today)",
  "/staff/ops": "the AA staff console: a staff Cognito sign-in, no staff E2E user in CI",
  "/staff/ops/[tenantId]/[tripId]": "the AA staff console: a staff Cognito sign-in, no staff E2E user in CI",
  "/staff/assistant": "the AA staff console: a staff Cognito sign-in, no staff E2E user in CI (its board: staff-assistant)",
  "/staff/support": "the AA staff console: a staff Cognito sign-in, no staff E2E user in CI",
  "/staff/support/[tenantId]": "the AA staff console: a staff Cognito sign-in, no staff E2E user in CI",
  "/staff/support/[tenantId]/trips/[tripId]": "the AA staff console: a staff Cognito sign-in, no staff E2E user in CI",
  // AA-1105: the AA Academy is served on its own host only (academy.<zone>); the agency host this run opens answers 404
  // for every academy route. Its pages are captured by the academy live steps (desktop + mobile, light + dark).
  "/academy": "the AA Academy host only (404 on the agency host); an academy-web Cognito sign-in",
  "/academy/certificates": "the AA Academy host only (404 on the agency host); an academy-web Cognito sign-in",
  "/academy/lessons/[lessonId]": "the AA Academy host only (404 on the agency host); an academy-web Cognito sign-in",
  "/academy/modules/[moduleId]": "the AA Academy host only (404 on the agency host); an academy-web Cognito sign-in",
  "/academy/quiz/[scope]/[targetId]": "the AA Academy host only (404 on the agency host); an academy-web Cognito sign-in",
  "/academy/review": "the AA Academy host only (404 on the agency host); an academy-web Cognito sign-in",
  "/academy/signed-out": "the AA Academy host only (404 on the agency host)",
  "/verify/[code]": "the AA Academy's public certificate check: academy host only (404 on the agency host)",
};
