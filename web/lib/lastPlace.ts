// web/lib/lastPlace.ts
// AA-1261 — the agency and area (CRM or Content studio) a person last worked in, so the one entry (lib/landing.ts)
// takes them back there after the next sign-in instead of asking again. A preference like the language cookie: it
// survives sign-out, and it holds nothing a page could use.
//
//   __Host-aa_last_place   Path=/   sealed (lib/seal.ts, purpose "last-place"): the person (iss, sub), the agency id,
//                                   the area. httpOnly, SameSite=Lax, host-only.
//
// The value names the person it was written for: another person signing in on the same browser never inherits it
// (readLastPlace returns null for them). Written by the proxy when a CRM or studio page is served for an agency, and by
// the chooser and the landing when they open one; only written again when the place changes.

import type { WebConfig } from "./config";
import type { Area, LastPlace } from "./landing";
import { nowSeconds, open, seal } from "./seal";
import type { CookieReader, CookieSpec } from "./session";

/** As long as the language cookie (app/prefs/locale): a remembered preference, not a session. */
export const LAST_PLACE_MAX_AGE = 365 * 24 * 3600;

interface Sealed {
  v: 1;
  iss: string;
  sub: string;
  tid: string;
  area: Area;
  exp: number;
}

export function lastPlaceCookieName(cfg: Pick<WebConfig, "secureCookies">): string {
  return cfg.secureCookies ? "__Host-aa_last_place" : "aa_last_place";
}

/** The remembered place of this person, or null (none, another person's, expired, tampered). */
export function readLastPlace(
  cfg: Pick<WebConfig, "secureCookies" | "sessionSecret">,
  cookies: CookieReader,
  person: { iss: string; sub: string },
  now: number = nowSeconds(),
): LastPlace | null {
  const s = open<Sealed>(cfg.sessionSecret, "last-place", cookies.get(lastPlaceCookieName(cfg))?.value, now);
  if (!s || s.v !== 1 || s.iss !== person.iss || s.sub !== person.sub || typeof s.tid !== "string") return null;
  if (s.area !== "crm" && s.area !== "studio") return null;
  return { tenantId: s.tid, area: s.area };
}

/** The cookie that remembers this place for this person. */
export function lastPlaceCookie(
  cfg: Pick<WebConfig, "secureCookies" | "sessionSecret">,
  person: { iss: string; sub: string },
  place: LastPlace,
  now: number = nowSeconds(),
): CookieSpec {
  const value = seal(cfg.sessionSecret, "last-place", {
    v: 1, iss: person.iss, sub: person.sub, tid: place.tenantId, area: place.area, exp: now + LAST_PLACE_MAX_AGE,
  });
  return { name: lastPlaceCookieName(cfg), value, httpOnly: true, secure: cfg.secureCookies, sameSite: "lax", path: "/", maxAge: LAST_PLACE_MAX_AGE };
}

/** The cookie to set when the person is now at `place`, or null when it is already remembered. */
export function rememberPlace(
  cfg: Pick<WebConfig, "secureCookies" | "sessionSecret">,
  cookies: CookieReader,
  person: { iss: string; sub: string },
  place: LastPlace,
  now: number = nowSeconds(),
): CookieSpec | null {
  const known = readLastPlace(cfg, cookies, person, now);
  if (known && known.tenantId === place.tenantId && known.area === place.area) return null;
  return lastPlaceCookie(cfg, person, place, now);
}
