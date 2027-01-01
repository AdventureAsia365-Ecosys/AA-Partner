// web/lib/bff.ts
// AA-935 — the BFF allow-list (card CRM-07 "BFF allow-list"). The browser never talks to the CRM API: it calls
// /bff/<path> on its own origin, and app/bff/[...path]/route.ts forwards ONLY the (method, path) pairs listed here
// to /crm/v1/<path>, with the session's access token and the session's agency (X-AA-Tenant-Id taken from the
// sealed session, never from a client header). Anything else is 404 before a token is read.
//
// Adding an API route to the browser = adding one line here (reviewed with the route). Server components use the
// same list (lib/crmApi.ts), so there is one place that says what the web may call.

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface BffRoute {
  method: Method;
  /** Matched against the encoded sub-path after /bff/ (lib/bffPath.ts proxyPath). Anchored. */
  pattern: RegExp;
  /** The call needs the agency picked in the session (sent as X-AA-Tenant-Id). */
  tenant: boolean;
  /** Card that added it (review trail). */
  card: string;
  /** Largest request body the BFF forwards for this route (default 256 KiB, app/bff/[...path]/route.ts). */
  maxBody?: number;
  /** AA-945: the body is raw bytes (a file), forwarded unchanged as application/octet-stream, not JSON text. */
  raw?: true;
  /** Upstream timeout for this route (default 15 s, app/bff/[...path]/route.ts). */
  timeoutMs?: number;
  /** AA-1030: a file download; the API's Content-Disposition (a plain file name only, lib/attachmentName.ts) is
   * passed on, so the browser saves the file under the name the API gave. */
  download?: true;
}

/** AA-937: a document upload is base64 JSON of at most 7 MiB (~9.4 MiB), under the proxy's 10 MiB body clone limit. */
export const DOCUMENT_BODY_BYTES = 10 * 1024 * 1024;

/**
 * AA-945: the mail history upload (mbox / CSV) is the raw file of at most 25 MiB (the API's
 * history_import.MAX_BYTES). Its path is left out of the proxy matcher (proxy.ts), so Next does not clone the body
 * (the proxy's 10 MiB clone limit would cut a larger file short without an error).
 */
export const MAIL_IMPORT_BODY_BYTES = 25 * 1024 * 1024;
/** AA-962: a client import file (CSV / .xlsx) is the raw file of at most 5 MiB (api/app/imports/formats.py MAX_BYTES),
 * under the proxy's 10 MiB clone limit, so its path stays inside the proxy matcher. */
export const CLIENT_IMPORT_BODY_BYTES = 5 * 1024 * 1024;
/** AA-1486: the Trip planner logo is base64 JSON; the CRM API takes at most 1 MiB (api/app/bodylimit.py
 * DEFAULT_MAX_BYTES). The file's own limit is a CIS setting, checked by the page and by CIS. */
export const PLANNER_LOGO_BODY_BYTES = 1024 * 1024;
/** Raw uploads (<= 25 MiB each) one web process reads / forwards at once (the task has 512 MB); more -> 503. */
export const MAX_RAW_IN_FLIGHT = 2;
/**
 * The proxy matcher leaves out every path under this prefix (proxy.ts); the BFF route checks the host itself. The raw
 * route's upstream timeout (50 s) stays under the CloudFront origin read timeout (60 s), so the browser gets the BFF's
 * own 504 `api_timeout`, not CloudFront's.
 */
export const UNPROXIED_BFF_PREFIX = "/bff/mail/imports";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

export const BFF_ROUTES: readonly BffRoute[] = [
  { method: "GET", pattern: /^me$/, tenant: true, card: "AA-933/AA-935" },
  { method: "GET", pattern: /^memberships$/, tenant: false, card: "AA-935" },
  // AA-936 (CRM-08 Slice 1): board, trip workspace, moves, assignment, notes, tasks, contact reveal, forms.
  { method: "GET", pattern: /^pipeline$/, tenant: true, card: "AA-936" },
  { method: "GET", pattern: new RegExp(`^trips/${UUID}$`), tenant: true, card: "AA-936" },
  { method: "PATCH", pattern: new RegExp(`^trips/${UUID}$`), tenant: true, card: "AA-936" },
  { method: "POST", pattern: new RegExp(`^trips/${UUID}/(stage|owner|notes)$`), tenant: true, card: "AA-936" },
  { method: "POST", pattern: new RegExp(`^tasks/${UUID}/status$`), tenant: true, card: "AA-936" },
  // AA-937 (CRM-09): the reveal now carries a reason code (same path as AA-936).
  { method: "POST", pattern: new RegExp(`^travelers/${UUID}/reveal$`), tenant: true, card: "AA-936/AA-937" },
  { method: "GET", pattern: /^members$/, tenant: true, card: "AA-936" },
  { method: "GET", pattern: /^intake-forms$/, tenant: true, card: "AA-936" },
  { method: "POST", pattern: /^intake-forms$/, tenant: true, card: "AA-936" },
  { method: "PATCH", pattern: new RegExp(`^intake-forms/${UUID}$`), tenant: true, card: "AA-936" },
  // AA-937 (CRM-09): clients (A-06 / A-07), the party of a trip, documents.
  { method: "GET", pattern: /^travelers$/, tenant: true, card: "AA-937" },
  { method: "POST", pattern: /^travelers$/, tenant: true, card: "AA-937" },
  { method: "POST", pattern: /^travelers\/search$/, tenant: true, card: "AA-937" },
  { method: "GET", pattern: new RegExp(`^travelers/${UUID}$`), tenant: true, card: "AA-937" },
  { method: "PATCH", pattern: new RegExp(`^travelers/${UUID}(/profile)?$`), tenant: true, card: "AA-937" },
  { method: "PUT", pattern: new RegExp(`^travelers/${UUID}/health$`), tenant: true, card: "AA-937" },
  { method: "POST", pattern: new RegExp(`^travelers/${UUID}/relations$`), tenant: true, card: "AA-937" },
  { method: "DELETE", pattern: new RegExp(`^travelers/${UUID}/relations/${UUID}$`), tenant: true, card: "AA-937" },
  { method: "POST", pattern: /^trips$/, tenant: true, card: "AA-1262" },
  { method: "GET", pattern: /^trip-sources$/, tenant: true, card: "AA-1262" },
  { method: "POST", pattern: new RegExp(`^trips/${UUID}/travelers$`), tenant: true, card: "AA-937" },
  { method: "DELETE", pattern: new RegExp(`^trips/${UUID}/travelers/${UUID}$`), tenant: true, card: "AA-937" },
  { method: "GET", pattern: new RegExp(`^trips/${UUID}/documents$`), tenant: true, card: "AA-937" },
  { method: "POST", pattern: /^documents$/, tenant: true, card: "AA-937", maxBody: DOCUMENT_BODY_BYTES },
  { method: "POST", pattern: new RegExp(`^documents/${UUID}/download$`), tenant: true, card: "AA-937" },
  { method: "PATCH", pattern: new RegExp(`^documents/${UUID}$`), tenant: true, card: "AA-937" },
  { method: "DELETE", pattern: new RegExp(`^documents/${UUID}$`), tenant: true, card: "AA-937" },
  // AA-940 (CRM-12): the access log (owner only, the API checks) and its download.
  { method: "GET", pattern: /^audit\/events$/, tenant: true, card: "AA-940" },
  { method: "GET", pattern: /^audit\/events\/export$/, tenant: true, card: "AA-940" },
  // AA-939 (CRM-11): Team & roles, plan, owner recovery banner; the invitation accept (no agency yet: the token decides).
  { method: "GET", pattern: /^team$/, tenant: true, card: "AA-939" },
  { method: "POST", pattern: /^team\/invitations$/, tenant: true, card: "AA-939" },
  { method: "DELETE", pattern: new RegExp(`^team/invitations/${UUID}$`), tenant: true, card: "AA-939" },
  { method: "PATCH", pattern: new RegExp(`^team/members/${UUID}$`), tenant: true, card: "AA-939" },
  { method: "POST", pattern: new RegExp(`^team/members/${UUID}/remove$`), tenant: true, card: "AA-939" },
  // AA-1397: the owner resets a member's lost authenticator app (API: owner only, never oneself).
  { method: "POST", pattern: new RegExp(`^team/members/${UUID}/authenticator-reset$`), tenant: true, card: "AA-1397" },
  { method: "GET", pattern: /^team\/reassign-queue$/, tenant: true, card: "AA-939" },
  { method: "POST", pattern: /^team\/reassign$/, tenant: true, card: "AA-939" },
  { method: "GET", pattern: /^plan$/, tenant: true, card: "AA-939" },
  // AA-1036 (R3): Settings > Add-ons, the owner's add-on request relayed by the API to CIS tenant.addons.v1.
  { method: "GET", pattern: /^add-ons$/, tenant: true, card: "AA-1036" },
  { method: "POST", pattern: /^add-on-requests$/, tenant: true, card: "AA-1036" },
  // AA-1139: Settings > Add-ons > Trip planner (CIS site settings and TripPlanner leads, usage, key; roles: the API's).
  { method: "GET", pattern: /^trip-planner$/, tenant: true, card: "AA-1139" },
  { method: "GET", pattern: /^trip-planner\/leads$/, tenant: true, card: "AA-1139" },
  { method: "PUT", pattern: /^trip-planner\/(lead-route|appearance)$/, tenant: true, card: "AA-1139" },
  { method: "PUT", pattern: /^trip-planner\/intro$/, tenant: true, card: "AA-1486" },
  { method: "PUT", pattern: /^trip-planner\/logo$/, tenant: true, card: "AA-1486", maxBody: PLANNER_LOGO_BODY_BYTES },
  { method: "DELETE", pattern: /^trip-planner\/logo$/, tenant: true, card: "AA-1486" },
  { method: "POST", pattern: /^trip-planner\/webhook-key$/, tenant: true, card: "AA-1139" },
  { method: "GET", pattern: /^recovery$/, tenant: true, card: "AA-939" },
  { method: "POST", pattern: new RegExp(`^recovery/${UUID}/cancel$`), tenant: true, card: "AA-939" },
  { method: "POST", pattern: /^invitations\/accept$/, tenant: false, card: "AA-939" },
  // AA-942 (CRM-14): data lifecycle — rules and settings, legal holds, the trash, delete / restore, archive, client
  // erasure, agency offboarding (export download, erase). Owner-only checks are the API's.
  { method: "GET", pattern: /^lifecycle$/, tenant: true, card: "AA-942" },
  { method: "PATCH", pattern: /^lifecycle\/settings$/, tenant: true, card: "AA-942" },
  { method: "POST", pattern: /^lifecycle\/holds$/, tenant: true, card: "AA-942" },
  { method: "POST", pattern: new RegExp(`^lifecycle/holds/${UUID}/release$`), tenant: true, card: "AA-942" },
  { method: "GET", pattern: /^trash$/, tenant: true, card: "AA-942" },
  { method: "POST", pattern: new RegExp(`^trash/(trip|traveler|task|note|document|booking_line|agency_supplier|conversation)/${UUID}/restore$`), tenant: true, card: "AA-942/AA-944/AA-1336" },
  { method: "DELETE", pattern: new RegExp(`^(trips|travelers|tasks|notes)/${UUID}$`), tenant: true, card: "AA-942" },
  { method: "POST", pattern: new RegExp(`^travelers/${UUID}/(archive|unarchive|erasure)$`), tenant: true, card: "AA-942" },
  { method: "GET", pattern: /^lifecycle\/offboarding$/, tenant: true, card: "AA-942" },
  { method: "POST", pattern: /^lifecycle\/offboarding$/, tenant: true, card: "AA-942" },
  { method: "POST", pattern: new RegExp(`^lifecycle/offboarding/${UUID}/(cancel|erase)$`), tenant: true, card: "AA-942" },
  // AA-941 (CRM-13a): the owner confirms an export / deletion request AA raised (decline = cancel).
  { method: "POST", pattern: new RegExp(`^lifecycle/offboarding/${UUID}/accept$`), tenant: true, card: "AA-941" },
  { method: "GET", pattern: new RegExp(`^lifecycle/offboarding/${UUID}/export$`), tenant: true, card: "AA-942" },
  // AA-1189 D6 (S299 follow-up): the "plan ended" page (a CRM session, agency picked) disconnects the person's own
  // calendar from the browser, the exit path the API leaves open after the CRM plan ended. The Content studio's card
  // still calls it through its own handler (lib/studio/calendar.ts, crmCall: both lists).
  { method: "POST", pattern: new RegExp(`^calendar/connections/${UUID}/disconnect$`), tenant: true, card: "AA-1189" },
  // AA-1011 (S310): the CRM's Settings > Your calendar (a CRM session, agency picked; a CRM-only member has no studio
  // role) starts and completes the OAuth connect of the member's own calendar from the browser. The page reads the
  // connections on the server (the GET stays server-only); the studio's card still goes through its own handler.
  { method: "POST", pattern: /^calendar\/connections\/oauth\/(start|complete)$/, tenant: true, card: "AA-1011" },
  // AA-967 (CRM-35): portability exports (list, queue, single-use link, the ZIP download) and the data-request log.
  // Owner-only checks are the API's.
  { method: "GET", pattern: /^data\/exports$/, tenant: true, card: "AA-967" },
  { method: "POST", pattern: /^data\/exports$/, tenant: true, card: "AA-967" },
  { method: "POST", pattern: new RegExp(`^data/exports/${UUID}/link$`), tenant: true, card: "AA-967" },
  { method: "GET", pattern: new RegExp(`^data/exports/${UUID}/download$`), tenant: true, card: "AA-967", timeoutMs: 50_000 },
  { method: "GET", pattern: /^data\/requests$/, tenant: true, card: "AA-967" },
  { method: "POST", pattern: /^data\/requests$/, tenant: true, card: "AA-967" },
  { method: "POST", pattern: new RegExp(`^data/requests/${UUID}/(extend|close)$`), tenant: true, card: "AA-967" },
  // AA-943 (CRM-15): Undo of a move, cancel (dry run first: ?dry_run=true|false), bulk moves and their Undo, the
  // Traveller info panel (Stage 2: read, send the planning form, fill in from a call), Settings > Forms (timezone,
  // auto-send, call slots; owner only, the API checks).
  { method: "POST", pattern: new RegExp(`^trips/${UUID}/stage/undo$`), tenant: true, card: "AA-943" },
  { method: "POST", pattern: new RegExp(`^trips/${UUID}/cancel$`), tenant: true, card: "AA-943" },
  { method: "POST", pattern: /^pipeline\/bulk-stage$/, tenant: true, card: "AA-943" },
  { method: "POST", pattern: /^pipeline\/bulk-stage\/undo$/, tenant: true, card: "AA-943" },
  { method: "GET", pattern: new RegExp(`^trips/${UUID}/stage2$`), tenant: true, card: "AA-943" },
  { method: "PUT", pattern: new RegExp(`^trips/${UUID}/stage2$`), tenant: true, card: "AA-943" },
  { method: "POST", pattern: new RegExp(`^trips/${UUID}/stage2/send$`), tenant: true, card: "AA-943" },
  { method: "GET", pattern: /^settings\/pipeline$/, tenant: true, card: "AA-943" },
  { method: "PUT", pattern: /^settings\/pipeline$/, tenant: true, card: "AA-943" },
  // AA-944 (CRM-16): suppliers (A-13, contact reveal with a reason), a trip's booking lines (add, edit, confirm,
  // cancel, delete a planning one, money), the A-11 ledger, Settings > Currency and exchange rates and FX overrides (owner; the API
  // checks the roles and strips margins for the assistant).
  { method: "GET", pattern: /^suppliers$/, tenant: true, card: "AA-944" },
  { method: "POST", pattern: /^suppliers$/, tenant: true, card: "AA-944" },
  { method: "PATCH", pattern: new RegExp(`^suppliers/${UUID}$`), tenant: true, card: "AA-944" },
  { method: "DELETE", pattern: new RegExp(`^suppliers/${UUID}$`), tenant: true, card: "AA-944" },
  { method: "POST", pattern: new RegExp(`^suppliers/${UUID}/reveal$`), tenant: true, card: "AA-944" },
  { method: "GET", pattern: new RegExp(`^trips/${UUID}/lines$`), tenant: true, card: "AA-944" },
  { method: "POST", pattern: new RegExp(`^trips/${UUID}/lines$`), tenant: true, card: "AA-944" },
  { method: "PATCH", pattern: new RegExp(`^lines/${UUID}$`), tenant: true, card: "AA-944" },
  { method: "DELETE", pattern: new RegExp(`^lines/${UUID}$`), tenant: true, card: "AA-944" },
  { method: "POST", pattern: new RegExp(`^lines/${UUID}/(confirm|cancel)$`), tenant: true, card: "AA-944" },
  // AA-1069 (crm-053): a requested line back to planning; the supplier requests of a trip (one draft per supplier,
  // then each one sent from the agency mailbox, marking its lines requested). The confirm route above takes the
  // supplier's confirmation number.
  { method: "POST", pattern: new RegExp(`^lines/${UUID}/back-to-planning$`), tenant: true, card: "AA-1069" },
  { method: "POST", pattern: new RegExp(`^trips/${UUID}/supplier-requests$`), tenant: true, card: "AA-1069" },
  { method: "POST", pattern: new RegExp(`^trips/${UUID}/supplier-requests/send$`), tenant: true, card: "AA-1069" },
  // AA-1144 (B11): ask Adventure Asia for hotel nights before or after the tour (an agency sells no hotel of its own).
  { method: "GET", pattern: new RegExp(`^trips/${UUID}/aa-extra-nights$`), tenant: true, card: "AA-1144" },
  { method: "POST", pattern: new RegExp(`^trips/${UUID}/aa-extra-nights$`), tenant: true, card: "AA-1144" },
  { method: "POST", pattern: new RegExp(`^aa-extra-nights/${UUID}/close$`), tenant: true, card: "AA-1144" },
  // AA-1069 (crm-052): the agency service catalogue (writes: owner / agent, the API's money_fields_edit).
  { method: "GET", pattern: /^services$/, tenant: true, card: "AA-1069" },
  { method: "POST", pattern: /^services$/, tenant: true, card: "AA-1069" },
  { method: "GET", pattern: new RegExp(`^services/${UUID}$`), tenant: true, card: "AA-1069" },
  { method: "PATCH", pattern: new RegExp(`^services/${UUID}$`), tenant: true, card: "AA-1069" },
  { method: "DELETE", pattern: new RegExp(`^services/${UUID}$`), tenant: true, card: "AA-1069" },
  { method: "PUT", pattern: new RegExp(`^lines/${UUID}/money$`), tenant: true, card: "AA-944" },
  { method: "GET", pattern: /^bookings$/, tenant: true, card: "AA-944" },
  { method: "GET", pattern: /^bookings\/by-trip$/, tenant: true, card: "AA-1334" },
  // AA-964 (CRM-33a): Settings > AI (every role reads, the owner changes) and one AI draft for a trip (a suggestion,
  // never sent from here).
  { method: "GET", pattern: /^settings\/ai$/, tenant: true, card: "AA-964" },
  { method: "PUT", pattern: /^settings\/ai$/, tenant: true, card: "AA-964" },
  { method: "POST", pattern: new RegExp(`^trips/${UUID}/ai/draft$`), tenant: true, card: "AA-964", timeoutMs: 45_000 },
  // AA-1027 F3: the member accepts or discards a pending AI draft (with an optional feedback code); nothing is sent.
  { method: "POST", pattern: new RegExp(`^ai/drafts/${UUID}/(accept|discard)$`), tenant: true, card: "AA-1027" },
  // AA-965 (CRM-33b): AI reads a supplier confirmation (R10) and the agent applies it; AI ideas for a proposal day
  // (R40, Booking's products are read first, so a longer timeout); voice profiles of the reply draft (R41).
  { method: "POST", pattern: new RegExp(`^trips/${UUID}/ai/supplier-confirmation$`), tenant: true, card: "AA-965", timeoutMs: 45_000 },
  { method: "POST", pattern: new RegExp(`^ai/drafts/${UUID}/apply$`), tenant: true, card: "AA-965" },
  { method: "POST", pattern: new RegExp(`^proposal-days/${UUID}/ai/options$`), tenant: true, card: "AA-965", timeoutMs: 50_000 },
  { method: "GET", pattern: /^ai\/voices$/, tenant: true, card: "AA-965" },
  { method: "POST", pattern: /^ai\/voices$/, tenant: true, card: "AA-965" },
  { method: "PATCH", pattern: new RegExp(`^ai/voices/${UUID}$`), tenant: true, card: "AA-965" },
  { method: "DELETE", pattern: new RegExp(`^ai/voices/${UUID}$`), tenant: true, card: "AA-965" },
  { method: "GET", pattern: /^settings\/payments$/, tenant: true, card: "AA-944" },
  { method: "PUT", pattern: /^settings\/payments$/, tenant: true, card: "AA-944" },
  { method: "GET", pattern: /^fx\/overrides$/, tenant: true, card: "AA-944" },
  { method: "POST", pattern: /^fx\/overrides$/, tenant: true, card: "AA-944" },
  // AA-947 (CRM-19): AA supply: the catalog cache search, one product's parts / departures / "from" price (live from
  // Booking), a new AA line from a quote, and the asks on an AA line (the line itself is never edited).
  { method: "GET", pattern: /^aa\/catalog$/, tenant: true, card: "AA-947" },
  { method: "GET", pattern: /^aa\/products\/[A-Za-z0-9._:%-]{1,200}$/, tenant: true, card: "AA-947" },
  { method: "POST", pattern: new RegExp(`^trips/${UUID}/aa-lines$`), tenant: true, card: "AA-947" },
  { method: "GET", pattern: /^aa\/simulated-labels$/, tenant: true, card: "AA-1471" },
  { method: "POST", pattern: new RegExp(`^lines/${UUID}/aa/(hold|confirm|release|requote)$`), tenant: true, card: "AA-947" },
  // AA-950 (CRM-21b): the client side seen from the agency: re-issue the client's link (owner / agent; send is the
  // AA-946 line), what the client did with a version (viewed, hold, choices R19), and the bell (my own unseen events).
  { method: "POST", pattern: new RegExp(`^proposals/${UUID}/reissue-link$`), tenant: true, card: "AA-950" },
  { method: "GET", pattern: new RegExp(`^proposals/${UUID}/client-activity$`), tenant: true, card: "AA-950" },
  // AA-1359: AA's final price of a builder version's hold (read live; applied at once, nothing to decide).
  { method: "GET", pattern: new RegExp(`^proposals/${UUID}/aa-final-quote$`), tenant: true, card: "AA-1359" },
  { method: "GET", pattern: /^bell$/, tenant: true, card: "AA-950" },
  { method: "POST", pattern: /^bell\/seen$/, tenant: true, card: "AA-950" },
  // AA-949 (CRM-21a): the day-list builder: create (Stage 2 skeleton or a working copy), the page, settings, days
  // (add, edit, delete, order), blocks, agency and AA items (live quote), rules, Refresh AA prices, Publish vN. Roles,
  // money fields and the version counter are the API's.
  { method: "POST", pattern: new RegExp(`^trips/${UUID}/builder$`), tenant: true, card: "AA-949" },
  { method: "GET", pattern: new RegExp(`^proposals/${UUID}/builder$`), tenant: true, card: "AA-949" },
  { method: "PATCH", pattern: new RegExp(`^proposals/${UUID}/builder$`), tenant: true, card: "AA-949" },
  { method: "POST", pattern: new RegExp(`^proposals/${UUID}/(days|rules|aa-refresh|publish)$`), tenant: true, card: "AA-949" },
  { method: "PUT", pattern: new RegExp(`^proposals/${UUID}/days/order$`), tenant: true, card: "AA-949" },
  { method: "PATCH", pattern: new RegExp(`^proposals/${UUID}/(days|blocks|options)/${UUID}$`), tenant: true, card: "AA-949" },
  { method: "DELETE", pattern: new RegExp(`^proposals/${UUID}/(days|blocks|options|rules)/${UUID}$`), tenant: true, card: "AA-949" },
  { method: "POST", pattern: new RegExp(`^proposals/${UUID}/days/${UUID}/blocks$`), tenant: true, card: "AA-949" },
  { method: "POST", pattern: new RegExp(`^proposals/${UUID}/blocks/${UUID}/(options|aa-options)$`), tenant: true, card: "AA-949" },
  { method: "POST", pattern: new RegExp(`^proposals/${UUID}/blocks/${UUID}/catalogue-options$`), tenant: true, card: "AA-1069" },
  // AA-1152: the builder's "AA add-on" drawer tab (the day's AA add-ons from Booking; add one with a live quote).
  { method: "GET", pattern: new RegExp(`^proposals/${UUID}/blocks/${UUID}/aa-addons$`), tenant: true, card: "AA-1152" },
  { method: "POST", pattern: new RegExp(`^proposals/${UUID}/blocks/${UUID}/aa-addons$`), tenant: true, card: "AA-1152" },
  // AA-1332: the AA drawer's live quote preview before "Add AA item" (agency net, RRP, suggested price, margin).
  { method: "GET", pattern: new RegExp(`^proposals/${UUID}/blocks/${UUID}/aa-quote-preview$`), tenant: true, card: "AA-1332" },
  // AA-1066: the price per traveller type of an option, the discount request and the owner's decision.
  { method: "PUT", pattern: new RegExp(`^proposals/${UUID}/options/${UUID}/prices$`), tenant: true, card: "AA-1066" },
  { method: "POST", pattern: new RegExp(`^proposals/${UUID}/discount-approval(/${UUID})?$`), tenant: true, card: "AA-1066" },
  // AA-951 (CRM-22): the text proposal (A-05: e-mail / WhatsApp text, EN / VI, preview and send with the version's
  // price hash; a stale hash is the API's 409), the builder's Before you go day 0 (packs from CIS), and Settings >
  // Templates (the library, the AA starter import; owner writes, the API checks).
  { method: "GET", pattern: new RegExp(`^proposals/${UUID}/text$`), tenant: true, card: "AA-951" },
  { method: "POST", pattern: new RegExp(`^proposals/${UUID}/text/send$`), tenant: true, card: "AA-951" },
  { method: "GET", pattern: new RegExp(`^proposals/${UUID}/before-you-go$`), tenant: true, card: "AA-951" },
  { method: "PUT", pattern: new RegExp(`^proposals/${UUID}/before-you-go$`), tenant: true, card: "AA-951" },
  { method: "GET", pattern: /^message-templates$/, tenant: true, card: "AA-951" },
  { method: "POST", pattern: /^message-templates(\/import-aa)?$/, tenant: true, card: "AA-951" },
  { method: "PATCH", pattern: new RegExp(`^message-templates/${UUID}$`), tenant: true, card: "AA-951" },
  { method: "DELETE", pattern: new RegExp(`^message-templates/${UUID}$`), tenant: true, card: "AA-951" },
  // AA-945 (CRM-17): Settings > Mailbox (own mailbox: every role; the agency's: owner, the API checks), the forward-in
  // address, the sender table, conversations (trip Messages tab, Unmatched inbox, link to a client), drafts (autosave,
  // discard), send / Undo / back to draft, saved replies, the history import (S252: the raw mbox / CSV upload and its
  // progress).
  { method: "GET", pattern: /^mailbox$/, tenant: true, card: "AA-945" },
  { method: "DELETE", pattern: /^mailbox$/, tenant: true, card: "AA-945" },
  { method: "POST", pattern: /^mailbox\/(oauth\/start|oauth\/complete|test)$/, tenant: true, card: "AA-945" },
  { method: "PUT", pattern: /^mailbox\/smtp$/, tenant: true, card: "AA-945" },
  { method: "GET", pattern: /^mailbox\/ingest-address$/, tenant: true, card: "AA-945" },
  { method: "GET", pattern: /^mail\/senders$/, tenant: true, card: "AA-945" },
  { method: "POST", pattern: /^mail\/imports$/, tenant: true, card: "AA-945", maxBody: MAIL_IMPORT_BODY_BYTES, raw: true, timeoutMs: 50_000 },
  { method: "GET", pattern: new RegExp(`^mail/imports/${UUID}$`), tenant: true, card: "AA-945" },
  // AA-958 (CRM-28): Settings > Channels (SMS / WhatsApp on the agency's own Twilio: status for every role; connect,
  // test, template refresh, disconnect: owner, the API checks), the composer state and the send of a text message.
  // Undo / Edit / threads / Unmatched / Link are the AA-945 lines above.
  { method: "GET", pattern: /^messaging$/, tenant: true, card: "AA-958" },
  { method: "PUT", pattern: /^messaging\/connection$/, tenant: true, card: "AA-958" },
  { method: "DELETE", pattern: /^messaging\/connection$/, tenant: true, card: "AA-958" },
  { method: "POST", pattern: /^messaging\/(test|templates\/refresh)$/, tenant: true, card: "AA-958" },
  { method: "GET", pattern: /^messaging\/compose$/, tenant: true, card: "AA-958" },
  { method: "POST", pattern: /^messaging\/messages$/, tenant: true, card: "AA-958" },
  // AA-962 (CRM-31): onboarding (checklist marks, controller settings, the shared-responsibility acknowledgement), the
  // client import (raw CSV / .xlsx preview and start, progress), duplicate clients and the merge. Roles: the API's.
  { method: "GET", pattern: /^onboarding$/, tenant: true, card: "AA-962" },
  { method: "PUT", pattern: /^onboarding\/steps\/[a-z_]{3,40}$/, tenant: true, card: "AA-962" },
  { method: "PUT", pattern: /^onboarding\/controller$/, tenant: true, card: "AA-962" },
  { method: "POST", pattern: /^onboarding\/acknowledgement$/, tenant: true, card: "AA-962" },
  { method: "POST", pattern: /^client-imports(\/preview)?$/, tenant: true, card: "AA-962", maxBody: CLIENT_IMPORT_BODY_BYTES, raw: true, timeoutMs: 50_000 },
  { method: "GET", pattern: /^client-imports$/, tenant: true, card: "AA-962" },
  { method: "GET", pattern: new RegExp(`^client-imports/${UUID}$`), tenant: true, card: "AA-962" },
  { method: "GET", pattern: /^client-duplicates$/, tenant: true, card: "AA-962" },
  { method: "POST", pattern: new RegExp(`^travelers/${UUID}/merge$`), tenant: true, card: "AA-962" },
  { method: "GET", pattern: /^conversations$/, tenant: true, card: "AA-945" },
  { method: "GET", pattern: new RegExp(`^conversations/${UUID}/messages$`), tenant: true, card: "AA-945" },
  { method: "POST", pattern: new RegExp(`^conversations/${UUID}/link$`), tenant: true, card: "AA-945" },
  // AA-1336: an unmatched e-mail conversation to the trash, its sender blocked; the blocked senders (owner, agent: the API).
  { method: "DELETE", pattern: new RegExp(`^conversations/${UUID}$`), tenant: true, card: "AA-1336" },
  { method: "POST", pattern: new RegExp(`^conversations/${UUID}/block-sender$`), tenant: true, card: "AA-1336" },
  { method: "GET", pattern: /^blocked-senders$/, tenant: true, card: "AA-1336" },
  { method: "DELETE", pattern: new RegExp(`^blocked-senders/${UUID}$`), tenant: true, card: "AA-1336" },
  { method: "PUT", pattern: new RegExp(`^messages/drafts/${UUID}$`), tenant: true, card: "AA-945" },
  { method: "DELETE", pattern: new RegExp(`^messages/drafts/${UUID}$`), tenant: true, card: "AA-945" },
  { method: "POST", pattern: /^messages$/, tenant: true, card: "AA-945" },
  { method: "POST", pattern: new RegExp(`^messages/${UUID}/(undo|edit)$`), tenant: true, card: "AA-945" },
  { method: "GET", pattern: /^saved-replies$/, tenant: true, card: "AA-945" },
  { method: "POST", pattern: /^saved-replies$/, tenant: true, card: "AA-945" },
  { method: "PATCH", pattern: new RegExp(`^saved-replies/${UUID}$`), tenant: true, card: "AA-945" },
  { method: "DELETE", pattern: new RegExp(`^saved-replies/${UUID}$`), tenant: true, card: "AA-945" },
  // AA-946 (CRM-18): the trip's Proposal tab (proposals, send / withdraw, the payment schedule, mark paid / void,
  // portal invites per traveller and revoke), Settings > Agreements (owner; the API checks the roles).
  { method: "GET", pattern: new RegExp(`^trips/${UUID}/lifecycle$`), tenant: true, card: "AA-946" },
  { method: "POST", pattern: new RegExp(`^trips/${UUID}/proposals$`), tenant: true, card: "AA-946" },
  { method: "PATCH", pattern: new RegExp(`^proposals/${UUID}$`), tenant: true, card: "AA-946" },
  { method: "POST", pattern: new RegExp(`^proposals/${UUID}/(send|withdraw)$`), tenant: true, card: "AA-946" },
  { method: "POST", pattern: new RegExp(`^schedule/${UUID}/(mark-paid|void)$`), tenant: true, card: "AA-946" },
  // AA-952 (CRM-23 slice 2): invoices (the trip's list and new drafts, A-10 receivables, one invoice, edit a draft,
  // issue, void, the printable document) and Settings > Invoices and payment schedule (owner; the API checks the roles).
  { method: "GET", pattern: new RegExp(`^trips/${UUID}/invoices$`), tenant: true, card: "AA-952" },
  { method: "POST", pattern: new RegExp(`^trips/${UUID}/invoices$`), tenant: true, card: "AA-952" },
  { method: "GET", pattern: /^invoices$/, tenant: true, card: "AA-952" },
  { method: "GET", pattern: new RegExp(`^invoices/${UUID}(/document)?$`), tenant: true, card: "AA-952" },
  { method: "PATCH", pattern: new RegExp(`^invoices/${UUID}$`), tenant: true, card: "AA-952" },
  { method: "POST", pattern: new RegExp(`^invoices/${UUID}/(issue|void|reject-claim)$`), tenant: true, card: "AA-952" },
  { method: "GET", pattern: /^settings\/invoices$/, tenant: true, card: "AA-952" },
  { method: "PUT", pattern: /^settings\/invoices$/, tenant: true, card: "AA-952" },
  // AA-952 (CRM-23 slice 3): payments on an invoice, refund requests (ask, list, approve / reject, mark refunded) and
  // Settings > How clients pay (owner; the API checks the roles and the refund threshold).
  { method: "POST", pattern: new RegExp(`^invoices/${UUID}/payments$`), tenant: true, card: "AA-952" },
  { method: "POST", pattern: new RegExp(`^payments/${UUID}/refund-requests$`), tenant: true, card: "AA-952" },
  { method: "GET", pattern: /^refund-requests$/, tenant: true, card: "AA-952" },
  { method: "POST", pattern: new RegExp(`^refund-requests/${UUID}/(approve|reject|execute)$`), tenant: true, card: "AA-952" },
  { method: "GET", pattern: /^settings\/payment-methods$/, tenant: true, card: "AA-952" },
  { method: "PUT", pattern: /^settings\/payment-methods\/manual$/, tenant: true, card: "AA-952" },
  // AA-1030: the agency default retail markup per AA product type (owner only, API Action.PAYMENT_SETTINGS).
  { method: "GET", pattern: /^settings\/retail-markup$/, tenant: true, card: "AA-1030" },
  { method: "PUT", pattern: /^settings\/retail-markup$/, tenant: true, card: "AA-1030" },
  // AA-1152 (crm-086): the rounding step per currency and the "Show prices on my planner" switch (owner only).
  { method: "GET", pattern: /^settings\/planner-prices$/, tenant: true, card: "AA-1152" },
  { method: "PUT", pattern: /^settings\/planner-prices$/, tenant: true, card: "AA-1152" },
  // AA-1395 (root ADR 0025 d8): the owner saves the "AA prices for every member" switch (Settings > Team; the API:
  // team_manage, owner only). The page reads it on the server (SERVER_ONLY_ROUTES).
  { method: "PUT", pattern: /^settings\/aa-prices$/, tenant: true, card: "AA-1395" },
  // AA-1433: the owner saves the tabs each role sees (Settings > Team; the API: team_manage, owner only). The page reads
  // them on the server (SERVER_ONLY_ROUTES).
  { method: "PUT", pattern: /^settings\/role-tabs$/, tenant: true, card: "AA-1433" },
  // AA-1066: Settings > Pricing (owner only, API Action.PAYMENT_SETTINGS): age bands, discount limit, price rules.
  { method: "GET", pattern: /^settings\/pricing$/, tenant: true, card: "AA-1066" },
  { method: "PUT", pattern: /^settings\/pricing$/, tenant: true, card: "AA-1066" },
  { method: "POST", pattern: /^settings\/price-rules$/, tenant: true, card: "AA-1066" },
  { method: "PATCH", pattern: new RegExp(`^settings/price-rules/${UUID}$`), tenant: true, card: "AA-1066" },
  { method: "DELETE", pattern: new RegExp(`^settings/price-rules/${UUID}$`), tenant: true, card: "AA-1066" },
  // AA-1067: the payment schedule template (owner only, API Action.PAYMENT_SETTINGS), the traveller cancellation
  // policy (every role reads; the owner writes) and a cancelled trip's recorded charge.
  { method: "GET", pattern: /^settings\/payment-schedule$/, tenant: true, card: "AA-1067" },
  { method: "PUT", pattern: /^settings\/payment-schedule$/, tenant: true, card: "AA-1067" },
  { method: "GET", pattern: /^cancellation-policies$/, tenant: true, card: "AA-1067" },
  { method: "POST", pattern: /^cancellation-policies$/, tenant: true, card: "AA-1067" },
  { method: "GET", pattern: new RegExp(`^cancellation-policies/${UUID}$`), tenant: true, card: "AA-1067" },
  { method: "PATCH", pattern: new RegExp(`^cancellation-policies/${UUID}$`), tenant: true, card: "AA-1067" },
  { method: "DELETE", pattern: new RegExp(`^cancellation-policies/${UUID}$`), tenant: true, card: "AA-1067" },
  { method: "POST", pattern: new RegExp(`^cancellation-policies/${UUID}/(publish|default|retire)$`), tenant: true, card: "AA-1067" },
  { method: "GET", pattern: new RegExp(`^trips/${UUID}/cancellation-charge$`), tenant: true, card: "AA-1067" },
  // AA-1072: the agency's own VNPay account and the "Book now" switch (owner only, API Action.PAYMENT_SETTINGS).
  { method: "GET", pattern: /^settings\/payment-methods\/vn-gateway$/, tenant: true, card: "AA-1072" },
  { method: "PUT", pattern: /^settings\/payment-methods\/vn-gateway$/, tenant: true, card: "AA-1072" },
  { method: "GET", pattern: /^settings\/online-booking$/, tenant: true, card: "AA-1072" },
  { method: "PUT", pattern: /^settings\/online-booking$/, tenant: true, card: "AA-1072" },
  // AA-1030: the agency's AA prices (owner / agent, API Action.AA_TARIFF_VIEW), JSON or AA's CSV with its file name.
  { method: "GET", pattern: /^aa\/tariff$/, tenant: true, card: "AA-1030", download: true, timeoutMs: 30_000 },
  { method: "POST", pattern: new RegExp(`^settings/payment-methods/${UUID}/disconnect$`), tenant: true, card: "AA-952" },
  { method: "POST", pattern: new RegExp(`^trips/${UUID}/portal-access$`), tenant: true, card: "AA-946" },
  { method: "POST", pattern: new RegExp(`^portal-access/${UUID}/revoke$`), tenant: true, card: "AA-946" },
  { method: "GET", pattern: /^agreements$/, tenant: true, card: "AA-946" },
  { method: "POST", pattern: /^agreements$/, tenant: true, card: "AA-946" },
  { method: "PATCH", pattern: new RegExp(`^agreements/${UUID}$`), tenant: true, card: "AA-946" },
  { method: "POST", pattern: new RegExp(`^agreements/${UUID}/publish$`), tenant: true, card: "AA-946" },
  // AA-955 (CRM-25): the trip's signed documents and the sealed envelope of one signature (a reveal with a reason).
  { method: "GET", pattern: new RegExp(`^trips/${UUID}/agreements$`), tenant: true, card: "AA-955" },
  { method: "POST", pattern: new RegExp(`^signatures/${UUID}/envelope$`), tenant: true, card: "AA-955" },
  // AA-1012 (CRM-25b): the same envelope as a PAdES-B-B signed PDF (a reveal with a reason; KMS signs it).
  { method: "POST", pattern: new RegExp(`^signatures/${UUID}/pdf$`), tenant: true, card: "AA-1012", timeoutMs: 30_000 },
  // AA-961 (CRM-30): Travelling now (no names), the reach list, the logged bulk reveal (a reason above 5, an hourly
  // limit: the API's), the trip's AA incident flags; the calendar, my ICS feed (make / revoke; the owner's team list).
  { method: "GET", pattern: /^duty\/(travelling|reach)$/, tenant: true, card: "AA-961" },
  { method: "POST", pattern: /^duty\/reveal$/, tenant: true, card: "AA-961" },
  { method: "GET", pattern: new RegExp(`^trips/${UUID}/incidents$`), tenant: true, card: "AA-961" },
  { method: "GET", pattern: /^calendar(\/feed|\/feeds)?$/, tenant: true, card: "AA-961" },
  { method: "POST", pattern: /^calendar\/feed$/, tenant: true, card: "AA-961" },
  { method: "POST", pattern: new RegExp(`^calendar/feeds/${UUID}/revoke$`), tenant: true, card: "AA-961" },
  // AA-966 (CRM-34): the Reports page, the Home tiles and one section as CSV (money sections: the API's view_margin).
  { method: "GET", pattern: /^reports\/(summary|tiles|export)$/, tenant: true, card: "AA-966" },
  // AA-971 (CRM-13b): AA support access (every member reads it for the banner; the owner grants and ends it).
  { method: "GET", pattern: /^support-access$/, tenant: true, card: "AA-971" },
  { method: "POST", pattern: /^support-access$/, tenant: true, card: "AA-971" },
  { method: "POST", pattern: /^support-access\/revoke$/, tenant: true, card: "AA-971" },
  // AA-957 (CRM-27): A-12 Commissions and the follow-up of one commission (owner / agent; the API refuses the
  // assistant). The trip cancel route (AA-943 `trips/{id}/cancel`) carries the refund choices and kept commissions.
  { method: "GET", pattern: /^commissions$/, tenant: true, card: "AA-957" },
  { method: "GET", pattern: new RegExp(`^commissions/${UUID}$`), tenant: true, card: "AA-957" },
  { method: "PATCH", pattern: new RegExp(`^commissions/${UUID}$`), tenant: true, card: "AA-957" },
  { method: "POST", pattern: new RegExp(`^commissions/${UUID}/(claim|unclaim|receive|write-off)$`), tenant: true, card: "AA-957" },
  // AA-1068 (crm-051): CRM finance. Money reads and writes are owner / agent (the API's view_margin /
  // money_fields_edit refuse the assistant); the group code is a trip edit; the agenda is counts only (every role).
  { method: "GET", pattern: new RegExp(`^trips/${UUID}/pnl$`), tenant: true, card: "AA-1068" },
  { method: "PUT", pattern: new RegExp(`^trips/${UUID}/group-code$`), tenant: true, card: "AA-1068" },
  { method: "GET", pattern: /^supplier-bills$/, tenant: true, card: "AA-1068" },
  { method: "POST", pattern: /^supplier-bills$/, tenant: true, card: "AA-1068" },
  { method: "GET", pattern: new RegExp(`^supplier-bills/${UUID}$`), tenant: true, card: "AA-1068" },
  { method: "PATCH", pattern: new RegExp(`^supplier-bills/${UUID}$`), tenant: true, card: "AA-1068" },
  { method: "GET", pattern: /^aa-bookings$/, tenant: true, card: "AA-1068", timeoutMs: 30_000 },
  { method: "GET", pattern: /^aa-bookings\/invoices\/AA[ST]-[0-9]{4}-[0-9]{6}$/, tenant: true, card: "AA-1068" },
  { method: "GET", pattern: /^departures\/[A-Za-z0-9_.%-]{1,240}\/pnl$/, tenant: true, card: "AA-1068" },
  { method: "POST", pattern: /^departure-costs$/, tenant: true, card: "AA-1068" },
  { method: "PATCH", pattern: new RegExp(`^departure-costs/${UUID}$`), tenant: true, card: "AA-1068" },
  { method: "DELETE", pattern: new RegExp(`^departure-costs/${UUID}$`), tenant: true, card: "AA-1068" },
  { method: "GET", pattern: /^reports\/(profit|agenda)$/, tenant: true, card: "AA-1068" },
  // AA-1070 (crm-054 / crm-055): the departure roster and its merged manifest, the trip's passport check, rooming list,
  // vouchers (and a line's voucher details), the server-side PDFs, the visa tracker and Settings > Travel.
  { method: "GET", pattern: /^departures$/, tenant: true, card: "AA-1070" },
  { method: "GET", pattern: /^departures\/[A-Za-z0-9_.%-]{1,240}\/roster$/, tenant: true, card: "AA-1070" },
  { method: "POST", pattern: /^departures\/[A-Za-z0-9_.%-]{1,240}\/manifest$/, tenant: true, card: "AA-1070" },
  { method: "GET", pattern: new RegExp(`^trips/${UUID}/(passports|rooming|vouchers|visas|visas/suggestions)$`), tenant: true, card: "AA-1070" },
  { method: "PUT", pattern: new RegExp(`^trips/${UUID}/rooming$`), tenant: true, card: "AA-1070" },
  { method: "POST", pattern: new RegExp(`^trips/${UUID}/(pdfs|visas)$`), tenant: true, card: "AA-1070" },
  // AA-1070 (crm-13): AA cancelled a departure: re-quote the same tour on another departure (a new version or trip).
  { method: "POST", pattern: new RegExp(`^trips/${UUID}/aa-cancel/${UUID}/requote$`), tenant: true, card: "AA-1070" },
  { method: "GET", pattern: new RegExp(`^lines/${UUID}/voucher$`), tenant: true, card: "AA-1070" },
  { method: "PUT", pattern: new RegExp(`^lines/${UUID}/voucher$`), tenant: true, card: "AA-1070" },
  { method: "GET", pattern: new RegExp(`^visas/${UUID}$`), tenant: true, card: "AA-1070" },
  { method: "PATCH", pattern: new RegExp(`^visas/${UUID}$`), tenant: true, card: "AA-1070" },
  { method: "DELETE", pattern: new RegExp(`^visas/${UUID}$`), tenant: true, card: "AA-1070" },
  { method: "POST", pattern: new RegExp(`^visas/${UUID}/checklist$`), tenant: true, card: "AA-1070" },
  { method: "PATCH", pattern: new RegExp(`^visa-checklist/${UUID}$`), tenant: true, card: "AA-1070" },
  { method: "DELETE", pattern: new RegExp(`^visa-checklist/${UUID}$`), tenant: true, card: "AA-1070" },
  { method: "GET", pattern: /^visa-templates$/, tenant: true, card: "AA-1070" },
  { method: "POST", pattern: /^visa-templates$/, tenant: true, card: "AA-1070" },
  { method: "PATCH", pattern: new RegExp(`^visa-templates/${UUID}$`), tenant: true, card: "AA-1070" },
  { method: "DELETE", pattern: new RegExp(`^visa-templates/${UUID}$`), tenant: true, card: "AA-1070" },
  // AA-1070 crm-35 (crm-059): the inclusion library (writes: owner / agent, the API's money_fields_edit) and a builder
  // version's "Included" / "Not included" lines (every role, drafts only).
  { method: "GET", pattern: /^inclusion-items$/, tenant: true, card: "AA-1070" },
  { method: "POST", pattern: /^inclusion-items$/, tenant: true, card: "AA-1070" },
  { method: "PATCH", pattern: new RegExp(`^inclusion-items/${UUID}$`), tenant: true, card: "AA-1070" },
  { method: "DELETE", pattern: new RegExp(`^inclusion-items/${UUID}$`), tenant: true, card: "AA-1070" },
  { method: "GET", pattern: new RegExp(`^proposals/${UUID}/inclusions$`), tenant: true, card: "AA-1070" },
  { method: "PUT", pattern: new RegExp(`^proposals/${UUID}/inclusions$`), tenant: true, card: "AA-1070" },
  { method: "GET", pattern: /^settings\/travel$/, tenant: true, card: "AA-1070" },
  { method: "PUT", pattern: /^settings\/travel$/, tenant: true, card: "AA-1070" },
  // AA-956 (CRM-26): the trip's AA ground operations panel (counts and dates only) and the agency's withdrawal.
  { method: "GET", pattern: new RegExp(`^trips/${UUID}/ops-release$`), tenant: true, card: "AA-956" },
  { method: "POST", pattern: new RegExp(`^trips/${UUID}/ops-release/withdraw$`), tenant: true, card: "AA-956" },
  // AA-959 (CRM-29a): A-09 Tasks (buckets, a member's own task, edits, the digest switch: owner) and A-17 Automations
  // (read: every role; edit: owner; apply a task list and stop a run: owner / agent; the API checks each role).
  { method: "GET", pattern: /^tasks$/, tenant: true, card: "AA-959" },
  { method: "POST", pattern: /^tasks$/, tenant: true, card: "AA-959" },
  { method: "PUT", pattern: /^tasks\/digest$/, tenant: true, card: "AA-959" },
  { method: "GET", pattern: new RegExp(`^tasks/${UUID}$`), tenant: true, card: "AA-959" },
  { method: "PATCH", pattern: new RegExp(`^tasks/${UUID}$`), tenant: true, card: "AA-959" },
  { method: "GET", pattern: /^workflows(\/runs)?$/, tenant: true, card: "AA-959" },
  { method: "POST", pattern: /^workflows(\/install)?$/, tenant: true, card: "AA-959" },
  { method: "POST", pattern: new RegExp(`^workflows/runs/${UUID}/stop$`), tenant: true, card: "AA-959" },
  { method: "GET", pattern: new RegExp(`^workflows/${UUID}(/preview)?$`), tenant: true, card: "AA-959" },
  { method: "PATCH", pattern: new RegExp(`^workflows/${UUID}$`), tenant: true, card: "AA-959" },
  { method: "POST", pattern: new RegExp(`^workflows/${UUID}/(status|apply)$`), tenant: true, card: "AA-959" },
  // AA-960 (CRM-29b): tags (vocabulary: every role reads, any member adds a tag from the picker, the owner renames /
  // archives / deletes), the tags of a trip or a client, bulk add / remove with a preview (owner / agent), the
  // automations' coverage (R30) and Marketing > Ready to travel again (owner / agent). The API checks each role.
  { method: "GET", pattern: /^tags$/, tenant: true, card: "AA-960" },
  { method: "POST", pattern: /^tags$/, tenant: true, card: "AA-960" },
  { method: "PATCH", pattern: new RegExp(`^tags/${UUID}$`), tenant: true, card: "AA-960" },
  { method: "DELETE", pattern: new RegExp(`^tags/${UUID}$`), tenant: true, card: "AA-960" },
  { method: "POST", pattern: new RegExp(`^tags/${UUID}/bulk$`), tenant: true, card: "AA-960" },
  { method: "GET", pattern: new RegExp(`^(trips|travelers)/${UUID}/tags$`), tenant: true, card: "AA-960" },
  { method: "PUT", pattern: new RegExp(`^(trips|travelers)/${UUID}/tags/${UUID}$`), tenant: true, card: "AA-960" },
  { method: "DELETE", pattern: new RegExp(`^(trips|travelers)/${UUID}/tags/${UUID}$`), tenant: true, card: "AA-960" },
  { method: "GET", pattern: /^workflows\/coverage$/, tenant: true, card: "AA-960" },
  { method: "GET", pattern: /^marketing\/ready-to-travel$/, tenant: true, card: "AA-960" },
  // AA-968 (CRM-36): Marketing > Campaigns (owner / agent; every write needs the campaigns feature, the API checks).
  { method: "GET", pattern: /^campaigns(\/options|\/tours)?$/, tenant: true, card: "AA-968" },
  { method: "GET", pattern: new RegExp(`^campaigns/blocks/${UUID}$`), tenant: true, card: "AA-968" },
  { method: "POST", pattern: /^campaigns$/, tenant: true, card: "AA-968" },
  { method: "GET", pattern: new RegExp(`^campaigns/${UUID}$`), tenant: true, card: "AA-968" },
  { method: "PATCH", pattern: new RegExp(`^campaigns/${UUID}$`), tenant: true, card: "AA-968" },
  { method: "DELETE", pattern: new RegExp(`^campaigns/${UUID}$`), tenant: true, card: "AA-968" },
  { method: "POST", pattern: new RegExp(`^campaigns/${UUID}/(preview|schedule|cancel)$`), tenant: true, card: "AA-968" },
  // AA-1071 (crm-056): sales partners (every member lists them for the trip's picker; the owner manages them, their
  // links and their commissions; owner / agent read the commissions and the statement CSV), the trip's partner.
  { method: "GET", pattern: /^sales-partners$/, tenant: true, card: "AA-1071" },
  { method: "POST", pattern: /^sales-partners$/, tenant: true, card: "AA-1071" },
  { method: "GET", pattern: new RegExp(`^sales-partners/${UUID}$`), tenant: true, card: "AA-1071" },
  { method: "PATCH", pattern: new RegExp(`^sales-partners/${UUID}$`), tenant: true, card: "AA-1071" },
  { method: "DELETE", pattern: new RegExp(`^sales-partners/${UUID}$`), tenant: true, card: "AA-1071" },
  { method: "POST", pattern: new RegExp(`^sales-partners/${UUID}/links$`), tenant: true, card: "AA-1071" },
  { method: "POST", pattern: new RegExp(`^sales-partners/${UUID}/links/${UUID}/revoke$`), tenant: true, card: "AA-1071" },
  { method: "GET", pattern: new RegExp(`^sales-partners/${UUID}/statement$`), tenant: true, card: "AA-1071", download: true },
  { method: "PUT", pattern: new RegExp(`^trips/${UUID}/sales-partner$`), tenant: true, card: "AA-1071" },
  { method: "POST", pattern: new RegExp(`^trips/${UUID}/partner-commission/sync$`), tenant: true, card: "AA-1071" },
  { method: "GET", pattern: /^partner-commissions$/, tenant: true, card: "AA-1071" },
  { method: "POST", pattern: new RegExp(`^partner-commissions/${UUID}/(approve|unapprove|pay|cancel)$`), tenant: true, card: "AA-1071" },
  // AA-963 (CRM-32, R35): the global search. The config (switch, kinds, bounds) and one search; the term travels in
  // the POST body only, never in a URL (the API has no GET search).
  { method: "GET", pattern: /^search\/config$/, tenant: true, card: "AA-963" },
  { method: "POST", pattern: /^search$/, tenant: true, card: "AA-963" },
];

/** Calls only the web server makes (lib/crmApi.ts crmCall), never reachable through /bff from the browser. */
export const SERVER_ONLY_ROUTES: readonly BffRoute[] = [
  // AA-940: the sign-in event, sent by /auth/agency after a real sign-in or a chooser pick (a browser route would let
  // any member add sign-in events at will).
  { method: "POST", pattern: /^audit\/sign-in$/, tenant: true, card: "AA-940" },
  // AA-1276: the outcome of a Settings > Your password attempt, sent by /auth/password/change (same reason: a browser
  // route would let any member add password events at will).
  { method: "POST", pattern: /^audit\/password-change$/, tenant: true, card: "AA-1276" },
  // AA-1397: the outcome of a member's own authenticator reset, sent by /auth/password/authenticator.
  { method: "POST", pattern: /^audit\/authenticator-reset$/, tenant: true, card: "AA-1397" },
  // S270: the currencies the AA prices page offers (owner / agent, API Action.AA_TARIFF_VIEW); the page reads it on the
  // server before the tariff, the browser never asks for it.
  { method: "GET", pattern: /^aa\/tariff\/currencies$/, tenant: true, card: "AA-1029/AA-1030" },
  // AA-1188: the agency's booking conditions with AA (payment, cancellation fees, clauses, quote rules), read by the AA
  // prices page on the server next to the tariff; the API checks the membership (Action.TRIP_VIEW). The browser never
  // asks for it (S296 live check: the page answered 500 while this line was missing).
  { method: "GET", pattern: /^aa\/terms$/, tenant: true, card: "AA-1188" },
  // AA-1395 (root ADR 0025 d8): the agency Today rows of Home (every role; counts and links only) and the owner's "AA
  // prices for every member" switch shown on Settings > Team, both read by the page on the server.
  { method: "GET", pattern: /^today$/, tenant: true, card: "AA-1395" },
  { method: "GET", pattern: /^settings\/aa-prices$/, tenant: true, card: "AA-1395" },
  // AA-1433: the tabs by role shown on Settings > Team (owner only), read by the page on the server.
  { method: "GET", pattern: /^settings\/role-tabs$/, tenant: true, card: "AA-1433" },
  // AA-1191: the platform's enabled currencies (USD only by default), read by the trip page on the server for the
  // proposal currency pickers; the API checks the membership (Action.TRIP_VIEW). The browser never asks for it.
  { method: "GET", pattern: /^currencies$/, tenant: true, card: "AA-1191" },
  // AA-1139: the TripPlanner half of the Content studio's Trip planner page (an agency without the CRM), asked by the
  // studio's own route handler (app/api/studio/trip-planner) with the studio's tenant; the API checks the person's
  // Content studio membership with CIS, never crm.member.
  { method: "GET", pattern: /^studio\/trip-planner(\/leads)?$/, tenant: true, card: "AA-1139" },
  { method: "POST", pattern: /^studio\/trip-planner\/webhook-key$/, tenant: true, card: "AA-1139" },
  // AA-1189 D1: the agency's own AA prices for the Content studio (any agency AA activated for B2B, with or without the
  // CRM), asked by the studio's route handler (app/api/studio/aa-prices) with the studio's tenant; the API checks the
  // person's Content studio membership with CIS (owner, editor), never crm.member, and audits each read.
  { method: "GET", pattern: /^studio\/aa-prices$/, tenant: true, card: "AA-1189" },
  // AA-1011 part 3: my own Google / Microsoft 365 calendar (one-way push of departures and tasks): the connections, the
  // OAuth start / completion (same callback as the mailbox, the state says which), the disconnect. Asked by the studio's
  // route handler (app/api/studio/calendar) with the studio's tenant: a studio session picks no CRM agency, so these
  // were 409 `no_agency_selected` through /bff (S294); the API still checks the person's crm.member row. The disconnect
  // is a browser line (BFF_ROUTES, AA-1189 D6) since S299; crmCall reads both lists.
  // The OAuth start / completion are browser lines (BFF_ROUTES) since S310, for the CRM's Settings > Your calendar.
  { method: "GET", pattern: /^calendar\/connections$/, tenant: true, card: "AA-1011" },
  // AA-704 (root ADR 0026): the agency assistant, asked by app/api/assistant only. Never a browser line: the server runs
  // the planned look-ups itself, so a member cannot post results of their own making.
  { method: "GET", pattern: /^assistant\/config$/, tenant: true, card: "AA-704" },
  { method: "POST", pattern: /^assistant\/turns$/, tenant: true, card: "AA-704" },
  { method: "POST", pattern: new RegExp(`^assistant/turns/${UUID}/answer$`), tenant: true, card: "AA-704" },
];

export function matchBff(method: string, subPath: string, routes: readonly BffRoute[] = BFF_ROUTES): BffRoute | null {
  const m = method.toUpperCase();
  return routes.find((r) => r.method === m && r.pattern.test(subPath)) ?? null;
}

/**
 * Request headers the BFF builds for the upstream call. Nothing from the browser is copied except the body type:
 * JSON, or for a raw route (AA-945 upload) always application/octet-stream.
 */
export function upstreamHeaders(
  accessToken: string,
  tenantId: string | null,
  contentType: string | null,
  requestId: string,
  raw = false,
): Headers {
  const h = new Headers({ Accept: "application/json", Authorization: `Bearer ${accessToken}`, "X-Request-Id": requestId });
  if (tenantId) h.set("X-AA-Tenant-Id", tenantId);
  if (raw) h.set("Content-Type", "application/octet-stream");
  else if (contentType && contentType.toLowerCase().startsWith("application/json")) h.set("Content-Type", "application/json");
  return h;
}

// AA-1030: a download route's file name (its own small module, so the browser bundle does not carry this allow-list).
export { attachmentName } from "./attachmentName";
