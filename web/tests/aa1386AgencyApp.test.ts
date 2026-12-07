// AA-1386 (CRM mobile Phase 0): the installable agency app behind the preview switch, the iOS sign-in spike's launch
// marker and log lines, and the bell panel's phone placement found by the phone measurement.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as manifestGet } from "@/app/app.webmanifest/route";
import { GET as callback } from "@/app/auth/callback/route";
import { GET as signIn } from "@/app/auth/sign-in/route";
import { AgencyAppHead } from "@/components/pwa/AgencyAppHead";
import { AGENCY_MANIFEST_PATH, AGENCY_START_URL, agencyManifest, isAppLaunch, launchOfState, launchState } from "@/lib/agencyApp";
import { bellPanelPlacement } from "@/lib/bell";
import { clientPathAllowed, isPublicPartnerPath, safeNext } from "@/lib/hosts";
import { randomToken } from "@/lib/oauth";
import { PREVIEW_FEATURES } from "@/lib/preview";
import { visibleEntries } from "@/lib/whatsNew";
import { cookieHeader, testConfig } from "./helpers";

const ORIGIN = "https://partner.example.test";
const PUBLIC = path.join(__dirname, "..", "public");

function request(p: string, cookie?: string) {
  const headers = new Headers({ host: "partner.example.test" });
  if (cookie) headers.set("cookie", cookie);
  return new NextRequest(`${ORIGIN}${p}`, { headers });
}

beforeEach(() => {
  testConfig();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("manifest", () => {
  it("opens the CRM home standalone inside its scope, with icons that exist", () => {
    const m = agencyManifest();
    expect(m.display).toBe("standalone");
    expect(m.start_url).toBe(AGENCY_START_URL);
    expect(m.start_url.startsWith(m.scope)).toBe(true);
    expect(m.name).toBe("Adventure Asia Partner");
    expect(m.icons.map((i) => i.purpose)).toEqual(["any", "any", "maskable"]);
    for (const icon of m.icons) {
      const file = path.join(PUBLIC, icon.src);
      expect(existsSync(file), icon.src).toBe(true);
      // PNG signature
      expect(readFileSync(file).subarray(1, 4).toString("ascii")).toBe("PNG");
      expect(icon.src.startsWith("/assets/")).toBe(true);
    }
  });

  it("is served as application/manifest+json on a public partner path, never on the client host", async () => {
    const res = manifestGet();
    expect(res.headers.get("content-type")).toContain("application/manifest+json");
    expect(JSON.parse(await res.text())).toEqual(agencyManifest());
    expect(isPublicPartnerPath(AGENCY_MANIFEST_PATH)).toBe(true);
    expect(clientPathAllowed(AGENCY_MANIFEST_PATH)).toBe(false);
  });

  it("the start URL survives the sign-in redirects as a safe next", () => {
    expect(safeNext(AGENCY_START_URL)).toBe(AGENCY_START_URL);
  });
});

describe("preview switch", () => {
  const html = (me: { preview?: boolean } | null) => renderToStaticMarkup(createElement(AgencyAppHead, { me }));

  it("renders nothing while the agency is not on preview (the default)", () => {
    expect(html(null)).toBe("");
    expect(html({})).toBe("");
    expect(html({ preview: false })).toBe("");
  });

  it("links the manifest and the iPhone tags for an agency on preview", () => {
    const out = html({ preview: true });
    expect(out).toContain(`rel="manifest" href="${AGENCY_MANIFEST_PATH}"`);
    expect(out).toContain('name="apple-mobile-web-app-capable" content="yes"');
    expect(out).toContain('rel="apple-touch-icon"');
  });

  it("is a home-area preview feature with its What's new entry shown on preview only", () => {
    expect(PREVIEW_FEATURES["home.installable-app"].area).toBe("home");
    expect(visibleEntries({ preview: true }).some((e) => e.id === "installable-app")).toBe(true);
    expect(visibleEntries({ preview: false }).some((e) => e.id === "installable-app")).toBe(false);
  });
});

describe("launch marker", () => {
  it("recognises the installed app's start URL only", () => {
    expect(isAppLaunch(AGENCY_START_URL)).toBe(true);
    expect(isAppLaunch("/home?x=1&launch=app")).toBe(true);
    expect(isAppLaunch("/home")).toBe(false);
    expect(isAppLaunch("/home?launch=web")).toBe(false);
    expect(isAppLaunch("/launch=app")).toBe(false);
    expect(isAppLaunch(null)).toBe(false);
  });

  it("prefixes the state of an app sign-in; a random state is never read as one", () => {
    expect(launchOfState(launchState("abc", true))).toBe("app");
    expect(launchOfState(launchState("abc", false))).toBe("browser");
    expect(launchOfState(null)).toBe("browser");
    for (let i = 0; i < 200; i++) expect(randomToken()).not.toContain(".");
  });

  it("sign-in from the installed app: state 'a.', one log line without a person", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const res = signIn(request(`/auth/sign-in?next=${encodeURIComponent(AGENCY_START_URL)}`));
    const state = new URL(res.headers.get("location")!).searchParams.get("state")!;
    expect(state.startsWith("a.")).toBe(true);
    expect(info).toHaveBeenCalledWith(JSON.stringify({ event: "crm_web_sign_in_started", launch: "app" }));
  });

  it("a browser sign-in keeps a plain state and logs nothing", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const res = signIn(request("/auth/sign-in?next=/clients"));
    expect(new URL(res.headers.get("location")!).searchParams.get("state")!.startsWith("a.")).toBe(false);
    expect(info).not.toHaveBeenCalled();
  });

  it("a callback without the attempt cookie (another cookie jar) is logged as tx_missing from the app", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const res = await callback(request("/auth/callback?code=abc&state=a.xyz"));
    expect(res.headers.get("location")).toBe(`${ORIGIN}/signed-out?reason=failed`);
    expect(warn).toHaveBeenCalledWith(JSON.stringify({ event: "crm_web_sign_in_failed", code: "tx_missing", launch: "app" }));
  });

  it("logs a state mismatch and a provider error with their reasons", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const start = signIn(request(`/auth/sign-in?next=${encodeURIComponent(AGENCY_START_URL)}`));
    const jar = cookieHeader(start);
    await callback(request("/auth/callback?code=abc&state=a.other", jar));
    await callback(request("/auth/callback?error=access_denied&state=a.other", jar));
    const codes = warn.mock.calls.map((c) => JSON.parse(String(c[0])).code);
    expect(codes).toEqual(["state_mismatch", "provider_error"]);
  });
});

describe("bell panel on a phone", () => {
  it("stays anchored under the bell while it fits", () => {
    expect(bellPanelPlacement({ right: 1300, bottom: 48 }, 1440)).toEqual({ mode: "anchored" });
    expect(bellPanelPlacement(null, 390)).toEqual({ mode: "anchored" });
  });

  it("goes against the screen when the right-aligned panel would leave it on the left (390 px iPhone, 412 px Pixel)", () => {
    // Measured: the bell's right edge at 293 px (iPhone 13) and 319 px (Pixel 7); the panel ran off by 57 / 35 px.
    expect(bellPanelPlacement({ right: 293, bottom: 42 }, 390)).toEqual({ mode: "screen", top: 50, left: 16, right: 16 });
    expect(bellPanelPlacement({ right: 319, bottom: 42 }, 412)).toEqual({ mode: "screen", top: 50, left: 16, right: 16 });
  });
});
