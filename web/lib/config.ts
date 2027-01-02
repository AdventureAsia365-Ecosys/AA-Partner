// web/lib/config.ts
// AA-935 — the CRM web's configuration, read once from the environment of the ECS task (AA-CIS-Infra
// accounts/aa365/crm_web.tf). Server-only: nothing here is ever sent to the browser.
//
// The repo is public (DM-6.10): no pool id, client id, account id or host of a real environment is a code constant.
// Every value comes from the environment; an incomplete identity configuration turns sign-in off (503) instead of
// guessing, while /healthz keeps answering so the target group stays healthy.
//
//   WEB_PUBLIC_ORIGIN      https://<partner host>              the origin users see (callback / sign-out URLs)
//   WEB_PARTNER_HOSTS      comma list of agency hosts           host routing (lib/hosts.ts); default = the origin's host.
//                                                              AA-979 P2b: partner-dev. AND portal. during the window;
//                                                              each answers with its OWN public origin (forHost below)
//   WEB_CLIENT_HOSTS       comma list of traveller hosts        client pages only (go-dev., later); may be empty
//   CRM_API_ORIGIN         https://<partner host>              where the BFF reaches /crm/v1 (server to server)
//   COGNITO_DOMAIN         https://<managed login domain>      EXTERNAL pool until AA-939, then the partner pool
//   COGNITO_CLIENT_ID      the app client (cis-portal on Dev until AA-939, design v3 Fix C10)
//   COGNITO_CLIENT_SECRET  that client's secret (Secrets Manager, never in the image)
//   WEB_SESSION_SECRET     >= 32 random characters: seals the session cookies (Secrets Manager)
//   CONTENT_STUDIO_URL     the tenant portal (Content studio) the sidebar links to (cross-link, Fix C10)
//   CIS_API_URL            https://<CIS API host>             AA-979 P2b: the public CIS API the client-host trip page
//                                                              /trip/<id> reads (GET /v1/trip/{id}); optional, empty =
//                                                              trip pages answer 500 (lib/tripPage.ts)
//   STAFF_COGNITO_DOMAIN   https://<WORKFORCE managed login>  AA-1019: the AA staff console (/staff/*) signs in with the
//                                                              WORKFORCE pool's crm-staff client (root ADR 0006b
//                                                              decision 6), never with the agency's partner client
//   STAFF_COGNITO_CLIENT_ID      the crm-staff app client
//   STAFF_COGNITO_CLIENT_SECRET  its secret (Secrets Manager key staff_cognito_client_secret of the web secret)
//   STAFF_SESSION_SECRET         >= 32 random characters: seals the staff cookies only (key staff_session_secret), so
//                                the agency session key (shared with the Content studio) can never open one
//                                Any staff value missing = the staff console is off (its pages say so); the agency
//                                app is unaffected.
//   STAFF_CIS_ADMIN_URL    https://<CIS admin host>           AA-1390: the apps the staff console's Today and Apps menu
//   STAFF_BOOKING_ADMIN_URL  https://<Booking admin host>      open. Missing or malformed = that app is left out there and
//                                                              its name is logged once; staff sign-in is unaffected.
//   WEB_ACADEMY_HOSTS      comma list of AA Academy hosts     AA-1105 (root ADR 0022 decisions 2 and 6): academy.<zone>,
//                                                              a second alias of the agency distribution. The web serves
//                                                              ONLY the academy pages there (lib/hosts.ts) and refuses
//                                                              them on every other host; each answers with its own origin
//   ACADEMY_COGNITO_DOMAIN https://<WORKFORCE managed login>  AA-1105: the academy signs staff in with the WORKFORCE pool's
//                                                              academy-web client (never crm-staff, never the partner one)
//   ACADEMY_COGNITO_CLIENT_ID      the academy-web app client
//   ACADEMY_COGNITO_CLIENT_SECRET  its secret (key academy_cognito_client_secret of the web secret)
//   ACADEMY_SESSION_SECRET         >= 32 random characters: seals the academy cookies only (key academy_session_secret),
//                                  never equal to the agency or the staff key. Any academy value missing (or CIS_API_URL,
//                                  where the learning API lives) = the academy is off (its pages say so)
//   WEB_CONTENT_HOME       "true" = the bare host "/" lands on the Content studio (/portal/dashboard), the CRM home
//                          stays at /home (AA-1036, root ADR 0019 d7: a tenant always lands on Content). Anything else =
//                          "/" is the CRM home, as before. On since the R3 slice 2 cut-over (AA-CIS-Infra crm_web.tf),
//                          which sends the agency host's studio paths (/portal*, /api/*, ...) to this app.
//   WEB_FIRST_PASSWORD_CHECK  AA-1276 (root ADR 0006f amendment A1): "false" = the invitation page shows the one-time
//                          password and the person chooses their own on managed login, as before. Anything else (unset
//                          included) = the invitation page asks "Choose your password" and refuses a common one before
//                          Cognito sees it (lib/firstPassword.ts). Undo = set it to "false" in AA-CIS-Infra crm_web.tf.
//   WEB_OWN_PASSWORD_RESET  AA-1276 (root ADR 0006f amendment A2): "false" = "Forgot your password?" opens managed
//                          login's reset page, as before. Anything else (unset included) = it opens the CRM's own page
//                          /auth/forgot (lib/passwordReset.ts: e-mail -> code -> new password twice, common passwords
//                          refused, the same answer whether or not the address has an account, throttled through the
//                          CRM API). Undo = set it to "false" in AA-CIS-Infra crm_web.tf.
//   AWS_REGION / AWS_DEFAULT_REGION  set by ECS on every task (never by Terraform here): the Region of the Cognito
//                          user-pool API the first-password step calls (the partner pool lives in the task's Region).
//                          Missing or malformed = the first-password step is off (the page falls back to the one-time
//                          password).
//   ENVIRONMENT            dev | stg | prod | test | local
//   APP_VERSION, GIT_SHA   baked into the image, echoed by /healthz

import type { PeerHosts } from "./peerRows";

export type Environment = "dev" | "stg" | "prod" | "test" | "local";

export interface WebConfig {
  environment: Environment;
  publicOrigin: string;
  partnerHosts: string[];
  clientHosts: string[];
  crmApiOrigin: string;
  cognitoDomain: string;
  cognitoClientId: string;
  cognitoClientSecret: string;
  sessionSecret: string;
  contentStudioUrl: string;
  /** AA-979 P2b: the CIS API origin of the client-host trip page; "" = not configured. AA-1036: also the CIS API the
   *  merged Content studio exchanges tokens with and proxies to (empty = the studio says it is unavailable). */
  cisApiUrl: string;
  /** AA-1036: "/" landed on the Content studio (WEB_CONTENT_HOME). AA-1261: read but no longer used: "/" is the one
   *  entry (/start, lib/landing.ts) whatever its value; the variable goes when AA-CIS-Infra stops setting it. */
  contentHome: boolean;
  /** AA-1276: the invitation page asks for the first password and checks it (WEB_FIRST_PASSWORD_CHECK, on unless
   *  "false"). Used only together with `cognitoRegion` ({@link firstPasswordEnabled}). */
  firstPasswordCheck: boolean;
  /** AA-1276 slice 2: "Forgot your password?" opens the CRM's own reset page (WEB_OWN_PASSWORD_RESET, on unless
   *  "false"). Used only together with `cognitoRegion` ({@link ownPasswordResetEnabled}). */
  ownPasswordReset: boolean;
  /** AA-1276: the Region of the Cognito user-pool API (AWS_REGION, else AWS_DEFAULT_REGION, set by ECS); "" = unknown. */
  cognitoRegion: string;
  version: string;
  gitSha: string;
  /** Every identity value is present and valid: sign-in can run. */
  authConfigured: boolean;
  /** What is missing or wrong (names only, never a value). */
  problems: string[];
  /** Cookies carry Secure and the __Host- / __Secure- prefixes (false only for http://localhost development). */
  secureCookies: boolean;
  /** AA-1019: the AA staff console's WORKFORCE sign-in (crm-staff client) and its own cookie key. */
  staffCognitoDomain: string;
  staffCognitoClientId: string;
  staffCognitoClientSecret: string;
  staffSessionSecret: string;
  /** Every staff value is present and valid (and the public origin is): the staff console can sign in. */
  staffAuthConfigured: boolean;
  /** What is missing for the staff console (names only). */
  staffProblems: string[];
  /** AA-1390: the admin origins the staff console links to ("" = not configured: that app is left out). */
  staffPeerHosts: PeerHosts;
  /** The admin origins that are missing or malformed (names only); never a reason to refuse staff sign-in. */
  staffPeerProblems: string[];
  /** AA-1105: the AA Academy hosts (WEB_ACADEMY_HOSTS), never also a partner or client host. */
  academyHosts: string[];
  /** AA-1105: the academy's WORKFORCE sign-in (academy-web client) and its own cookie key. */
  academyCognitoDomain: string;
  academyCognitoClientId: string;
  academyCognitoClientSecret: string;
  academySessionSecret: string;
  /** Every academy value is present and valid (and the CIS API origin is): the academy can sign in. */
  academyAuthConfigured: boolean;
  /** What is missing for the academy (names only). */
  academyProblems: string[];
}

const ENVIRONMENTS: readonly Environment[] = ["dev", "stg", "prod", "test", "local"];
const LOCAL: readonly Environment[] = ["test", "local"];
const MIN_SECRET = 32;
const REGION = /^[a-z]{2}(-[a-z]+)+-\d{1,2}$/;

type Env = Record<string, string | undefined>;

function text(env: Env, name: string): string {
  return (env[name] ?? "").trim();
}

function origin(raw: string, allowHttp: boolean): string | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const ok = url.protocol === "https:" || (allowHttp && url.protocol === "http:");
  if (!ok || url.pathname !== "/" || url.search || url.hash || url.username || url.password) return null;
  return url.origin;
}

function hosts(raw: string): string[] {
  return raw
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
}

/** `list` without the hosts of `taken`. */
function without(list: string[], taken: string[]): string[] {
  return list.filter((h) => !taken.includes(h));
}

export function loadConfig(env: Env = process.env): WebConfig {
  const rawEnv = text(env, "ENVIRONMENT").toLowerCase() || "dev";
  const environment = (ENVIRONMENTS as readonly string[]).includes(rawEnv) ? (rawEnv as Environment) : "dev";
  const local = LOCAL.includes(environment);
  const problems: string[] = [];
  if (rawEnv !== environment) problems.push("ENVIRONMENT");

  const publicOrigin = origin(text(env, "WEB_PUBLIC_ORIGIN"), local) ?? "";
  if (!publicOrigin) problems.push("WEB_PUBLIC_ORIGIN");
  const crmApiOrigin = origin(text(env, "CRM_API_ORIGIN"), local) ?? "";
  if (!crmApiOrigin) problems.push("CRM_API_ORIGIN");
  const cognitoDomain = origin(text(env, "COGNITO_DOMAIN"), false) ?? "";
  if (!cognitoDomain) problems.push("COGNITO_DOMAIN");
  const cognitoClientId = text(env, "COGNITO_CLIENT_ID");
  if (!/^[A-Za-z0-9]{1,128}$/.test(cognitoClientId)) problems.push("COGNITO_CLIENT_ID");
  const cognitoClientSecret = text(env, "COGNITO_CLIENT_SECRET");
  if (!cognitoClientSecret) problems.push("COGNITO_CLIENT_SECRET");
  const sessionSecret = text(env, "WEB_SESSION_SECRET");
  if (sessionSecret.length < MIN_SECRET) problems.push("WEB_SESSION_SECRET");

  // AA-1105: an academy host is never also an agency or a client host (host isolation, root ADR 0022 decision 6).
  const academyHosts = hosts(text(env, "WEB_ACADEMY_HOSTS"));
  const partnerHosts = without(hosts(text(env, "WEB_PARTNER_HOSTS")), academyHosts);
  if (partnerHosts.length === 0 && publicOrigin) partnerHosts.push(new URL(publicOrigin).host);
  const clientHosts = without(hosts(text(env, "WEB_CLIENT_HOSTS")), [...partnerHosts, ...academyHosts]);
  const contentStudioUrl = origin(text(env, "CONTENT_STUDIO_URL"), local) ?? "";
  const cisApiUrl = origin(text(env, "CIS_API_URL"), local) ?? "";

  const secureCookies = !(local && publicOrigin.startsWith("http://"));

  // AA-1019: the staff console. Its own client and its own cookie key; never the agency's values.
  const staffProblems: string[] = [];
  const staffCognitoDomain = origin(text(env, "STAFF_COGNITO_DOMAIN"), false) ?? "";
  if (!staffCognitoDomain) staffProblems.push("STAFF_COGNITO_DOMAIN");
  const staffCognitoClientId = text(env, "STAFF_COGNITO_CLIENT_ID");
  if (!/^[A-Za-z0-9]{1,128}$/.test(staffCognitoClientId) || staffCognitoClientId === cognitoClientId) {
    staffProblems.push("STAFF_COGNITO_CLIENT_ID");
  }
  const staffCognitoClientSecret = text(env, "STAFF_COGNITO_CLIENT_SECRET");
  if (!staffCognitoClientSecret) staffProblems.push("STAFF_COGNITO_CLIENT_SECRET");
  const staffSessionSecret = text(env, "STAFF_SESSION_SECRET");
  if (staffSessionSecret.length < MIN_SECRET || staffSessionSecret === sessionSecret) staffProblems.push("STAFF_SESSION_SECRET");
  if (!publicOrigin) staffProblems.push("WEB_PUBLIC_ORIGIN");
  if (!crmApiOrigin) staffProblems.push("CRM_API_ORIGIN");

  const academy = loadAcademy(env, academyHosts, {
    clientIds: [cognitoClientId, staffCognitoClientId],
    secrets: [sessionSecret, staffSessionSecret],
    cisApiUrl,
  });
  return {
    environment,
    publicOrigin,
    partnerHosts,
    clientHosts,
    crmApiOrigin,
    cognitoDomain,
    cognitoClientId,
    cognitoClientSecret,
    sessionSecret,
    contentStudioUrl,
    cisApiUrl,
    contentHome: text(env, "WEB_CONTENT_HOME").toLowerCase() === "true",
    firstPasswordCheck: text(env, "WEB_FIRST_PASSWORD_CHECK").toLowerCase() !== "false",
    ownPasswordReset: text(env, "WEB_OWN_PASSWORD_RESET").toLowerCase() !== "false",
    cognitoRegion: region(env),
    version: text(env, "APP_VERSION") || "unknown",
    gitSha: text(env, "GIT_SHA") || "unknown",
    authConfigured: problems.length === 0,
    problems,
    secureCookies,
    staffCognitoDomain,
    staffCognitoClientId,
    staffCognitoClientSecret,
    staffSessionSecret,
    staffAuthConfigured: staffProblems.length === 0,
    staffProblems,
    ...loadStaffPeers(env, local),
    academyHosts,
    ...academy,
  };
}

/** AA-1390: where the staff console's Today rows and Apps menu lead. */
function loadStaffPeers(env: Env, allowHttp: boolean): Pick<WebConfig, "staffPeerHosts" | "staffPeerProblems"> {
  const staffPeerHosts: PeerHosts = { cis: "", booking: "" };
  const staffPeerProblems: string[] = [];
  for (const [app, name] of [["cis", "STAFF_CIS_ADMIN_URL"], ["booking", "STAFF_BOOKING_ADMIN_URL"]] as const) {
    const host = origin(text(env, name), allowHttp);
    if (host) staffPeerHosts[app] = host;
    else staffPeerProblems.push(name);
  }
  return { staffPeerHosts, staffPeerProblems };
}

/** AA-1276: the Region of the Cognito user-pool API: AWS_REGION, else AWS_DEFAULT_REGION (ECS sets both); "" when
 *  neither is a Region name. */
function region(env: Env): string {
  const value = text(env, "AWS_REGION").toLowerCase() || text(env, "AWS_DEFAULT_REGION").toLowerCase();
  return REGION.test(value) ? value : "";
}

/** AA-1276: the invitation page asks for the first password (the setting is on and the Cognito Region is known). */
export function firstPasswordEnabled(cfg: Pick<WebConfig, "firstPasswordCheck" | "cognitoRegion" | "authConfigured">): boolean {
  return cfg.authConfigured && cfg.firstPasswordCheck && cfg.cognitoRegion !== "";
}

/** AA-1276 slice 2: the CRM's own "Forgot password" page runs (the setting is on, sign-in is configured, the Cognito
 *  Region is known); otherwise "Forgot your password?" opens managed login's reset page, as before. */
export function ownPasswordResetEnabled(cfg: Pick<WebConfig, "ownPasswordReset" | "cognitoRegion" | "authConfigured">): boolean {
  return cfg.authConfigured && cfg.ownPasswordReset && cfg.cognitoRegion !== "";
}

type AcademyFields = Pick<
  WebConfig,
  "academyCognitoDomain" | "academyCognitoClientId" | "academyCognitoClientSecret" | "academySessionSecret" | "academyAuthConfigured" | "academyProblems"
>;

/**
 * AA-1105: the AA Academy's values. Its own client and its own cookie key: never the agency's or the staff console's
 * (`others`), and the CIS API origin where the learning API lives. Any problem turns the academy off (names only).
 */
function loadAcademy(env: Env, academyHosts: string[], others: { clientIds: string[]; secrets: string[]; cisApiUrl: string }): AcademyFields {
  const academyCognitoDomain = origin(text(env, "ACADEMY_COGNITO_DOMAIN"), false) ?? "";
  const academyCognitoClientId = text(env, "ACADEMY_COGNITO_CLIENT_ID");
  const academyCognitoClientSecret = text(env, "ACADEMY_COGNITO_CLIENT_SECRET");
  const academySessionSecret = text(env, "ACADEMY_SESSION_SECRET");
  const checks: [boolean, string][] = [
    [academyHosts.length > 0, "WEB_ACADEMY_HOSTS"],
    [Boolean(academyCognitoDomain), "ACADEMY_COGNITO_DOMAIN"],
    [/^[A-Za-z0-9]{1,128}$/.test(academyCognitoClientId) && !others.clientIds.includes(academyCognitoClientId), "ACADEMY_COGNITO_CLIENT_ID"],
    [Boolean(academyCognitoClientSecret), "ACADEMY_COGNITO_CLIENT_SECRET"],
    [academySessionSecret.length >= MIN_SECRET && !others.secrets.includes(academySessionSecret), "ACADEMY_SESSION_SECRET"],
    [Boolean(others.cisApiUrl), "CIS_API_URL"],
  ];
  const academyProblems = checks.filter(([ok]) => !ok).map(([, name]) => name);
  return {
    academyCognitoDomain,
    academyCognitoClientId,
    academyCognitoClientSecret,
    academySessionSecret,
    academyAuthConfigured: academyProblems.length === 0,
    academyProblems,
  };
}

/**
 * AA-979 P2b (critic C4) — the configuration as seen from one request's Host. A Host listed in WEB_PARTNER_HOSTS gets
 * its own public origin (`https://<host>`), so redirects, the OAuth redirect / logout URIs and the same-origin write
 * guard all stay on the host the person is on (the OAuth transaction cookie is host-only: the callback must come back
 * to the host that started the sign-in). Any other Host (the task IP of a health check, an unknown name) keeps
 * WEB_PUBLIC_ORIGIN. Never the server's bind address. Local http development keeps WEB_PUBLIC_ORIGIN unchanged.
 */
export function forHost(cfg: WebConfig, hostHeader: string | null | undefined): WebConfig {
  const host = (hostHeader ?? "").trim().toLowerCase();
  // AA-1105: an academy host answers with its own origin too (the academy-web callback is on academy.<zone>).
  const known = cfg.partnerHosts.includes(host) || (cfg.academyHosts ?? []).includes(host);
  if (!host || !cfg.publicOrigin.startsWith("https://") || !known) return cfg;
  const origin = `https://${host}`;
  return origin === cfg.publicOrigin ? cfg : { ...cfg, publicOrigin: origin };
}

/** The process configuration for one request (its Host header, see {@link forHost}). */
export function requestConfig(request: { headers: { get(name: string): string | null } }): WebConfig {
  return forHost(config(), request.headers.get("host"));
}

let cached: WebConfig | null = null;

/** The process configuration (read once). */
export function config(): WebConfig {
  if (cached === null) {
    cached = loadConfig();
    if (cached.staffAuthConfigured && cached.staffPeerProblems.length > 0) {
      console.warn(JSON.stringify({ event: "crm_web_staff_peer_host_missing", names: cached.staffPeerProblems }));
    }
  }
  return cached;
}

/** Tests only: replace (or with null, forget) the cached configuration. */
export function setConfigForTests(value: WebConfig | null): void {
  cached = value;
}
