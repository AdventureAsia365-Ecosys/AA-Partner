// web/lib/agencyApp.ts
// AA-1386 (CRM mobile Phase 0; root advisory S305 §4.2 item 2, §4.4) — the installable agency app on the partner host:
// its web app manifest (served by app/app.webmanifest/route.ts) and the launch marker the sign-in spike reads.
//
// The agency member uses Adventure Asia's product, so the installed app carries AA's name and mark (the agency's brand
// shows after sign-in through the kit's brand tokens). Only an agency on preview links the manifest (preview feature
// "home.installable-app", components/pwa/AgencyAppHead.tsx); the manifest itself is public because a browser fetches
// it without cookies, and it holds nothing but the name, colours and icons. No service worker yet (Phase 1, push only,
// no fetch handler, no cache).
//
// Spike: the start URL carries `launch=app`. It survives proxy.ts -> /auth/refresh -> /auth/sign-in inside `next`, so
// the sign-in route knows the sign-in started from the installed app and prefixes the OAuth state with "a." (still
// compared byte for byte with the sealed attempt). The callback reads the prefix from the state Cognito sends back,
// even when the attempt cookie is missing (the installed iOS app keeps its own cookie jar: the failure the spike looks
// for), and logs the outcome with `launch: "app"`. No person, e-mail or address in those lines.
import { BACKGROUND_COLOR, THEME_COLOR } from "./portalManifest";

export const AGENCY_MANIFEST_PATH = "/app.webmanifest";
export const AGENCY_APP_NAME = "Adventure Asia Partner";
export const AGENCY_APP_SHORT_NAME = "AA Partner";
export const LAUNCH_PARAM = "launch";
export const LAUNCH_APP = "app";
export const AGENCY_START_URL = `/home?${LAUNCH_PARAM}=${LAUNCH_APP}`;
export const AGENCY_APPLE_TOUCH_ICON = "/assets/app/agency-apple-180.png";
const APP_STATE_PREFIX = "a.";

export { BACKGROUND_COLOR, THEME_COLOR };

export function agencyManifest() {
  return {
    // The id stays the same if the start URL's query changes later (installed copies keep working).
    id: "/home",
    name: AGENCY_APP_NAME,
    short_name: AGENCY_APP_SHORT_NAME,
    description: "Adventure Asia partner CRM for travel agencies",
    lang: "en",
    start_url: AGENCY_START_URL,
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: BACKGROUND_COLOR,
    theme_color: THEME_COLOR,
    icons: [
      { src: "/assets/app/agency-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/assets/app/agency-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/assets/app/agency-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}

/** Whether a (safe) `next` path is the installed app's start URL or a path that carries its marker. */
export function isAppLaunch(next: string | null | undefined): boolean {
  if (!next) return false;
  const q = next.indexOf("?");
  if (q < 0) return false;
  try {
    return new URLSearchParams(next.slice(q + 1)).get(LAUNCH_PARAM) === LAUNCH_APP;
  } catch {
    return false;
  }
}

/** The OAuth state of a sign-in: `random`, prefixed "a." when it started from the installed app. */
export function launchState(random: string, app: boolean): string {
  return app ? `${APP_STATE_PREFIX}${random}` : random;
}

/** "app" when the state Cognito sent back was made for a sign-in from the installed app, else "browser". */
export function launchOfState(state: string | null | undefined): "app" | "browser" {
  return typeof state === "string" && state.startsWith(APP_STATE_PREFIX) ? "app" : "browser";
}
