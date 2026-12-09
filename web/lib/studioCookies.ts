// web/lib/studioCookies.ts
// AA-979 P2b — the Content studio's host-only cookies on the agency host (portal.). The studio sets them (Path=/,
// httpOnly, SameSite=Lax; names unchanged since AA-427); sign-out clears them so one sign-out ends both sessions.
// AA-1025 (S264): + cis_partner_ref, the partner sign-in the studio cookies belong to.
// AA-1036 (R3): the studio now lives in this app; lib/studio/studioSession.ts re-exports this list (the one source,
// tests/studioAccess.test.ts checks the wiring).

import type { WebConfig } from "./config";
import { SESSION_MAX_AGE, type CookieSpec } from "./session";

export const STUDIO_COOKIES = [
  "cis_role", "cis_tenant_token", "cis_tenant_id", "cis_tenant_name", "cis_tenant_plan", "cis_partner_ref",
] as const;

export function studioCookiesCleared(cfg: Pick<WebConfig, "secureCookies">): CookieSpec[] {
  return STUDIO_COOKIES.map((name) => ({
    name,
    value: "",
    httpOnly: true,
    secure: cfg.secureCookies,
    sameSite: "lax" as const,
    path: "/",
    maxAge: 0,
  }));
}

/** AA-1261: the studio cookies that name the agency the person opened in the studio area (the shared chooser, the
 *  one entry; a CRM open writes none) before any studio token exists: the agency id and the person's reference
 *  (cis_partner_ref, lib/studio/studioSession.ts partnerRef), so the studio's exchange (proxy.ts studioGate,
 *  requireStudio) asks CIS for this agency, as for a studio choice of this sign-in. They live as long as the CRM
 *  session; the first exchange replaces them with the token's. */
export const STUDIO_CHOICE_COOKIES: ReadonlySet<string> = new Set(["cis_tenant_id", "cis_partner_ref"]);

export function studioChoiceCookies(cfg: Pick<WebConfig, "secureCookies">, tenantId: string, ref: string): CookieSpec[] {
  const spec = (name: string, value: string): CookieSpec => ({
    name, value, httpOnly: true, secure: cfg.secureCookies, sameSite: "lax", path: "/", maxAge: SESSION_MAX_AGE,
  });
  return [spec("cis_tenant_id", tenantId), spec("cis_partner_ref", ref)];
}
